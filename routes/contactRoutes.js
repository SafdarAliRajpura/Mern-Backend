const express = require('express');
const router = express.Router();
const { 
  submitContact, 
  getContacts, 
  markAsRead, 
  deleteContact,
  replyToContact
} = require('../controllers/contactController');
const { protect, authorize } = require('../middleware/authMiddleware');
const { validateIdParam } = require('../utils/validation');
const { createRateLimiter } = require('../middleware/rateLimit');

// Throttle the public form so it cannot be used to spam the inbox / mailer
const contactLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10, keyFn: (req) => req.ip, message: 'Too many messages sent. Please try again later.' });

// Submit new contact form (Public frontend)
router.post('/', contactLimiter, submitContact);

// Admin endpoints (inquiries contain personal data)
router.use(protect, authorize('admin'));
router.get('/', getContacts);
router.put('/:id/read', validateIdParam(), markAsRead);
router.post('/:id/reply', validateIdParam(), replyToContact);
router.delete('/:id', validateIdParam(), deleteContact);

module.exports = router;
