// Partner analytics report: earnings over a chosen period, split by venue and court,
// the busiest days and hours, and where the money comes from (online vs at the venue).
// Every date here is the day the game is played (not the day it was booked), in venue time.
const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const Venue = require('../models/Venue');
const {
    bookingSlotStart, isNoShow, bookingMoney, isActiveBooking, COMMISSION_RATE, venueSlots, venueCourts,
    parseTimeSlot, parseTimeToMinutes, parseBookingDate, venueDateIso
} = require('../utils/bookingRules');

const DAY = 24 * 60 * 60 * 1000;
const OFFSET_MS = (Number.isFinite(Number(process.env.VENUE_UTC_OFFSET_MINUTES)) ? Number(process.env.VENUE_UTC_OFFSET_MINUTES) : 330) * 60 * 1000;
const RANGES = ['30d', '90d', '12m', 'all'];
const MAX_MONTHS = 36;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const round = (n) => Math.round(Number(n) || 0);
// Whole venue-local days since 1970 for an instant
const localDay = (ms) => Math.floor((ms + OFFSET_MS) / DAY);
// Venue-local midnight (as an instant) of a local day number
const dayStart = (day) => day * DAY - OFFSET_MS;
const localYm = (ms) => {
    const d = new Date(ms + OFFSET_MS);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() };
};
const dayLabel = (day) => new Date(day * DAY).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const monthLabel = (y, m, withYear) => new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-IN', { month: 'short', ...(withYear ? { year: '2-digit' } : {}), timeZone: 'UTC' });
// "06:00 PM" -> 18; "12:00 AM" is the last slot of the day, so it sorts as 24
const slotHour = (time) => {
    const m = parseTimeToMinutes(time);
    if (m === null) return null;
    const h = Math.floor(m / 60);
    return h === 0 ? 24 : h;
};
const hourLabel = (h) => {
    const hh = h % 24;
    return `${hh % 12 === 0 ? 12 : hh % 12} ${hh < 12 ? 'AM' : 'PM'}`;
};
const playerKey = (b) => String(b.userId || b.user || b._id);

// Totals for a list of rows
const summarize = (rows, courtHours) => {
    const played = rows.filter((r) => r.active);
    const net = rows.reduce((s, r) => s + r.money.net, 0);
    return {
        gross: round(rows.reduce((s, r) => s + r.money.gross, 0)),
        net: round(net),
        platform: round(rows.reduce((s, r) => s + r.money.platform, 0)),
        bookings: played.length,
        players: new Set(played.map((r) => playerKey(r.b))).size,
        noShows: rows.filter((r) => r.noShow).length,
        occupancy: courtHours > 0 ? Math.min(100, Math.round((played.length / courtHours) * 1000) / 10) : 0,
        avgNet: played.length ? round(net / played.length) : 0
    };
};

// @route   GET /api/analytics/partner-report?range=30d|90d|12m|all&venueId=
// @access  Partner (own venues) / Admin (all venues, or one)
exports.getPartnerReport = async (req, res) => {
    try {
        const range = RANGES.includes(req.query.range) ? req.query.range : '30d';
        const admin = String(req.user.role || '').toLowerCase() === 'admin';
        const venueQuery = admin ? {} : { owner: req.user.id };
        if (req.query.venueId) {
            if (!mongoose.Types.ObjectId.isValid(String(req.query.venueId))) {
                return res.status(400).json({ success: false, message: 'Pick one of your venues.' });
            }
            venueQuery._id = req.query.venueId;
        }
        const venues = await Venue.find(venueQuery).select('name slots courts createdAt').lean();
        const names = venues.map((v) => v.name);
        const capacityOf = (v) => venueSlots(v).length * venueCourts(v).length;

        const bookings = names.length
            ? await Booking.find({ turfName: { $in: names }, status: { $ne: 'Blocked' } })
                .select('turfName user userId date timeSlot price status orderId paymentId adminCommission partnerShare refundAmount isCheckedIn createdAt')
                .populate('userId', 'first_name last_name')
                .lean()
            : [];

        const now = Date.now();
        const today = localDay(now);
        const rows = bookings.map((b) => {
            const start = bookingSlotStart(b);
            const at = (start || new Date(b.createdAt)).getTime();
            return { b, at, day: localDay(at), money: bookingMoney(b), active: isActiveBooking(b), noShow: isNoShow(b, now) };
        });
        const pastRows = rows.filter((r) => r.at <= now);

        // Occupancy only counts the days a venue was open for booking: from when it was
        // added (or its first booking, if older) up to today
        const openDayByVenue = {};
        venues.forEach((v) => { openDayByVenue[v.name] = v.createdAt ? localDay(new Date(v.createdAt).getTime()) : -Infinity; });
        pastRows.forEach((r) => {
            if (r.b.turfName in openDayByVenue) openDayByVenue[r.b.turfName] = Math.min(openDayByVenue[r.b.turfName], r.day);
        });
        // court-hours on offer between two local days (inclusive)
        const venueHours = (v, from, to) => {
            const start = Math.max(from, openDayByVenue[v.name]);
            return to >= start ? capacityOf(v) * (to - start + 1) : 0;
        };
        const offered = (from, to) => venues.reduce((s, v) => s + venueHours(v, from, to), 0);

        // ---- period --------------------------------------------------------
        const firstDay = pastRows.length ? Math.min(...pastRows.map((r) => r.day)) : today;
        let fromDay;
        if (range === '30d') fromDay = today - 29;
        else if (range === '90d') fromDay = today - 89;
        else if (range === '12m') {
            const { y, m } = localYm(now);
            fromDay = localDay(Date.UTC(y, m - 11, 1) - OFFSET_MS);
        } else fromDay = Math.max(firstDay, today - MAX_MONTHS * 31);
        const days = today - fromDay + 1;
        const inPeriod = pastRows.filter((r) => r.day >= fromDay);
        const totals = summarize(inPeriod, offered(fromDay, today));

        let previous = null;
        if (range !== 'all') {
            const prevRows = pastRows.filter((r) => r.day >= fromDay - days && r.day < fromDay);
            previous = prevRows.length ? summarize(prevRows, offered(fromDay - days, fromDay - 1)) : null;
        }

        // ---- earnings over time --------------------------------------------
        const series = [];
        if (range === '30d' || range === '90d') {
            const step = range === '30d' ? 1 : 7;
            const count = Math.ceil(days / step);
            for (let i = count - 1; i >= 0; i--) {
                const end = today - i * step;
                const start = Math.max(fromDay, end - step + 1);
                const list = inPeriod.filter((r) => r.day >= start && r.day <= end);
                series.push({
                    label: step === 1 ? dayLabel(end) : dayLabel(start),
                    net: round(list.reduce((s, r) => s + r.money.net, 0)),
                    gross: round(list.reduce((s, r) => s + r.money.gross, 0)),
                    bookings: list.filter((r) => r.active).length
                });
            }
        } else {
            const { y: ty, m: tm } = localYm(now);
            const { y: fy, m: fm } = localYm(dayStart(fromDay));
            const months = Math.min(MAX_MONTHS, (ty - fy) * 12 + (tm - fm) + 1);
            const spansYears = months > 12 || fy !== ty;
            for (let i = months - 1; i >= 0; i--) {
                const d = new Date(Date.UTC(ty, tm - i, 1));
                const y = d.getUTCFullYear();
                const m = d.getUTCMonth();
                const list = inPeriod.filter((r) => { const k = localYm(r.at); return k.y === y && k.m === m; });
                series.push({
                    label: monthLabel(y, m, spansYears),
                    net: round(list.reduce((s, r) => s + r.money.net, 0)),
                    gross: round(list.reduce((s, r) => s + r.money.gross, 0)),
                    bookings: list.filter((r) => r.active).length
                });
            }
        }

        // ---- by venue and by court ------------------------------------------
        const byVenue = Object.fromEntries(names.map((n) => [n, { name: n, gross: 0, net: 0, bookings: 0, noShows: 0 }]));
        const byCourt = {};
        inPeriod.forEach((r) => {
            const v = byVenue[r.b.turfName];
            if (!v) return;
            v.gross += r.money.gross;
            v.net += r.money.net;
            if (r.active) v.bookings += 1;
            if (r.noShow) v.noShows += 1;
            const court = (parseTimeSlot(r.b.timeSlot) || {}).courtName || 'Other';
            const key = `${r.b.turfName}|${court}`;
            byCourt[key] = byCourt[key] || { venue: r.b.turfName, court, gross: 0, net: 0, bookings: 0 };
            byCourt[key].gross += r.money.gross;
            byCourt[key].net += r.money.net;
            if (r.active) byCourt[key].bookings += 1;
        });
        const venueByName = Object.fromEntries(venues.map((v) => [v.name, v]));
        const venueList = Object.values(byVenue)
            .map((v) => {
                const hoursOffered = venueHours(venueByName[v.name], fromDay, today);
                return {
                    ...v,
                    gross: round(v.gross),
                    net: round(v.net),
                    occupancy: hoursOffered > 0 ? Math.min(100, Math.round((v.bookings / hoursOffered) * 1000) / 10) : 0
                };
            })
            .sort((a, b) => b.net - a.net || b.bookings - a.bookings || a.name.localeCompare(b.name));
        const courtList = Object.values(byCourt)
            .map((c) => ({ ...c, gross: round(c.gross), net: round(c.net) }))
            .filter((c) => c.bookings > 0 || c.net > 0)
            .sort((a, b) => b.net - a.net || b.bookings - a.bookings);

        // ---- busiest days and hours ------------------------------------------
        const hourSet = new Set();
        venues.forEach((v) => venueSlots(v).forEach((t) => { const h = slotHour(t); if (h !== null) hourSet.add(h); }));
        const cellsByKey = {};
        inPeriod.filter((r) => r.active).forEach((r) => {
            const parts = parseBookingDate(r.b.date);
            const t = parseTimeSlot(r.b.timeSlot);
            const h = t ? slotHour(t.time) : null;
            if (!parts || h === null) return;
            const wd = (new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).getUTCDay() + 6) % 7;
            hourSet.add(h);
            cellsByKey[`${wd}|${h}`] = (cellsByKey[`${wd}|${h}`] || 0) + 1;
        });
        const hours = [...hourSet].sort((a, b) => a - b);
        const cells = WEEKDAYS.map((_, wd) => hours.map((h) => cellsByKey[`${wd}|${h}`] || 0));
        const heatmap = {
            days: WEEKDAYS,
            hours: hours.map(hourLabel),
            cells,
            max: Math.max(0, ...cells.flat())
        };

        // ---- where the money comes from --------------------------------------
        const online = inPeriod.filter((r) => r.active && r.b.orderId);
        const atVenue = inPeriod.filter((r) => r.active && !r.b.orderId);
        const fees = inPeriod.filter((r) => !r.active && r.money.gross > 0);
        const refunded = inPeriod.filter((r) => Number(r.b.refundAmount) > 0);
        const ahead = rows.filter((r) => r.at > now && r.active);
        const sum = (list, k) => round(list.reduce((s, r) => s + r.money[k], 0));
        const payout = {
            commissionRate: Math.round(COMMISSION_RATE() * 100),
            online: { count: online.length, gross: sum(online, 'gross'), commission: sum(online, 'platform'), net: sum(online, 'net') },
            atVenue: { count: atVenue.length, gross: sum(atVenue, 'gross') },
            cancelFees: { count: fees.length, gross: sum(fees, 'gross'), commission: sum(fees, 'platform'), net: sum(fees, 'net') },
            refunds: {
                count: refunded.length,
                amount: round(refunded.reduce((s, r) => s + Number(r.b.refundAmount || 0), 0)),
                pending: refunded.filter((r) => /^refund pending$/i.test(r.b.status || '')).length
            },
            total: totals.net,
            ahead: { count: ahead.length, net: sum(ahead, 'net') }
        };

        // ---- newest bookings --------------------------------------------------
        const latest = bookings
            .filter((b) => !(/^pending$/i.test(b.status || '') && b.orderId && !b.paymentId))
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
            .slice(0, 5)
            .map((b) => {
                const t = parseTimeSlot(b.timeSlot) || {};
                return {
                    _id: b._id,
                    player: b.userId && b.userId.first_name ? `${b.userId.first_name} ${b.userId.last_name || ''}`.trim() : (b.user || 'Walk-in'),
                    venue: b.turfName,
                    court: t.courtName || null,
                    time: t.time || null,
                    date: b.date,
                    status: b.status,
                    noShow: isNoShow(b, now),
                    online: Boolean(b.orderId),
                    venueShare: round(bookingMoney(b).net),
                    createdAt: b.createdAt
                };
            });

        res.status(200).json({
            success: true,
            data: {
                range,
                from: new Date(dayStart(fromDay)).toISOString(),
                // the period's first and last play dates, in venue time ("YYYY-MM-DD")
                fromDate: new Date(fromDay * DAY).toISOString().slice(0, 10),
                to: new Date(now).toISOString(),
                today: venueDateIso(),
                days,
                venueCount: names.length,
                totals,
                previous,
                series,
                venues: venueList,
                courts: courtList,
                heatmap,
                payout,
                latest
            }
        });
    } catch (error) {
        console.error('Partner Report Error:', error);
        res.status(500).json({ success: false, message: "Couldn't load your report. Please try again." });
    }
};
