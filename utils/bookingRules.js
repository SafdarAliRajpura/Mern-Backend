// Single source of truth for slot pricing, slot labels and booking holds.
const { escapeRegex } = require('./validation');

// An unpaid checkout holds its slot for this long, then the slot is released.
const PENDING_HOLD_MINUTES = Number(process.env.PENDING_HOLD_MINUTES) || 15;

// Peak pricing window (inclusive start, exclusive end), in 24h hours: 6 PM - 10 PM
const PEAK_START_HOUR = 18;
const PEAK_END_HOUR = 22;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "2026-12-20" -> { y, m, d } (no timezone shifting)
const parseIsoDate = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return { y, m: mo, d };
};

// Booking.date is stored as "20 Dec 2026" (en-GB short) for backwards compatibility
const formatBookingDate = ({ y, m, d }) => `${String(d).padStart(2, '0')} ${MONTHS[m - 1]} ${y}`;

// "08:00 PM" -> minutes since midnight ("12:00 AM" -> 0)
const parseTimeToMinutes = (timeStr) => {
    const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(timeStr || '').trim());
    if (!m) return null;
    let h = Number(m[1]) % 12;
    if (m[3].toUpperCase() === 'PM') h += 12;
    return h * 60 + Number(m[2]);
};

// Resolve the court a user picked. Legacy venues without courts expose a single "Main Arena".
const findCourt = (venue, courtName, sport) => {
    const courts = Array.isArray(venue.courts) ? venue.courts : [];
    if (courts.length === 0) {
        const s = sport || (venue.sports && venue.sports[0]) || 'Football';
        return { name: 'Main Arena', category: s, price: Number(venue.price) };
    }
    return courts.find(c => c.name === courtName) || null;
};

// "08:00 PM (Court A (Football (5v5)) - ₹1000/hr) - 1h" -> { time: '08:00 PM', courtName: 'Court A' }
const parseTimeSlot = (timeSlot) => {
    const m = /^(\d{1,2}:\d{2}\s*[AP]M)\s*\((.+?) \(/i.exec(String(timeSlot || ''));
    return m ? { time: m[1].toUpperCase(), courtName: m[2] } : null;
};

// Same label format the booking UI has always used: "Court A (Football (5v5)) - ₹1000/hr"
const courtLabel = (court) => `${court.name} (${court.category}) - ₹${court.price}/hr`;

/**
 * Hourly rate for a court on a given date/time.
 * The court's own price is the base. Venue-level weekend / peak-hour prices act as
 * minimum rates for those windows, so a single-court venue charges exactly its
 * weekend/peak price, and a premium court priced above them keeps its own price.
 */
const computeHourlyRate = (venue, court, dateParts, startMinutes) => {
    const base = Number(court.price) || Number(venue.price) || 0;
    const candidates = [base];
    const dayOfWeek = new Date(dateParts.y, dateParts.m - 1, dateParts.d).getDay();
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
    const hour = Math.floor(startMinutes / 60);
    const isPeak = hour >= PEAK_START_HOUR && hour < PEAK_END_HOUR;

    if (isWeekend && Number(venue.weekendPrice) > 0) candidates.push(Number(venue.weekendPrice));
    if (isPeak && Number(venue.peakHourPrice) > 0) candidates.push(Number(venue.peakHourPrice));

    return { amount: Math.max(...candidates), isWeekend, isPeak };
};

// Mongo filter for bookings that currently occupy a slot (confirmed, or a fresh unpaid hold)
// (older records use lowercase statuses, so match case-insensitively)
const activeHoldFilter = () => ({
    $or: [
        { status: { $in: ['Confirmed', 'Completed', 'confirmed', 'completed'] } },
        { status: { $in: ['Pending', 'pending'] }, orderId: { $exists: false } }, // offline/manual pending bookings never expire
        { status: { $in: ['Pending', 'pending'] }, createdAt: { $gt: new Date(Date.now() - PENDING_HOLD_MINUTES * 60 * 1000) } }
    ]
});

// Matches any booking for the same venue/date/start time/court, regardless of the price in the label
const slotConflictQuery = ({ turfName, date, time, courtName }) => ({
    turfName,
    date,
    timeSlot: { $regex: new RegExp(`^${escapeRegex(time)} \\(${escapeRegex(courtName)} \\(`) },
    ...activeHoldFilter()
});

/**
 * Validate a requested slot and price it.
 * input: { venue, courtName, sport, date: 'YYYY-MM-DD', time: '08:00 PM' }
 * returns { error } or { booking fields + amount }
 */
const quoteSlot = ({ venue, courtName, sport, date, time }) => {
    if (!venue) return { error: 'Venue not found', status: 404 };
    if (!/^active$/i.test(venue.status || '')) return { error: 'This venue is not accepting bookings right now.', status: 400 };

    const dateParts = parseIsoDate(date);
    if (!dateParts) return { error: 'Invalid booking date', status: 400 };

    const startMinutes = parseTimeToMinutes(time);
    if (startMinutes === null) return { error: 'Invalid time slot', status: 400 };

    if (Array.isArray(venue.slots) && venue.slots.length > 0 && !venue.slots.includes(time)) {
        return { error: 'This venue does not operate at the selected time.', status: 400 };
    }

    const court = findCourt(venue, courtName, sport);
    if (!court) return { error: 'Selected court was not found at this venue.', status: 400 };

    // Reject slots that have already started (server local time)
    const slotStart = new Date(dateParts.y, dateParts.m - 1, dateParts.d, Math.floor(startMinutes / 60), startMinutes % 60);
    // "12:00 AM" is listed after 11 PM in the UI and means the end of the selected day
    if (startMinutes === 0) slotStart.setDate(slotStart.getDate() + 1);
    if (slotStart.getTime() <= Date.now()) return { error: 'This time slot has already passed.', status: 400 };

    const { amount, isWeekend, isPeak } = computeHourlyRate(venue, court, dateParts, startMinutes);
    if (!(amount > 0)) return { error: 'This court has no valid price configured.', status: 400 };

    const label = courtLabel({ name: court.name, category: court.category, price: amount }); // show the rate actually charged
    return {
        amount,
        isWeekend,
        isPeak,
        court,
        turfName: venue.name,
        sport: sport || String(court.category || '').split(' ')[0] || 'Football',
        date: formatBookingDate(dateParts),
        time,
        timeSlot: `${time} (${label}) - 1h`
    };
};

module.exports = {
    PENDING_HOLD_MINUTES,
    PEAK_START_HOUR,
    PEAK_END_HOUR,
    quoteSlot,
    slotConflictQuery,
    activeHoldFilter,
    parseTimeToMinutes,
    computeHourlyRate,
    findCourt,
    courtLabel,
    parseTimeSlot
};
