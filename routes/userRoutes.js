const express = require('express');
const router = express.Router();
const { getUsers, getUserAvatar, toggleUserBan, approvePartner, rejectPartner } = require('../controllers/userController');
const { validateIdParam } = require('../utils/validation');
const { protect, authorize } = require('../middleware/authMiddleware');

router.get('/', protect, authorize('admin'), getUsers);
router.get('/:id/avatar', validateIdParam(), getUserAvatar);
router.get('/:id/brand-logo', validateIdParam(), getUserAvatar);
router.put('/:id/ban', validateIdParam(), protect, authorize('admin'), toggleUserBan);

// Partner Approval Routes
router.put('/:id/approve-partner', validateIdParam(), protect, authorize('admin'), approvePartner);
router.delete('/:id/reject-partner', validateIdParam(), protect, authorize('admin'), rejectPartner);

module.exports = router;
