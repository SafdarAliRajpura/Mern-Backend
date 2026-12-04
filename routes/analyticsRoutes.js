const express = require('express');
const router = express.Router();
const { getDashboardMetrics, getPlatformStats } = require('../controllers/analyticsController');
const { getPartnerReport } = require('../controllers/partnerReportController');
const { protect, authorize } = require('../middleware/authMiddleware');

// Partners see their own venues, admins see everything; players get nothing here
router.get('/dashboard', protect, authorize('partner', 'admin'), getDashboardMetrics);
// Partner analytics page: earnings by venue/court, busiest hours, money breakdown
router.get('/partner-report', protect, authorize('partner', 'admin'), getPartnerReport);
router.get('/platform-stats', getPlatformStats);

module.exports = router;
