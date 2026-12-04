const jwt = require('jsonwebtoken');
const User = require('../models/User');

// A password reset signs out every session that was issued before it
const issuedBeforePasswordChange = (decoded, user) =>
  !!(user && user.passwordChangedAt && decoded.iat &&
    decoded.iat < Math.floor(new Date(user.passwordChangedAt).getTime() / 1000));

const protect = async (req, res, next) => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    try {
      // Get token from header
      token = req.headers.authorization.split(' ')[1];

      // Verify token
      const decoded = jwt.verify(token, process.env.JWT_SECRET);

      // Get user from the token, excluding password
      req.user = await User.findById(decoded.id).select('-password');

      if (!req.user) {
        return res.status(401).json({ success: false, message: 'Not authorized, user not found' });
      }

      if (issuedBeforePasswordChange(decoded, req.user)) {
        return res.status(401).json({ success: false, message: 'Your password was changed. Please log in again.' });
      }

      next();
    } catch (error) {
      if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
        console.error(`JWT Auth Failure [${error.name}]:`, error.message);
        return res.status(401).json({ success: false, message: 'Session expired or invalid. Please login again.' });
      } else {
        console.error(`[AUTH SCOUTER] Critical Database Failure:`, error);
        return res.status(503).json({ 
          success: false, 
          message: 'Tactical Service Unavailable: The arena database is currently unresponsive. Re-attempting signal lock.',
          error: process.env.NODE_ENV === 'development' ? error.message : undefined
        });
      }
    }
  }

  if (!token) {
    return res.status(401).json({ success: false, message: 'Not authorized, no token' });
  }
};

// Grant access to specific roles
const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.some(role => role.toLowerCase() === req.user.role.toLowerCase())) {
      return res.status(403).json({
        success: false,
        message: `User role ${req.user.role} is not authorized to access this route`,
      });
    }
    next();
  };
};

// Attach req.user when a valid token is present, but never block the request.
// Used by public endpoints that return extra data to admins/owners.
const optionalAuth = async (req, res, next) => {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    try {
      const decoded = jwt.verify(header.split(' ')[1], process.env.JWT_SECRET);
      req.user = await User.findById(decoded.id).select('-password');
      if (issuedBeforePasswordChange(decoded, req.user)) req.user = undefined;
    } catch (err) {
      req.user = undefined;
    }
  }
  next();
};

module.exports = { protect, authorize, optionalAuth };
