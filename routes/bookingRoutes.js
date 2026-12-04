const express = require('express');
const router = express.Router();
const { createBooking, getAllBookings, updateBookingStatus, getPublicBookings, verifyCheckIn, getCancelQuote, cancelMyBooking } = require('../controllers/bookingController');
const { protect, authorize, optionalAuth } = require('../middleware/authMiddleware');
const { validateIdParam } = require('../utils/validation');

router.route('/public')
    .get(optionalAuth, getPublicBookings);

// Athletes book through /api/payments/order; this endpoint records offline/walk-in bookings
router.route('/')
    .post(protect, authorize('partner', 'admin'), createBooking)
    .get(protect, authorize('user', 'partner', 'admin'), getAllBookings); 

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
