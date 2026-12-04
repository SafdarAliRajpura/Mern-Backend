// Partner day schedule: one venue, one day, courts x opening times.
// Walk-ins and phone bookings are recorded here, and slots can be taken off sale ("Blocked").
// A blocked slot is stored as a Booking with status "Blocked", so every check that a slot is
// free (online checkout, payment verification, the public slot list) already respects it.
const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const Venue = require('../models/Venue');
const {
    parseIsoDate, formatBookingDate, parseTimeToMinutes, slotStartInstant, parseTimeSlot,
    computeHourlyRate, courtLabel, activeHoldFilter, slotConflictQuery, isNoShow, bookingMoney,
    bookingPrice, venueSlots, venueCourts, venueDateIso, bookingSlotStart, SLOT_MINUTES, PENDING_HOLD_MINUTES
} = require('../utils/bookingRules');

const SLOT_MS = SLOT_MINUTES * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// Walk-ins can be recorded a little after the fact (for the books), and bookings taken ahead
const WALK_IN_BACKDATE_DAYS = 2;
const MAX_DAYS_AHEAD = 60;
const MAX_BLOCK_CELLS = 200;

const isAdmin = (req) => String(req.user.role).toLowerCase() === 'admin';

const loadOwnVenue = async (req, venueId) => {
    if (!venueId || !mongoose.Types.ObjectId.isValid(String(venueId))) return { error: 'Pick one of your venues.', status: 400 };
    const venue = await Venue.findById(venueId).select('name owner status slots courts sports price weekendPrice peakHourPrice').lean();
    if (!venue) return { error: 'Venue not found.', status: 404 };
    if (!isAdmin(req) && String(venue.owner) !== String(req.user.id)) {
        return { error: 'You can only manage your own venues.', status: 403 };
    }
    return { venue };
};

const sportOf = (court) => String(court.category || 'Football').split(' ')[0] || 'Football';

// Price label for a court at a time, in the same format online bookings use
const slotLabelFor = (venue, court, dateParts, time) => {
    const rate = computeHourlyRate(venue, court, dateParts, parseTimeToMinutes(time)).amount;
    return { rate, timeSlot: `${time} (${courtLabel({ name: court.name, category: court.category, price: rate })}) - 1h` };
};

// What is already in a slot, in words the partner understands
const describeConflict = (b) => {
    if (b.status === 'Blocked') return 'This slot is blocked. Open it again first.';
    if (/^pending$/i.test(b.status) && b.orderId && !b.paymentId) {
        return `A player is paying for this slot online right now. It frees up within ${PENDING_HOLD_MINUTES} minutes if they don't finish.`;
    }
    return `This slot is already booked by ${b.user || 'a player'}.`;
};

// Two requests for the same free slot at the same moment: the earlier record keeps it
const lostRace = async (doc, slot) => {
    const rivals = await Booking.find({ ...slotConflictQuery(slot), _id: { $ne: doc._id } }).select('_id createdAt').lean();
    return rivals.some((r) => r.createdAt < doc.createdAt || (+r.createdAt === +doc.createdAt && String(r._id) < String(doc._id)));
};

const toItem = (b, now) => {
    const t = parseTimeSlot(b.timeSlot);
    const blocked = b.status === 'Blocked';
    const hold = /^pending$/i.test(b.status || '') && Boolean(b.orderId) && !b.paymentId;
    const player = b.userId && b.userId.first_name ? `${b.userId.first_name} ${b.userId.last_name || ''}`.trim() : b.user;
    return {
        _id: b._id,
        kind: blocked ? 'block' : hold ? 'hold' : 'booking',
        time: t ? t.time : null,
        courtName: t ? t.courtName : null,
        status: b.status,
        player: blocked ? undefined : player,
        phone: b.phone || undefined,
        note: b.note || undefined,
        online: Boolean(b.orderId),
        checkedIn: Boolean(b.isCheckedIn),
        noShow: isNoShow(b, now),
        price: bookingPrice(b),
        venueShare: Math.round(bookingMoney(b).net),
        holdEndsAt: hold ? new Date(new Date(b.createdAt).getTime() + PENDING_HOLD_MINUTES * 60 * 1000).toISOString() : undefined
    };
};

// @route   GET /api/bookings/schedule?venueId=&date=YYYY-MM-DD
// @access  Partner (own venues) / Admin
exports.getSchedule = async (req, res) => {
    try {
        const date = req.query.date || venueDateIso();
        const dateParts = parseIsoDate(date);
        if (!dateParts) return res.status(400).json({ success: false, message: 'That date is not valid.' });

        const { venue, error, status } = await loadOwnVenue(req, req.query.venueId);
        if (error) return res.status(status).json({ success: false, message: error });

        const now = Date.now();
        const dateLabel = formatBookingDate(dateParts);
        const times = venueSlots(venue);
        const courts = venueCourts(venue);

        const docs = await Booking.find({ turfName: venue.name, date: dateLabel, ...activeHoldFilter() })
            .populate('userId', 'first_name last_name')
            .lean();

        const courtNames = new Set(courts.map((c) => c.name));
        const timeSet = new Set(times);
        const items = [];
        const unplaced = [];
        docs.forEach((b) => {
            const item = toItem(b, now);
            (item.time && item.courtName && timeSet.has(item.time) && courtNames.has(item.courtName) ? items : unplaced).push(item);
        });

        const prices = {};
        courts.forEach((c) => {
            prices[c.name] = {};
            times.forEach((t) => { prices[c.name][t] = computeHourlyRate(venue, c, dateParts, parseTimeToMinutes(t)).amount; });
        });

        const slots = times.map((t) => {
            const start = slotStartInstant(dateParts, parseTimeToMinutes(t)).getTime();
            return { time: t, start: new Date(start).toISOString(), started: start <= now, ended: start + SLOT_MS <= now };
        });

        const bookings = items.filter((i) => i.kind === 'booking');
        const taken = new Set(items.map((i) => `${i.courtName}|${i.time}`));
        const openCells = slots.filter((s) => !s.ended).length * courts.length;
        const openFree = slots.filter((s) => !s.ended).reduce((n, s) => n + courts.filter((c) => !taken.has(`${c.name}|${s.time}`)).length, 0);

        res.status(200).json({
            success: true,
            data: {
                venue: { _id: venue._id, name: venue.name, status: venue.status },
                date,
                dateLabel,
                isToday: date === venueDateIso(),
                slots,
                courts,
                prices,
                items,
                unplaced,
                summary: {
                    bookings: bookings.length,
                    checkedIn: bookings.filter((i) => i.checkedIn).length,
                    noShows: bookings.filter((i) => i.noShow).length,
                    blocked: items.filter((i) => i.kind === 'block').length,
                    freeSlots: openFree,
                    openSlots: openCells,
                    atVenue: bookings.filter((i) => !i.online).reduce((s, i) => s + i.price, 0),
                    online: bookings.filter((i) => i.online).reduce((s, i) => s + i.price, 0),
                    net: bookings.reduce((s, i) => s + i.venueShare, 0)
                }
            }
        });
    } catch (error) {
        console.error('Schedule Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// Slot start in minutes, with "12:00 AM" (the end of the day) last
const daySortKey = (time) => {
    const m = parseTimeToMinutes(time);
    if (m === null || m === undefined) return 24 * 60 + 1;
    return m === 0 ? 24 * 60 : m;
};

// @route   GET /api/bookings/arrivals?venueId=
// @desc    Today's bookings at the partner's venues, for the gate scanner's arrivals list
// @access  Partner (own venues) / Admin (one venue, or all)
exports.getArrivals = async (req, res) => {
    try {
        const venueId = req.query.venueId;
        if (venueId && !mongoose.Types.ObjectId.isValid(String(venueId))) {
            return res.status(400).json({ success: false, message: 'Pick one of your venues.' });
        }
        const query = {};
        if (!isAdmin(req)) query.owner = req.user.id;
        if (venueId) query._id = venueId;
        const venues = await Venue.find(query).select('name').lean();
        const names = venues.map((v) => v.name);

        const date = venueDateIso();
        const dateLabel = formatBookingDate(parseIsoDate(date));
        const now = Date.now();
        const docs = names.length
            ? await Booking.find({ turfName: { $in: names }, date: dateLabel, status: { $in: ['Confirmed', 'Completed'] } })
                .populate('userId', 'first_name last_name')
                .limit(500)
                .lean()
            : [];

        const items = docs
            .map((b) => ({
                ...toItem(b, now),
                venue: b.turfName,
                sport: b.sport,
                code: String(b._id).slice(-15).toUpperCase(),
                start: (bookingSlotStart(b) || null)?.toISOString() || null,
                checkInTime: b.checkInTime || null
            }))
            .sort((a, b) => daySortKey(a.time) - daySortKey(b.time) || String(a.courtName).localeCompare(String(b.courtName)));

        res.status(200).json({
            success: true,
            data: {
                date,
                dateLabel,
                venues: names,
                items,
                summary: {
                    total: items.length,
                    checkedIn: items.filter((i) => i.checkedIn).length,
                    noShows: items.filter((i) => i.noShow).length,
                    waiting: items.filter((i) => !i.checkedIn && !i.noShow && i.status === 'Confirmed').length
                }
            }
        });
    } catch (error) {
        console.error('Arrivals Error:', error);
        res.status(500).json({ success: false, message: "Couldn't load today's arrivals." });
    }
};

// Shared checks for a court + time on a date at a venue
const resolveSlot = (venue, { courtName, date, time }) => {
    const dateParts = parseIsoDate(date);
    if (!dateParts) return { error: 'That date is not valid.' };
    if (!venueSlots(venue).includes(time)) return { error: `${venue.name} isn't open at ${time || 'that time'}.` };
    const court = venueCourts(venue).find((c) => c.name === courtName);
    if (!court) return { error: `There's no court called "${courtName}" at ${venue.name}.` };
    const start = slotStartInstant(dateParts, parseTimeToMinutes(time)).getTime();
    const { rate, timeSlot } = slotLabelFor(venue, court, dateParts, time);
    return { dateParts, court, start, rate, timeSlot, dateLabel: formatBookingDate(dateParts) };
};

// @route   POST /api/bookings/walk-in
// @desc    Record a walk-in or phone booking paid at the venue
// @body    { venueId, courtName, date: 'YYYY-MM-DD', time: '08:00 PM', playerName, phone?, price?, note? }
// @access  Partner (own venues) / Admin
exports.createWalkIn = async (req, res) => {
    try {
        const { venueId, courtName, date, time } = req.body || {};
        const { venue, error, status } = await loadOwnVenue(req, venueId);
        if (error) return res.status(status).json({ success: false, message: error });

        const slot = resolveSlot(venue, { courtName, date, time });
        if (slot.error) return res.status(400).json({ success: false, message: slot.error });

        const now = Date.now();
        if (slot.start + SLOT_MS < now - WALK_IN_BACKDATE_DAYS * DAY_MS) {
            return res.status(400).json({ success: false, message: `Walk-ins can only be recorded for the last ${WALK_IN_BACKDATE_DAYS} days.` });
        }
        if (slot.start > now + MAX_DAYS_AHEAD * DAY_MS) {
            return res.status(400).json({ success: false, message: `Bookings can be added up to ${MAX_DAYS_AHEAD} days ahead.` });
        }

        const playerName = String(req.body.playerName || '').trim().replace(/\s+/g, ' ').slice(0, 60) || 'Walk-in guest';
        let phone = String(req.body.phone || '').replace(/[\s-]/g, '');
        if (phone && !/^\+?\d{10,13}$/.test(phone)) {
            return res.status(400).json({ success: false, message: 'Phone number should be 10 digits (a country code is fine).' });
        }
        phone = phone || undefined;
        const note = String(req.body.note || '').trim().slice(0, 200) || undefined;

        let price = slot.rate;
        if (req.body.price !== undefined && req.body.price !== null && req.body.price !== '') {
            price = Number(req.body.price);
            if (!Number.isFinite(price) || price < 0 || price > 100000) {
                return res.status(400).json({ success: false, message: 'Amount must be between ₹0 and ₹1,00,000.' });
            }
            price = Math.round(price);
        }

        const key = { turfName: venue.name, date: slot.dateLabel, time, courtName: slot.court.name };
        const conflict = await Booking.findOne(slotConflictQuery(key)).lean();
        if (conflict) return res.status(409).json({ success: false, message: describeConflict(conflict) });

        // Slot already under way (or over): they're here, so it's played
        const started = slot.start <= now;
        const doc = await Booking.create({
            turfName: venue.name,
            sport: sportOf(slot.court),
            date: slot.dateLabel,
            timeSlot: slot.timeSlot,
            price: String(price),
            user: playerName,
            phone,
            note,
            source: 'walk-in',
            status: started ? 'Completed' : 'Confirmed',
            color: started ? 'bg-blue-500' : 'bg-emerald-500',
            isCheckedIn: started,
            checkInTime: started ? new Date(Math.min(now, slot.start + SLOT_MS)) : undefined
        });

        if (await lostRace(doc, key)) {
            await doc.deleteOne();
            return res.status(409).json({ success: false, message: 'Someone took this slot a moment ago. Refresh the schedule.' });
        }

        res.status(201).json({
            success: true,
            message: started
                ? `${playerName} recorded for ${time} on ${slot.court.name}.`
                : `${playerName} booked for ${time} on ${slot.court.name}. Mark them as arrived when they turn up.`,
            data: toItem(doc.toObject(), now)
        });
    } catch (error) {
        console.error('Walk-in Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   POST /api/bookings/blocks
// @desc    Take slots off sale. Slots that are booked or already over are skipped.
// @body    { venueId, date: 'YYYY-MM-DD', cells: [{ courtName, time }], reason? }
// @access  Partner (own venues) / Admin
exports.createBlocks = async (req, res) => {
    try {
        const { venueId, date } = req.body || {};
        const cells = Array.isArray(req.body && req.body.cells) ? req.body.cells : [];
        if (cells.length === 0) return res.status(400).json({ success: false, message: 'Pick at least one slot to block.' });
        if (cells.length > MAX_BLOCK_CELLS) return res.status(400).json({ success: false, message: `You can block up to ${MAX_BLOCK_CELLS} slots at once.` });

        const { venue, error, status } = await loadOwnVenue(req, venueId);
        if (error) return res.status(status).json({ success: false, message: error });
        if (!parseIsoDate(date)) return res.status(400).json({ success: false, message: 'That date is not valid.' });

        const reason = String(req.body.reason || '').trim().slice(0, 200) || undefined;
        const now = Date.now();
        const created = [];
        const skipped = [];
        const seen = new Set();

        for (const cell of cells) {
            const courtName = cell && cell.courtName;
            const time = cell && cell.time;
            const id = `${courtName}|${time}`;
            if (seen.has(id)) continue;
            seen.add(id);

            const slot = resolveSlot(venue, { courtName, date, time });
            if (slot.error) { skipped.push({ courtName, time, why: slot.error }); continue; }
            if (slot.start + SLOT_MS <= now) { skipped.push({ courtName, time, why: 'This slot is already over.' }); continue; }
            if (slot.start > now + MAX_DAYS_AHEAD * DAY_MS) { skipped.push({ courtName, time, why: `Slots can be blocked up to ${MAX_DAYS_AHEAD} days ahead.` }); continue; }

            const key = { turfName: venue.name, date: slot.dateLabel, time, courtName: slot.court.name };
            const conflict = await Booking.findOne(slotConflictQuery(key)).lean();
            if (conflict) { skipped.push({ courtName, time, why: describeConflict(conflict) }); continue; }

            const doc = await Booking.create({
                turfName: venue.name,
                sport: sportOf(slot.court),
                date: slot.dateLabel,
                timeSlot: slot.timeSlot,
                price: '0',
                user: 'Blocked by venue',
                note: reason,
                source: 'block',
                status: 'Blocked',
                color: 'bg-slate-500'
            });
            if (await lostRace(doc, key)) {
                await doc.deleteOne();
                skipped.push({ courtName, time, why: 'Someone booked this slot a moment ago.' });
                continue;
            }
            created.push(toItem(doc.toObject(), now));
        }

        const parts = [];
        if (created.length) parts.push(`Blocked ${created.length} slot${created.length === 1 ? '' : 's'}. Players can't book ${created.length === 1 ? 'it' : 'them'} until you open ${created.length === 1 ? 'it' : 'them'} again.`);
        if (skipped.length) parts.push(`${skipped.length} slot${skipped.length === 1 ? ' was' : 's were'} skipped because ${skipped.length === 1 ? "it's" : "they're"} booked or already over.`);
        res.status(created.length ? 201 : 409).json({
            success: created.length > 0,
            message: parts.join(' ') || 'Nothing was blocked.',
            data: { created, skipped }
        });
    } catch (error) {
        console.error('Block Slots Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   DELETE /api/bookings/blocks/:id
// @desc    Put a blocked slot back on sale
// @access  Partner (own venues) / Admin
exports.deleteBlock = async (req, res) => {
    try {
        const block = await Booking.findById(req.params.id);
        if (!block || block.status !== 'Blocked') {
            return res.status(404).json({ success: false, message: 'That block was not found. It may have been removed already.' });
        }
        if (!isAdmin(req)) {
            const owned = await Venue.exists({ name: block.turfName, owner: req.user.id });
            if (!owned) return res.status(403).json({ success: false, message: 'You can only manage your own venues.' });
        }
        await block.deleteOne();
        const t = parseTimeSlot(block.timeSlot);
        res.status(200).json({ success: true, message: `${t ? `${t.time} on ${t.courtName}` : 'The slot'} is open for booking again.`, data: { _id: block._id } });
    } catch (error) {
        console.error('Unblock Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};
