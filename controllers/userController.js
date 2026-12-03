const User = require('../models/User');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { exposeImage, sendStoredImage } = require('../utils/media');
const { 
  sendBanEmail, 
  sendUnbanEmail, 
  sendPartnerApprovalEmail, 
  sendPartnerRejectionEmail 
} = require('../utils/sendEmail');

// @desc    Get all users
// @route   GET /api/users
// @access  Private/Admin
const getUsers = async (req, res) => {
  try {
    const users = await User.find({}).select('-password -pushToken').sort({ createdAt: -1 }).lean();
    res.status(200).json({
      success: true,
      count: users.length,
      // Avatars are served by URL instead of inlining base64 for every user
      data: users.map(u => ({
        ...u,
        user_profile: exposeImage(req, u.user_profile, `users/${u._id}/avatar`, u.updatedAt),
        brandLogo: exposeImage(req, u.brandLogo, `users/${u._id}/brand-logo`, u.updatedAt)
      }))
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Server Error',
      error: error.message
    });
  }
};

// @desc    Toggle user ban status
// @route   PUT /api/users/:id/ban
// @access  Private/Admin
const toggleUserBan = async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    
    if (user.role === 'admin') {
      return res.status(400).json({ success: false, message: 'Cannot ban an admin' });
    }

    user.isBanned = !user.isBanned;
    await user.save();

    const emailOptions = {
      email: user.email,
      name: user.first_name || 'Champion'
    };

    if (user.isBanned) {
      sendBanEmail(emailOptions);
    } else {
      sendUnbanEmail(emailOptions);
    }

    res.status(200).json({
      success: true,
      message: `User successfully ${user.isBanned ? 'banned' : 'unbanned'}`,
      data: user
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server Error', error: error.message });
  }
};

// @desc    Approve a pending partner
// @route   PUT /api/users/:id/approve-partner
// @access  Private/Admin
const approvePartner = async (req, res) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user || user.role !== 'partner') {
            return res.status(404).json({ success: false, message: 'Partner application not found' });
        }

        if (user.isApproved) {
            return res.status(400).json({ success: false, message: 'Partner already approved' });
        }

        // Generate a cryptographically random temporary password.
        // (Previously derived from turf name + owner name + phone digits, which was guessable.)
        // Keep a readable turf prefix, but all security comes from the 12 random characters.
        const turfPart = (user.first_name.split('|')[0] || '').trim().replace(/[^a-z0-9]/gi, '').substring(0, 3).toUpperCase() || 'TFX';
        const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
        const randomPart = Array.from({ length: 12 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
        const generatedPassword = `${turfPart}-${randomPart}`;

        // Hash and Save
        const salt = await bcrypt.genSalt(10);
        user.password = await bcrypt.hash(generatedPassword, salt);
        user.isApproved = true;
        await user.save();

        // Send Premium Approval Email
        sendPartnerApprovalEmail({
            email: user.email,
            name: (user.first_name.split('|')[1] || '').trim() || 'Partner',
            turfName: (user.first_name.split('|')[0] || '').trim() || 'Stadium',
            password: generatedPassword
        });

        res.status(200).json({
            success: true,
            message: 'Partner approved and credentials dispatched.',
            data: user
        });
    } catch (error) {
        console.error("Partner Approval Error:", error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @desc    Reject a pending partner
// @route   DELETE /api/users/:id/reject-partner
// @access  Private/Admin
const rejectPartner = async (req, res) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user || user.role !== 'partner') {
            return res.status(404).json({ success: false, message: 'Partner application not found' });
        }

        // Send Premium Rejection Email
        sendPartnerRejectionEmail({
            email: user.email,
            name: (user.first_name.split('|')[1] || '').trim() || 'Partner',
            turfName: (user.first_name.split('|')[0] || '').trim() || 'Stadium'
        });

        // Delete the entry
        await User.findByIdAndDelete(req.params.id);

        res.status(200).json({
            success: true,
            message: 'Partner application rejected and entry deleted.'
        });
    } catch (error) {
        console.error("Partner Rejection Error:", error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @desc    Add XP and potentially level up a user
// @access  Internal Helper
const addUserXP = async (userId, amount, eventType = '') => {
    try {
        const user = await User.findById(userId);
        if (!user) return null;

        user.xp = (user.xp || 0) + amount;

        // Stat mapping based on event
        if (eventType === 'booking') user.stats.totalBookings += 1;
        if (eventType === 'post') user.stats.discussionsCreated += 1;
        if (eventType === 'comment') user.stats.commentsPosted += 1;

        // Level Logic
        // 0 - 100: Rookie
        // 101 - 500: Amateur
        // 501 - 1500: Semi-Pro
        // 1501 - 3000: Pro
        // 3001 - 6000: Elite
        // 6001+: Legend
        const xp = user.xp;
        let newLevel = 'Rookie';
        if (xp > 6000) newLevel = 'Legend';
        else if (xp > 3000) newLevel = 'Elite';
        else if (xp > 1500) newLevel = 'Pro';
        else if (xp > 500) newLevel = 'Semi-Pro';
        else if (xp > 100) newLevel = 'Amateur';

        user.skillLevel = newLevel;
        await user.save();
        return user;
    } catch (error) {
        console.error('Gamification Error:', error);
        return null;
    }
};

// @desc    Serve a user's avatar image (public, like any profile picture)
// @route   GET /api/users/:id/avatar
// @access  Public
const getUserAvatar = async (req, res) => {
  try {
    const field = req.path.endsWith('/brand-logo') ? 'brandLogo' : 'user_profile';
    const user = await User.findById(req.params.id).select(field).lean();
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });
    return sendStoredImage(req, res, user[field]);
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server Error' });
  }
};

module.exports = {
  getUsers,
  getUserAvatar,
  toggleUserBan,
  approvePartner,
  rejectPartner,
  addUserXP
};
