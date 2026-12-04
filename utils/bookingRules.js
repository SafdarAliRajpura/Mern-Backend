// Single source of truth for slot pricing, slot labels and booking holds.
const { escapeRegex } = require('./validation');

// An unpaid checkout holds its slot for this long, then the slot is released.
const PENDING_HOLD_MINUTES = Number(process.env.PENDING_HOLD_MINUTES) || 15;

// Peak pricing window (inclusive start, exclusive end), in 24h hours: 6 PM - 10 PM
const PEAK_START_HOUR = 18;
const PEAK_END_HOUR = 22;

// Slot times are local to the venues (India). Used to work out how long until a slot starts,
// whatever timezone the server itself runs in.
const VENUE_UTC_OFFSET_MINUTES = Number.isFinite(Number(process.env.VENUE_UTC_OFFSET_MINUTES))
    ? Number(process.env.VENUE_UTC_OFFSET_MINUTES)
    : 330;

// Cancellation policy for players: a full refund up to this many hours before the slot,
// after that this share of the price is kept as a late-cancellation fee.
const FULL_REFUND_HOURS = 24;

// Every slot is one hour. Players can check in from this many minutes before it starts.
const SLOT_MINUTES = 60;
const CHECKIN_OPENS_MINUTES = Number(process.env.CHECKIN_OPENS_MINUTES) || 60;
const LATE_CANCEL_FEE_PERCENT = 50;

// Opening hours used when a venue hasn't set its own (same list the booking page shows)
const DEFAULT_SLOTS = ['06:00 AM', '07:00 AM', '08:00 AM', '04:00 PM', '05:00 PM', '06:00 PM', '07:00 PM', '08:00 PM', '09:00 PM'];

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

// "20 Dec 2026" -> { y, m, d }
const parseBookingDate = (str) => {
    const m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(String(str || '').trim());
    if (!m) return null;
    const mo = MONTHS.findIndex(x => x.toLowerCase() === m[2].toLowerCase()) + 1;
    if (!mo) return null;
    return parseIsoDate(`${m[3]}-${String(mo).padStart(2, '0')}-${m[1].padStart(2, '0')}`);
};

// "08:00 PM" -> minutes since midnight ("12:00 AM" -> 0)
const parseTimeToMinutes = (timeStr) => {
    const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(timeStr || '').trim());
    if (!m) return null;
    let h = Number(m[1]) % 12;
    if (m[3].toUpperCase() === 'PM') h += 12;
    return h * 60 + Number(m[2]);
};

// Today's date in venue time, as "YYYY-MM-DD"
const venueDateIso = (at = new Date()) => {
    const d = new Date(at.getTime() + VENUE_UTC_OFFSET_MINUTES * 60 * 1000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};

// A venue's opening times in day order ("12:00 AM" is the last slot of the day)
const slotOrder = (t) => {
    const m = parseTimeToMinutes(t);
    return m === 0 ? 24 * 60 : m;
};
const venueSlots = (venue) => {
    const list = Array.isArray(venue && venue.slots) && venue.slots.length > 0 ? venue.slots : DEFAULT_SLOTS;
    return [...new Set(list)].filter((t) => parseTimeToMinutes(t) !== null).sort((a, b) => slotOrder(a) - slotOrder(b));
};

// A venue's courts. Legacy venues without courts have a single "Main Arena".
const venueCourts = (venue) => {
    const courts = Array.isArray(venue && venue.courts) ? venue.courts.filter((c) => c && c.name) : [];
    if (courts.length === 0) {
        return [{ name: 'Main Arena', category: (venue && venue.sports && venue.sports[0]) || 'Football', price: Number(venue && venue.price) || 0 }];
    }
    return courts.map((c) => ({ name: c.name, category: c.category || 'Football', price: Number(c.price) || Number(venue.price) || 0 }));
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

// When a slot starts, as a real instant (venue local time -> UTC).
// "12:00 AM" is listed after 11 PM and means the end of the selected day.
const slotStartInstant = (dateParts, startMinutes) => {
    if (!dateParts || startMinutes === null || startMinutes === undefined) return null;
    const dayShift = startMinutes === 0 ? 1 : 0;
    const utc = Date.UTC(dateParts.y, dateParts.m - 1, dateParts.d + dayShift, Math.floor(startMinutes / 60), startMinutes % 60);
    return new Date(utc - VENUE_UTC_OFFSET_MINUTES * 60 * 1000);
};

// Start of a stored booking's slot, or null if its date/time can't be read
const bookingSlotStart = (booking) => {
    const t = parseTimeSlot(booking && booking.timeSlot);
    if (!t) return null;
    return slotStartInstant(parseBookingDate(booking.date), parseTimeToMinutes(t.time));
};

// "08:00 PM" for an instant, in venue time
const formatVenueTime = (date) => {
    const d = new Date(date.getTime() + VENUE_UTC_OFFSET_MINUTES * 60 * 1000);
    let h = d.getUTCHours();
    const m = String(d.getUTCMinutes()).padStart(2, '0');
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${String(h).padStart(2, '0')}:${m} ${ampm}`;
};

// TurfX's cut of online bookings (bookings paid at the venue carry no commission)
const COMMISSION_RATE = () => (Number(process.env.COMMISSION_RATE) || 10) / 100;

const bookingPrice = (b) => {
    const n = parseFloat(String((b && b.price) || '').replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) ? n : 0;
};
const isActiveBooking = (b) => /^(confirmed|completed)$/i.test((b && b.status) || '');

// What a booking is worth: gross = money kept from the player, net = the venue's share of it,
// platform = TurfX's commission. Cancelled bookings only count the late-cancel fee that was kept.
const bookingMoney = (b) => {
    const price = bookingPrice(b);
    const online = Boolean(b.orderId);
    if (isActiveBooking(b)) {
        if (!online) return { gross: price, net: price, platform: 0 };
        const platform = Number(b.adminCommission) > 0 ? Number(b.adminCommission) : Math.round(price * COMMISSION_RATE() * 100) / 100;
        const net = Number(b.partnerShare) > 0 ? Number(b.partnerShare) : price - platform;
        return { gross: price, net, platform };
    }
    if (/^cancelled$/i.test(b.status || '') && online && b.paymentId && Number(b.refundAmount) < price) {
        const kept = Math.max(0, price - (Number(b.refundAmount) || 0));
        return { gross: kept, net: Number(b.partnerShare) || 0, platform: Number(b.adminCommission) || 0 };
    }
    return { gross: 0, net: 0, platform: 0 };
};

// A confirmed booking whose slot has ended without the player checking in
const isNoShow = (booking, now = Date.now()) => {
    if (!booking || booking.isCheckedIn || !/^confirmed$/i.test(booking.status || '')) return false;
    const start = bookingSlotStart(booking);
    return Boolean(start) && start.getTime() + SLOT_MINUTES * 60 * 1000 < now;
};

/**
 * What a player gets back if they cancel a paid booking now.
 * returns { error } or { slotStart, hoursLeft, fullRefund, feePercent, paid, fee, refundAmount }
 */
const cancellationQuote = (booking, now = Date.now()) => {
    const slotStart = bookingSlotStart(booking);
    if (!slotStart) return { error: "We couldn't read this booking's date and time. Please contact the venue to cancel it." };
    const msLeft = slotStart.getTime() - now;
    if (msLeft <= 0) return { error: 'This slot has already started, so it can no longer be cancelled.' };

    const paid = Math.max(0, Number(booking.price) || 0);
    const hoursLeft = msLeft / 3600000;
    const fullRefund = hoursLeft >= FULL_REFUND_HOURS;
    const feePercent = fullRefund ? 0 : LATE_CANCEL_FEE_PERCENT;
    const fee = Math.round(paid * feePercent) / 100; // rupees, to the paisa
    return { slotStart, hoursLeft, fullRefund, feePercent, paid, fee, refundAmount: Math.round((paid - fee) * 100) / 100 };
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
// "Blocked" = the venue took the slot off sale (maintenance, private event...)
const activeHoldFilter = () => ({
    $or: [
        { status: { $in: ['Confirmed', 'Completed', 'confirmed', 'completed', 'Blocked'] } },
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

    // Reject slots that have already started (venue local time, whatever the server's timezone)
    const slotStart = slotStartInstant(dateParts, startMinutes);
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
    DEFAULT_SLOTS,
    venueDateIso,
    venueSlots,
    venueCourts,
    parseIsoDate,
    formatBookingDate,
    slotStartInstant,
    PENDING_HOLD_MINUTES,
    PEAK_START_HOUR,
    PEAK_END_HOUR,
    FULL_REFUND_HOURS,
    LATE_CANCEL_FEE_PERCENT,
    SLOT_MINUTES,
    CHECKIN_OPENS_MINUTES,
    formatVenueTime,
    isNoShow,
    COMMISSION_RATE,
    bookingPrice,
    isActiveBooking,
    bookingMoney,
    parseBookingDate,
    quoteSlot,
    cancellationQuote,
    bookingSlotStart,
    slotConflictQuery,
    activeHoldFilter,
    parseTimeToMinutes,
    computeHourlyRate,
    findCourt,
    courtLabel,
    parseTimeSlot
};
