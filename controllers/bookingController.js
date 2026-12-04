const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const { sendBookingConfirmation, sendBookingCancellation, sendSelfCancellationEmail } = require('../utils/sendEmail');
const User = require('../models/User');
const { createNotification } = require('./notificationController');
const { addXP } = require('./leaderboardController');
const Venue = require('../models/Venue');
const {
    activeHoldFilter, slotConflictQuery, parseTimeSlot, cancellationQuote, FULL_REFUND_HOURS, LATE_CANCEL_FEE_PERCENT,
    bookingSlotStart, formatVenueTime, isNoShow, SLOT_MINUTES, CHECKIN_OPENS_MINUTES, bookingMoney
} = require('../utils/bookingRules');
const { refundPayment, AUTO_REFUND_NOTE, MANUAL_REFUND_NOTE } = require('../utils/refunds');

const BOOKING_STATUSES = ['Pending', 'Confirmed', 'Completed', 'Cancelled', 'Rejected', 'Expired', 'Refund Pending', 'Refunded'];
const STATUS_COLORS = {
    Pending: 'bg-yellow-500', Confirmed: 'bg-emerald-500', Completed: 'bg-blue-500',
    Cancelled: 'bg-red-500', Rejected: 'bg-red-500', Expired: 'bg-slate-500',
    'Refund Pending': 'bg-orange-500', Refunded: 'bg-slate-500'
};

// @route   POST /api/bookings
// @desc    Record an offline/walk-in booking. Athletes book online through /api/payments/order.
// @access  Partner (own venues) / Admin
exports.createBooking = async (req, res) => {
    try {
        const { turfName, sport, date, timeSlot, price, user } = req.body;
        if (!turfName || !sport || !date || !timeSlot || price === undefined) {
            return res.status(400).json({ success: false, message: 'turfName, sport, date, timeSlot and price are required' });
        }

        if (req.user.role === 'partner') {
            const owned = await Venue.exists({ name: turfName, owner: req.user.id });
            if (!owned) {
                return res.status(403).json({ success: false, message: 'You can only add bookings to your own venues' });
            }
        }

        // Check for double bookings (same venue, date, start time and court)
        const t = parseTimeSlot(timeSlot);
        const conflict = await Booking.findOne(t
            ? slotConflictQuery({ turfName, date, time: t.time, courtName: t.courtName })
            : { turfName, date, timeSlot, ...activeHoldFilter() });

        if (conflict) {
            return res.status(400).json({
                success: false,
                message: `Slot unavailable! ${turfName} is already booked on ${date} at ${timeSlot}.`
            });
        }

        const booking = await Booking.create({
            turfName,
            sport,
            date,
            timeSlot,
            price: String(price),
            user: user || 'Walk-in Guest',
            status: 'Confirmed',
            color: STATUS_COLORS.Confirmed
        });
        
        // Send email confirmation
        try {
            const email = (req.user && req.user.email) || req.body.email;
            if (email) {
                sendBookingConfirmation({
                    email: email,
                    name: (req.user && req.user.first_name) || req.body.user || 'Champion',
                    venueName: booking.turfName,
                    date: booking.date,
                    timeSlot: booking.timeSlot
                });
            }
        } catch (emailErr) {
            console.error('Email confirmation error:', emailErr);
        }

        // Trigger System Notifications
        if (req.user) {
            // 1. Notify the Athlete (User)
            await createNotification({
                recipient: req.user.id,
                type: 'BOOKING',
                message: `Booking secured for ${booking.turfName} on ${booking.date}. Prepare for kick-off!`,
                link: '/bookings'
            });

            // 2. Notify the Venue Owner (Partner)
            try {
                const venue = await Venue.findOne({ name: booking.turfName });
                if (venue && venue.owner) {
                    await createNotification({
                        recipient: venue.owner,
                        sender: req.user.id,
                        type: 'BOOKING',
                        message: `New booking finalized at ${venue.name} by ${req.user.first_name || 'Champion'}.`,
                        link: '/partner/bookings'
                    });
                }
            } catch (pNotifErr) {
                console.error('Partner Notification Failure:', pNotifErr);
            }
        }

        // No XP here: walk-in bookings aren't linked to a player account, and req.user is the
        // partner or admin recording it. Players earn booking XP when an online payment is verified.

        res.status(201).json({ success: true, data: booking });
    } catch (error) {
        console.error("Create Booking Error:", error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   GET /api/bookings/public
// @desc    Get all bookings for a specific venue for slot UI blocking
// @access  Public
exports.getPublicBookings = async (req, res) => {
    try {
        const { turfName, date } = req.query;
        // Only bookings that actually occupy a slot: confirmed ones and fresh unpaid holds
        const query = activeHoldFilter();

        if (turfName) query.turfName = turfName;
        if (date) query.date = date;

        // Return only the fields needed to block UI (hide user details)
        const bookings = await Booking.find(query).select('turfName sport date timeSlot status userId orderId paymentId').lean();
        const me = req.user ? String(req.user._id) : null;
        // Flag the requester's own unpaid hold so they can retry checkout; never expose who booked
        const data = bookings.map(({ userId, orderId, paymentId, ...b }) => ({
            ...b,
            mine: Boolean(me && String(userId) === me && orderId && !paymentId && /^pending$/i.test(b.status))
        }));
        res.status(200).json({ success: true, data });
    } catch (error) {
        console.error("Get Public Bookings Error:", error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   GET /api/bookings
// @desc    Get all bookings (Partner Admin view)
// @access  Public
exports.getAllBookings = async (req, res) => {
    try {
        let query = {};
        
        // If requester is a Partner, only show bookings for THEIR venues
        if (req.user && req.user.role === 'partner') {
            const Venue = require('../models/Venue');
            const myVenues = await Venue.find({ owner: req.user.id });
            const myVenueNames = myVenues.map(v => v.name);
            query = { turfName: { $in: myVenueNames } };
        } 
        // If regular user (athlete), only show THEIR bookings
        else if (req.user && req.user.role !== 'admin') {
            query = { userId: req.user.id };
        }
        // Admin stays empty query (returns all)

        // Blocked slots aren't bookings; partners see them on the schedule
        query.status = { $ne: 'Blocked' };
        const bookings = await Booking.find(query).sort({ createdAt: -1 }).lean();
        const now = Date.now();
        res.status(200).json({
            success: true,
            data: bookings.map((b) => {
                const t = parseTimeSlot(b.timeSlot);
                const start = bookingSlotStart(b);
                return {
                    ...b,
                    // the slot ended and the player never checked in (worked out live, nothing is stored)
                    noShow: isNoShow(b, now),
                    // what the venue keeps from this booking (after TurfX's commission on online payments)
                    venueShare: Math.round(bookingMoney(b).net),
                    time: t ? t.time : null,
                    courtName: t ? t.courtName : null,
                    slotStart: start ? start.toISOString() : null
                };
            })
        });
    } catch (error) {
        console.error("Get All Bookings Error:", error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// Status changes a partner can make, by the booking's current status. Anything else is closed:
// a cancelled or refunded booking can't be brought back, and a used one can't be cancelled.
const PARTNER_TRANSITIONS = {
    pending: ['Confirmed', 'Cancelled', 'Rejected'],
    confirmed: ['Completed', 'Cancelled'],
};

const priceOf = (booking) => {
    const n = parseFloat(String(booking.price || '').replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) ? n : 0;
};

const sendVenueCancellationNotice = async (booking, { reason, refundAmount, refundNote }) => {
    if (!booking.userId) return;
    const user = booking.userId.email ? booking.userId : await User.findById(booking.userId).select('email first_name');
    const refundText = refundAmount > 0 ? ` You'll get a full refund of ₹${refundAmount}.` : '';
    await createNotification({
        recipient: user?._id || booking.userId,
        type: 'BOOKING',
        message: `${booking.turfName} cancelled your booking on ${booking.date}.${reason ? ` Reason: ${reason}.` : ''}${refundText}`,
        link: '/bookings'
    });
    if (user && user.email) {
        try {
            sendBookingCancellation({
                email: user.email,
                name: user.first_name || booking.user || 'there',
                venueName: booking.turfName,
                date: booking.date,
                timeSlot: booking.timeSlot,
                reason,
                refundAmount,
                refundNote
            });
        } catch (mailErr) {
            console.error('Cancellation email failed:', mailErr.message);
        }
    }
};

// A paid online booking cancelled by the venue: the player always gets everything back
const cancelPaidBookingByVenue = async (existing, { status, reason, by }) => {
    const amount = priceOf(existing);
    const claimed = await Booking.findOneAndUpdate(
        { _id: existing._id, status: existing.status, isCheckedIn: { $ne: true } },
        {
            $set: {
                status: 'Refund Pending',
                color: STATUS_COLORS['Refund Pending'],
                cancelledAt: new Date(),
                cancelledBy: by,
                cancelReason: reason || undefined,
                refundAmount: amount,
                adminCommission: 0,
                partnerShare: 0
            }
        },
        { returnDocument: 'after' }
    );
    if (!claimed) return { changed: true };

    const refund = await refundPayment({
        paymentId: claimed.paymentId,
        amount,
        notes: { bookingId: String(claimed._id), reason: `Cancelled by ${by === 'admin' ? 'TurfX' : 'venue'}` }
    });
    const booking = await Booking.findByIdAndUpdate(
        claimed._id,
        refund.ok
            ? { $set: { status, color: STATUS_COLORS[status], refundId: refund.id || undefined, refundStatus: refund.status } }
            : { $set: { refundStatus: 'failed' } },
        { returnDocument: 'after' }
    ).populate('userId', 'email first_name');

    const { BOOKING_XP } = require('./paymentController');
    await addXP(claimed.userId, -BOOKING_XP, 'totalBookings', -1);

    const refundNote = refund.ok ? AUTO_REFUND_NOTE : MANUAL_REFUND_NOTE;
    await sendVenueCancellationNotice(booking, { reason, refundAmount: amount, refundNote });
    return { booking, refunded: refund.ok, amount };
};

// @route   PATCH /api/bookings/:id
// @desc    Partner/admin changes a booking's status. Cancelling a paid online booking refunds it in full.
// @access  Partner (own venues) / Admin
exports.updateBookingStatus = async (req, res) => {
    try {
        const { status } = req.body;
        const reason = String(req.body.reason || '').trim().slice(0, 200);
        if (!BOOKING_STATUSES.includes(status)) {
            return res.status(400).json({ success: false, message: `Status must be one of ${BOOKING_STATUSES.join(', ')}` });
        }

        const existing = await Booking.findById(req.params.id);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Booking not found' });
        }

        const admin = String(req.user.role).toLowerCase() === 'admin';
        if (!admin) {
            const owned = await Venue.exists({ name: existing.turfName, owner: req.user.id });
            if (!owned) {
                return res.status(403).json({ success: false, message: 'You can only manage bookings for your own venues' });
            }
            const allowed = PARTNER_TRANSITIONS[String(existing.status || '').toLowerCase()] || [];
            if (!allowed.includes(status)) {
                return res.status(400).json({
                    success: false,
                    message: allowed.length
                        ? `A ${existing.status.toLowerCase()} booking can't be marked ${status.toLowerCase()}.`
                        : `This booking is already ${String(existing.status).toLowerCase()}, so it can't be changed.`
                });
            }
            // An online booking is only "Confirmed" once Razorpay has verified the payment
            if (status === 'Confirmed' && existing.orderId && !existing.paymentId) {
                return res.status(400).json({ success: false, message: 'This booking has not been paid yet and cannot be confirmed.' });
            }
        }

        const by = admin ? 'admin' : 'partner';
        const cancelling = status === 'Cancelled' || status === 'Rejected';
        const paidOnline = Boolean(existing.orderId && existing.paymentId);

        if (cancelling && paidOnline && /^confirmed$/i.test(existing.status || '') && !existing.isCheckedIn) {
            const result = await cancelPaidBookingByVenue(existing, { status, reason, by });
            if (result.changed) {
                return res.status(409).json({ success: false, message: 'This booking just changed. Please refresh and try again.' });
            }
            return res.status(200).json({
                success: true,
                message: result.refunded
                    ? `Booking cancelled. ₹${result.amount} is being refunded to the player.`
                    : `Booking cancelled. The ₹${result.amount} refund couldn't start automatically, so it's marked "Refund pending" for the team.`,
                data: result.booking
            });
        }

        // "Completed" from the partner = the player turned up (for walk-ins and anyone the scanner missed)
        if (status === 'Completed' && !existing.isCheckedIn) {
            const start = bookingSlotStart(existing);
            if (start && Date.now() < start.getTime() - CHECKIN_OPENS_MINUTES * 60 * 1000) {
                return res.status(400).json({ success: false, message: `It's too early to mark this player as arrived. The slot starts at ${formatVenueTime(start)} on ${existing.date}.` });
            }
            existing.isCheckedIn = true;
            existing.checkInTime = new Date();
        }

        existing.status = status;
        existing.color = STATUS_COLORS[status] || existing.color;
        if (cancelling) {
            existing.cancelledAt = new Date();
            existing.cancelledBy = by;
            if (reason) existing.cancelReason = reason;
        }
        await existing.save();
        const booking = await existing.populate('userId', 'email first_name');

        if (cancelling) {
            await sendVenueCancellationNotice(booking, { reason, refundAmount: 0 });
        } else if (booking.userId && booking.userId._id) {
            await createNotification({
                recipient: booking.userId._id,
                type: 'BOOKING',
                message: `Your booking at ${booking.turfName} on ${booking.date} is now ${status.toLowerCase()}.`,
                link: '/bookings'
            });
        }

        res.status(200).json({ success: true, message: status === 'Completed' ? 'Marked as arrived.' : `Booking marked ${status.toLowerCase()}.`, data: booking });
    } catch (error) {
        console.error("Update Status Error:", error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   PATCH /api/bookings/:id/check-in
// @desc    Check a player in at the gate (QR code or the last 15 characters of the booking ID)
// @access  Partner (own venues) / Admin
// Only works on the day: from CHECKIN_OPENS_MINUTES before the slot until the slot ends.
// What the gate needs to see about a pass: who, where and when
const passInfo = (b) => {
    const t = parseTimeSlot(b.timeSlot);
    const player = b.userId && b.userId.first_name ? `${b.userId.first_name} ${b.userId.last_name || ''}`.trim() : (b.user || 'Walk-in');
    return {
        id: b._id,
        code: String(b._id).slice(-15).toUpperCase(),
        player,
        venue: b.turfName,
        court: t ? t.courtName : null,
        time: t ? t.time : null,
        date: b.date,
        sport: b.sport,
        checkInTime: b.checkInTime || null
    };
};

exports.verifyCheckIn = async (req, res) => {
    try {
        let bookingId = String(req.params.id || '').trim();

        if (bookingId.length === 15) {
            // Manual pass code: the last 15 characters of the booking ID
            if (!/^[a-f0-9]{15}$/i.test(bookingId)) {
                return res.status(400).json({ success: false, code: 'BAD_CODE', message: "That isn't a TurfX pass code. Pass codes use only the letters A-F and numbers." });
            }
            const findByCode = async (match) => {
                const [hit] = await Booking.aggregate([
                    { $match: match },
                    { $match: { $expr: { $regexMatch: { input: { $toString: '$_id' }, regex: `${bookingId}$`, options: 'i' } } } },
                    { $limit: 1 },
                    { $project: { _id: 1 } }
                ]);
                return hit;
            };
            let match;
            if (String(req.user.role).toLowerCase() === 'partner') {
                const names = (await Venue.find({ owner: req.user.id }).select('name').lean()).map((v) => v.name);
                // Searched within the partner's venues first; a pass for someone else's venue falls through to the venue check below
                match = (names.length && await findByCode({ turfName: { $in: names } })) || await findByCode({});
            } else {
                match = await findByCode({});
            }
            if (!match) {
                return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'No booking matches that pass code.' });
            }
            bookingId = match._id;
        } else if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ success: false, code: 'BAD_CODE', message: "That isn't a TurfX pass. Pass codes are 15 characters long." });
        }

        const booking = await Booking.findById(bookingId).populate('userId', 'first_name last_name');
        if (!booking) {
            return res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'No booking found for this pass.' });
        }

        if (String(req.user.role).toLowerCase() === 'partner') {
            const venue = await Venue.exists({ name: booking.turfName, owner: req.user.id });
            if (!venue) {
                return res.status(403).json({ success: false, code: 'WRONG_VENUE', message: `This pass is for ${booking.turfName}, which isn't one of your venues.`, pass: { venue: booking.turfName } });
            }
        }

        if (booking.isCheckedIn) {
            return res.status(400).json({
                success: false,
                code: 'ALREADY_IN',
                message: `Already checked in at ${formatVenueTime(new Date(booking.checkInTime))}.`,
                data: booking,
                pass: passInfo(booking)
            });
        }

        if (booking.status !== 'Confirmed') {
            return res.status(400).json({
                success: false,
                code: 'NOT_CONFIRMED',
                message: `This booking can't be used: it is ${String(booking.status).toLowerCase()}.`,
                data: booking,
                pass: passInfo(booking)
            });
        }

        const start = bookingSlotStart(booking);
        if (start) {
            const now = Date.now();
            const opens = start.getTime() - CHECKIN_OPENS_MINUTES * 60 * 1000;
            const ends = start.getTime() + SLOT_MINUTES * 60 * 1000;
            if (now < opens) {
                return res.status(400).json({
                    success: false,
                    code: 'TOO_EARLY',
                    message: `Too early. This booking is for ${booking.date} at ${formatVenueTime(start)}; check-in opens ${CHECKIN_OPENS_MINUTES} minutes before.`,
                    data: booking,
                pass: passInfo(booking)
                });
            }
            if (now > ends) {
                return res.status(400).json({
                    success: false,
                    code: 'ENDED',
                    message: `This slot (${booking.date}, ${formatVenueTime(start)}) has already ended.`,
                    data: booking,
                pass: passInfo(booking)
                });
            }
        }

        // Atomic, so two scans at once can't both check in (or both award XP)
        const updated = await Booking.findOneAndUpdate(
            { _id: booking._id, status: 'Confirmed', isCheckedIn: { $ne: true } },
            { $set: { isCheckedIn: true, checkInTime: new Date(), status: 'Completed', color: STATUS_COLORS.Completed } },
            { returnDocument: 'after' }
        ).populate('userId', 'first_name last_name');
        if (!updated) {
            return res.status(409).json({ success: false, code: 'ALREADY_IN', message: 'This pass was just checked in.' });
        }

        if (updated.userId) {
            // XP for actually turning up (the booking itself was already counted when it was paid)
            await addXP(updated.userId._id, 25);
            await createNotification({
                recipient: updated.userId._id,
                type: 'SYSTEM',
                message: `You're checked in at ${updated.turfName}. Have a great game!`,
                link: '/bookings'
            });
        }

        res.status(200).json({ success: true, message: 'Checked in. Enjoy the game!', data: updated, pass: passInfo(updated) });
    } catch (error) {
        console.error("Check-in Error:", error);
        res.status(500).json({ success: false, message: 'Something went wrong while checking in. Please try again.' });
    }
};

// ---------------------------------------------------------------------------
// Players cancelling their own bookings
// ---------------------------------------------------------------------------

const CANCEL_POLICY = `Cancel ${FULL_REFUND_HOURS} hours or more before your slot for a full refund. Later than that, ${LATE_CANCEL_FEE_PERCENT}% of the price is kept as a late-cancellation fee.`;
const formatRupees = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// Can this player cancel this booking right now, and what would they get back?
const selfCancelCheck = (booking) => {
    const status = String(booking.status || '');
    if (booking.isCheckedIn || /^completed$/i.test(status)) {
        return { canCancel: false, reason: 'This booking has already been used, so it can no longer be cancelled.' };
    }
    if (/^(cancelled|rejected|expired|refund pending|refunded)$/i.test(status)) {
        return { canCancel: false, reason: `This booking is already ${status.toLowerCase()}.` };
    }
    const online = Boolean(booking.orderId);
    if (/^pending$/i.test(status)) {
        if (online && !booking.paymentId) {
            // An unpaid checkout: nothing was charged, so there is nothing to refund
            return { canCancel: true, kind: 'unpaid', paid: 0, fee: 0, refundAmount: 0, fullRefund: true, feePercent: 0 };
        }
        return { canCancel: false, reason: 'This booking was made at the venue. Please contact the venue to cancel it.' };
    }
    if (/^confirmed$/i.test(status)) {
        if (!online || !booking.paymentId) {
            return { canCancel: false, reason: 'This booking was made at the venue. Please contact the venue to cancel it.' };
        }
        const quote = cancellationQuote(booking);
        if (quote.error) return { canCancel: false, reason: quote.error };
        return { canCancel: true, kind: 'paid', ...quote };
    }
    return { canCancel: false, reason: 'This booking cannot be cancelled online. Please contact the venue.' };
};

const findOwnBooking = async (req) => {
    const booking = await Booking.findById(req.params.id);
    if (!booking || String(booking.userId) !== String(req.user._id)) return null;
    return booking;
};

// @route   GET /api/bookings/:id/cancel-quote
// @desc    What the player would get back if they cancelled now
// @access  The player who made the booking
exports.getCancelQuote = async (req, res) => {
    try {
        const booking = await findOwnBooking(req);
        if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
        res.status(200).json({ success: true, data: { ...selfCancelCheck(booking), policy: CANCEL_POLICY } });
    } catch (error) {
        console.error('Cancel Quote Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   PATCH /api/bookings/:id/cancel
// @desc    The player cancels their own booking; paid bookings are refunded through Razorpay
// @access  The player who made the booking
exports.cancelMyBooking = async (req, res) => {
    try {
        const booking = await findOwnBooking(req);
        if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

        const check = selfCancelCheck(booking);
        if (!check.canCancel) return res.status(400).json({ success: false, message: check.reason });

        const now = new Date();
        const changed = () => res.status(409).json({ success: false, message: 'This booking just changed. Please refresh and try again.' });

        // Unpaid checkout: release the slot, nothing to refund
        if (check.kind === 'unpaid') {
            const cancelled = await Booking.findOneAndUpdate(
                { _id: booking._id, status: booking.status, paymentId: { $in: [null, ''] } },
                { $set: { status: 'Cancelled', color: STATUS_COLORS.Cancelled, cancelledAt: now, cancelledBy: 'user', refundAmount: 0 } },
                { returnDocument: 'after' }
            );
            if (!cancelled) return changed();
            return res.status(200).json({ success: true, message: 'Your booking has been cancelled. You were not charged.', data: cancelled });
        }

        // Paid booking. Claim it atomically first, so a double click (or a check-in at the
        // same moment) can never refund twice.
        const paid = Number(check.paid) || 0;
        const kept = paid > 0 ? (paid - check.refundAmount) / paid : 0; // share of the price the venue/platform keep
        const claimed = await Booking.findOneAndUpdate(
            { _id: booking._id, status: booking.status, isCheckedIn: { $ne: true } },
            {
                $set: {
                    status: 'Refund Pending',
                    color: STATUS_COLORS['Refund Pending'],
                    cancelledAt: now,
                    cancelledBy: 'user',
                    refundAmount: check.refundAmount,
                    adminCommission: Math.round((Number(booking.adminCommission) || 0) * kept * 100) / 100,
                    partnerShare: Math.round((Number(booking.partnerShare) || 0) * kept * 100) / 100
                }
            },
            { returnDocument: 'after' }
        );
        if (!claimed) return changed();

        const { BOOKING_XP } = require('./paymentController');

        let result = claimed;
        let refundNote;
        if (check.refundAmount > 0) {
            const refund = await refundPayment({
                paymentId: claimed.paymentId,
                amount: check.refundAmount,
                notes: { bookingId: String(claimed._id), reason: 'Cancelled by player' }
            });
            if (refund.ok) {
                result = await Booking.findByIdAndUpdate(
                    claimed._id,
                    { $set: { status: 'Cancelled', color: STATUS_COLORS.Cancelled, refundId: refund.id, refundStatus: refund.status } },
                    { returnDocument: 'after' }
                );
                refundNote = AUTO_REFUND_NOTE;
            } else {
                // Stays "Refund Pending" so the team can finish it by hand
                result = await Booking.findByIdAndUpdate(claimed._id, { $set: { refundStatus: 'failed' } }, { returnDocument: 'after' });
                refundNote = MANUAL_REFUND_NOTE;
            }
        } else {
            refundNote = 'No refund is due for this booking.';
            result = await Booking.findByIdAndUpdate(
                claimed._id,
                { $set: { status: 'Cancelled', color: STATUS_COLORS.Cancelled } },
                { returnDocument: 'after' }
            );
        }

        // Take back the XP and booking count the booking earned
        await addXP(claimed.userId, -BOOKING_XP, 'totalBookings', -1);

        const refundText = check.refundAmount > 0 ? `${formatRupees(check.refundAmount)} will be refunded` : 'No refund is due';
        await createNotification({
            recipient: claimed.userId,
            type: 'BOOKING',
            message: `You cancelled your booking at ${claimed.turfName} on ${claimed.date}. ${refundText}.`,
            link: '/bookings'
        });

        try {
            const venue = await Venue.findOne({ name: claimed.turfName }).select('owner');
            if (venue && venue.owner) {
                const t = parseTimeSlot(claimed.timeSlot);
                await createNotification({
                    recipient: venue.owner,
                    sender: claimed.userId,
                    type: 'BOOKING',
                    message: `${claimed.user || 'A player'} cancelled their ${t ? t.time + ' ' : ''}booking on ${claimed.date}. The slot is free again.`,
                    link: '/partner/bookings'
                });
            }
        } catch (notifyErr) {
            console.error('Partner cancel notification failed:', notifyErr.message);
        }

        try {
            const user = await User.findById(claimed.userId).select('email first_name');
            if (user && user.email) {
                sendSelfCancellationEmail({
                    email: user.email,
                    name: user.first_name || claimed.user || 'there',
                    venueName: claimed.turfName,
                    date: claimed.date,
                    timeSlot: claimed.timeSlot,
                    refundAmount: check.refundAmount,
                    refundNote
                });
            }
        } catch (mailErr) {
            console.error('Self-cancellation email failed:', mailErr.message);
        }

        const message = check.refundAmount > 0
            ? `Your booking has been cancelled. ${formatRupees(check.refundAmount)} will be refunded. ${refundNote}`
            : 'Your booking has been cancelled.';
        res.status(200).json({ success: true, message, data: result });
    } catch (error) {
        console.error('Cancel Booking Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};
