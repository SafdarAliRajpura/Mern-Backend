const express = require('express');
const router = express.Router();
const { createBooking, getAllBookings, updateBookingStatus, getPublicBookings, verifyCheckIn, getCancelQuote, cancelMyBooking } = require('../controllers/bookingController');
const { protect, authorize, optionalAuth } = require('../middleware/authMiddleware');
const { validateIdParam } = require('../utils/validation');
const { getSchedule, getArrivals, createWalkIn, createBlocks, deleteBlock } = require('../controllers/scheduleController');

router.route('/public')
    .get(optionalAuth, getPublicBookings);

// Athletes book through /api/payments/order; this endpoint records offline/walk-in bookings
router.route('/')
    .post(protect, authorize('partner', 'admin'), createBooking)
    .get(protect, authorize('user', 'partner', 'admin'), getAllBookings); 

// Partner day schedule: court x time grid, walk-ins and blocked slots
router.get('/schedule', protect, authorize('partner', 'admin'), getSchedule);
// Gate scanner: today's bookings across the partner's venues
router.get('/arrivals', protect, authorize('partner', 'admin'), getArrivals);
router.post('/walk-in', protect, authorize('partner', 'admin'), createWalkIn);
router.post('/blocks', protect, authorize('partner', 'admin'), createBlocks);
router.delete('/blocks/:id', validateIdParam(), protect, authorize('partner', 'admin'), deleteBlock);

// Players cancel their own bookings (refund rules in utils/bookingRules)
router.route('/:id/cancel-quote')
    .get(validateIdParam(), protect, getCancelQuote);
router.route('/:id/cancel')
    .patch(validateIdParam(), protect, cancelMyBooking);

router.route('/:id/check-in')
    .patch(protect, authorize('partner', 'admin'), verifyCheckIn);

router.route('/:id')
    .patch(validateIdParam(), protect, authorize('partner', 'admin'), updateBookingStatus);

module.exports = router;
