const express = require('express');
const router = express.Router();
const { registerUser, loginUser, getMe, onboardPartner, updateProfile, changePassword, updatePushToken, forgotPassword, resetPassword } = require('../controllers/authController');
const { protect } = require('../middleware/authMiddleware');
const { loginLimiterPerAccount, loginLimiterPerIp, registerLimiter, forgotLimiterPerIp, forgotLimiterPerEmail, resetLimiter } = require('../middleware/rateLimit');

router.post('/register', registerLimiter, registerUser);
router.post('/login', loginLimiterPerIp, loginLimiterPerAccount, loginUser);
router.post('/forgot-password', forgotLimiterPerIp, forgotLimiterPerEmail, forgotPassword);
router.post('/reset-password', resetLimiter, resetPassword);
router.get('/me', protect, getMe);
router.put('/onboard', protect, onboardPartner);
router.put('/profile', protect, updateProfile);
router.put('/change-password', protect, changePassword);
router.put('/push-token', protect, updatePushToken);

module.exports = router;
