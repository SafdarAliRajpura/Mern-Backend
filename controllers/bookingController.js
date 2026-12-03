const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const { sendBookingConfirmation, sendBookingCancellation } = require('../utils/sendEmail');
const { createNotification } = require('./notificationController');
const { addXP } = require('./leaderboardController');
const Venue = require('../models/Venue');
const { activeHoldFilter, slotConflictQuery, parseTimeSlot } = require('../utils/bookingRules');

const BOOKING_STATUSES = ['Pending', 'Confirmed', 'Completed', 'Cancelled', 'Rejected', 'Expired', 'Refund Pending', 'Refunded'];
// Partners manage their own venue's bookings but can never mark an unpaid online booking as paid
const PARTNER_STATUSES = ['Confirmed', 'Completed', 'Cancelled', 'Rejected'];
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

        const bookings = await Booking.find(query).sort({ createdAt: -1 });
        res.status(200).json({ success: true, data: bookings });
    } catch (error) {
        console.error("Get All Bookings Error:", error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   PATCH /api/bookings/:id
// @desc    Update booking status (Confirm/Approve/Reject)
// @access  Public
exports.updateBookingStatus = async (req, res) => {
    try {
        const { status } = req.body;
        if (!BOOKING_STATUSES.includes(status)) {
            return res.status(400).json({ success: false, message: `Status must be one of ${BOOKING_STATUSES.join(', ')}` });
        }

        const existing = await Booking.findById(req.params.id);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Booking not found' });
        }

        if (req.user.role === 'partner') {
            const owned = await Venue.exists({ name: existing.turfName, owner: req.user.id });
            if (!owned) {
                return res.status(403).json({ success: false, message: 'You can only manage bookings for your own venues' });
            }
            if (!PARTNER_STATUSES.includes(status)) {
                return res.status(400).json({ success: false, message: `Partners can set: ${PARTNER_STATUSES.join(', ')}` });
            }
            // An online booking is only "Confirmed" once Razorpay has verified the payment
            if (status === 'Confirmed' && existing.orderId && !existing.paymentId) {
                return res.status(400).json({ success: false, message: 'This booking has not been paid yet and cannot be confirmed.' });
            }
        }

        existing.status = status;
        existing.color = STATUS_COLORS[status] || existing.color;
        await existing.save();
        const booking = await existing.populate('userId', 'email first_name');

        if (booking && status === 'Cancelled' && booking.userId?.email) {
            try {
                sendBookingCancellation({
                    email: booking.userId.email,
                    name: booking.userId.first_name || booking.user || 'Champion',
                    venueName: booking.turfName,
                    date: booking.date,
                    timeSlot: booking.timeSlot
                });
            } catch (mailErr) {
                console.error("Cancellation email failed:", mailErr);
            }
        }

        // Notify user of status change
        if (booking.userId && booking.userId._id) {
            await createNotification({
                recipient: booking.userId._id,
                type: 'BOOKING',
                message: `Your booking for ${booking.turfName} is now ${status}`,
                link: '/bookings'
            });
        }

        res.status(200).json({ success: true, data: booking });
    } catch (error) {
        console.error("Update Status Error:", error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   PATCH /api/bookings/:id/check-in
// @desc    Verify QR code and check-in user
// @access  Partner/Admin
exports.verifyCheckIn = async (req, res) => {
    try {
        let bookingId = req.params.id;

        // Support for 15-digit manual ID check-in
        if (bookingId.length === 15) {
            console.log("Attempting 15-digit lookup for:", bookingId);
            const allBookings = await Booking.find({ status: { $in: ['Confirmed', 'Pending'] } });
            const matchingBooking = allBookings.find(b => b._id.toString().toUpperCase().endsWith(bookingId.toUpperCase()));
            
            if (!matchingBooking) {
                console.log("No match found for 15-digit ID");
                return res.status(404).json({ success: false, message: 'Invalid 15-digit Pass ID. Reference not found.' });
            }
            bookingId = matchingBooking._id;
            console.log("Match found! Resolved to:", bookingId);
        } else if (!mongoose.Types.ObjectId.isValid(bookingId)) {
            return res.status(400).json({ 
                success: false, 
                message: 'Invalid Matrix Format. Pass ID must be 15 or 24 characters.' 
            });
        }

        const booking = await Booking.findById(bookingId).populate('userId', 'first_name last_name');
        
        if (!booking) {
            return res.status(404).json({ success: false, message: 'Invalid Match ID. Reference not found in tactical ledger.' });
        }

        // Security: Ensure the partner owns the venue being checked into
        if (req.user.role === 'partner') {
            const venue = await Venue.findOne({ name: booking.turfName, owner: req.user.id });
            if (!venue) {
                return res.status(403).json({ success: false, message: 'Unauthorized. You do not have clearance for this Arena.' });
            }
        }

        if (booking.isCheckedIn) {
            return res.status(400).json({ 
                success: false, 
                message: `Already Cleared! Athlete was checked in at ${new Date(booking.checkInTime).toLocaleTimeString()}.` 
            });
        }

        if (booking.status !== 'Confirmed') {
            return res.status(400).json({ 
                success: false, 
                message: `Clearance Denied. Match status is currently: ${booking.status.toUpperCase()}.` 
            });
        }

        // Mark as Checked-In
        booking.isCheckedIn = true;
        booking.checkInTime = new Date();
        booking.status = 'Completed'; // Auto-complete on check-in
        booking.color = 'bg-blue-500';
        await booking.save();

        // Reward for Attendance
        if (booking.userId) {
            await addXP(booking.userId._id, 25, 'totalBookings'); // Reward for actually showing up
        }

        // Notify user of successful entry
        if (booking.userId) {
            await createNotification({
                recipient: booking.userId._id,
                type: 'SYSTEM',
                message: `Arena Entry Confirmed: Welcome to ${booking.turfName}! Your match has officially started.`,
                link: '/bookings'
            });
        }

        res.status(200).json({ 
            success: true, 
            message: 'Clearance Confirmed. Athlete is cleared for kick-off!',
            data: booking 
        });
    } catch (error) {
        console.error("Check-in Error:", error);
        res.status(500).json({ success: false, message: 'Tactical Error: Failed to process entry clearance.' });
    }
};
