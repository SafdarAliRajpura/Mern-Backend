const express = require('express');
const router = express.Router();
const { getVenues, getVenue, getVenueImage, createVenue, updateVenueStatus, getSportCategories } = require('../controllers/venueController');
const { protect, authorize, optionalAuth } = require('../middleware/authMiddleware');
const { validateIdParam } = require('../utils/validation');

router.get('/categories', getSportCategories);
router.get('/', optionalAuth, getVenues);
router.post('/', protect, authorize('partner', 'admin'), createVenue);
router.get('/:id', validateIdParam(), getVenue);
router.get('/:id/image', validateIdParam(), getVenueImage);
router.get('/:id/images/:index', validateIdParam(), getVenueImage);
router.patch('/:id', validateIdParam(), protect, authorize('partner', 'admin'), updateVenueStatus);

module.exports = router;
