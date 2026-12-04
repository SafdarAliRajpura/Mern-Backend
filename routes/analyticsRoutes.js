const express = require('express');
const router = express.Router();
const { getDashboardMetrics, getPlatformStats } = require('../controllers/analyticsController');
const { protect, authorize } = require('../middleware/authMiddleware');

// Partners see their own venues, admins see everything; players get nothing here
router.get('/dashboard', protect, authorize('partner', 'admin'), getDashboardMetrics);
router.get('/platform-stats', getPlatformStats);

module.exports = router;
