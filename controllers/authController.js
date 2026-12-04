const User = require('../models/User');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { sendWelcomeEmail, sendPasswordChangeAlert, sendPasswordResetEmail } = require('../utils/sendEmail');
const { notifyAdmins } = require('./notificationController');
const Booking = require('../models/Booking');
const Discussion = require('../models/Discussion');
const TournamentRegistration = require('../models/TournamentRegistration');
const { tierFor } = require('../utils/tiers');

// Generate JWT token
const generateToken = (id) => {
    return jwt.sign({ id }, process.env.JWT_SECRET, {
        expiresIn: '30d',
    });
};

// @desc    Register new user
// @route   POST /api/auth/register
// @access  Public
const registerUser = async (req, res) => {
    const { name, email, phone, password, user_profile } = req.body;

    // Self-registration may only create athletes or partner applications.
    // Admin accounts are never created through this public endpoint.
    const role = req.body.role === 'partner' ? 'partner' : 'user';

    // React Native expects first_name, last_name, mobileNumber, password, user_profile
    // We parse 'name' to first_name and last_name
    let first_name = name;
    let last_name = 'User';
    if(name && name.includes(' ')) {
        const parts = name.split(' ');
        first_name = parts[0];
        last_name = parts.slice(1).join(' ');
    }

    try {
        if (!first_name || !email || !phone) {
            return res.status(400).json({ success: false, message: 'Please add all required profile fields' });
        }
        
        // Use password requirement for non-partners or if provided
        if (role !== 'partner' && !password) {
            return res.status(400).json({ success: false, message: 'Password is required' });
        }

        // Check if user exists
        const userExists = await User.findOne({ email });
        if (userExists) {
            return res.status(400).json({ success: false, message: 'User already exists' });
        }

        // Hash password (only if provided - standard for users, omitted for partners now)
        let hashedPassword = null;
        if (password) {
            const salt = await bcrypt.genSalt(10);
            hashedPassword = await bcrypt.hash(password, salt);
        }

        // Create user
        const user = await User.create({
            first_name,
            last_name,
            email,
            mobileNumber: phone,
            password: hashedPassword || null, // Password is optional for pending partners
            user_profile: user_profile || null,
            role,
            isApproved: role !== 'partner' // Partners must be approved
        });

        if (user) {
            // Send Welcome Email (only for regular users)
            if (user.role === 'user') {
                sendWelcomeEmail({
                    email: user.email,
                    name: user.first_name || 'Champion'
                });

                // Notify Admins about new Player
                notifyAdmins({
                    type: 'SYSTEM',
                    message: `New Athlete Joined: ${user.first_name} ${user.last_name} (${user.email})`,
                    link: '/admin/users'
                });
            } else if (user.role === 'partner') {
                // Notify Admins about new Partner Registration
                notifyAdmins({
                    type: 'SYSTEM',
                    message: `New Partner Application: ${user.first_name} ${user.last_name} is awaiting review.`,
                    link: '/admin/partners'
                });
            }

            res.status(201).json({
                success: true,
                message: 'Data Inserted Successfully',
                data: {
                    _id: user.id,
                    first_name: user.first_name,
                    last_name: user.last_name,
                    email: user.email,
                    mobileNumber: user.mobileNumber,
                    user_profile: user.user_profile,
                    role: user.role,
                    xp: user.xp,
                    skillLevel: user.skillLevel,
                    stats: user.stats,
                    badges: user.badges,
                    isOnboarded: user.isOnboarded,
                    token: generateToken(user._id),
                }
            });
        } else {
            res.status(400).json({ success: false, message: 'Invalid user data' });
        }
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: error.message || 'Server Error' });
    }
};

// @desc    Authenticate a user
// @route   POST /api/auth/login
// @access  Public
const loginUser = async (req, res) => {
    const { email, password } = req.body;

    try {
        // Check for user email
        const user = await User.findOne({ email }).select('+password');

        if (!user) {
            return res.status(401).json({ success: false, message: 'Invalid credentials' });
        }

        // Check if Approved (for Partners)
        if (user.role === 'partner' && !user.isApproved) {
            return res.status(403).json({ success: false, message: 'Your application is currently PENDING review by the Super Admin.' });
        }

        // Check if user has a password set (Pending partners might not)
        if (!user.password) {
            return res.status(401).json({ 
                success: false, 
                message: 'Account not fully configured. Please set a password or contact support.' 
            });
        }

        // Check password match
        const isMatch = await bcrypt.compare(password, user.password);

        if (isMatch) {
            res.status(200).json({
                success: true,
                message: 'Login Successful',
                data: {
                    _id: user.id,
                    first_name: user.first_name,
                    last_name: user.last_name,
                    email: user.email,
                    mobileNumber: user.mobileNumber,
                    user_profile: user.user_profile,
                    role: user.role,
                    xp: user.xp,
                    skillLevel: user.skillLevel,
                    stats: user.stats,
                    badges: user.badges,
                    isOnboarded: user.isOnboarded,
                    token: generateToken(user._id),
                }
            });
        } else {
            res.status(401).json({ success: false, message: 'Invalid credentials' });
        }
    } catch(error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// Profile data the client renders: the stored user plus live stats, global rank and the tier for their XP.
// Used by GET /me and PUT /profile so both always agree.
const playerProfile = async (userDoc) => {
    const id = userDoc._id;
    const [totalBookings, discussionsCreated, tournamentEntries] = await Promise.all([
        Booking.countDocuments({ userId: id, status: { $ne: 'Cancelled' } }),
        Discussion.countDocuments({ author: id }),
        TournamentRegistration.countDocuments({ userId: id })
    ]);
    // Persisted XP is the truth: it includes check-ins, likes received and other rewards
    const xp = userDoc.xp || 0;
    const rank = await User.countDocuments({ role: 'user', xp: { $gt: xp } }) + 1;
    const base = userDoc.toJSON ? userDoc.toJSON() : { ...userDoc };
    return {
        ...base,
        rank,
        xp,
        skillLevel: tierFor(xp),
        stats: { ...(base.stats || {}), totalBookings, discussionsCreated, tournamentEntries }
    };
};

// @desc    Get current user profile with dynamic rank
// @route   GET /api/auth/me
// @access  Private
const getMe = async (req, res) => {
    try {
        res.status(200).json({ success: true, data: await playerProfile(req.user) });
    } catch (error) {
        console.error('GetMe Rank Calculation Error:', error);
        res.status(200).json({
            success: true,
            data: req.user
        });
    }
};

// @desc    Onboard Partner (Update details and change state)
// @route   PUT /api/auth/onboard
// @access  Private
const onboardPartner = async (req, res) => {
    try {
        const { 
            businessName, supportEmail, supportPhone, 
            gstNumber, brandLogo, 
            accountHolderName, accountNumber, ifscCode, upiId 
        } = req.body;
        
        const user = await User.findById(req.user.id);
        
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }
        
        user.businessName = businessName;
        user.supportEmail = supportEmail;
        user.supportPhone = supportPhone;
        user.gstNumber = gstNumber;
        user.brandLogo = brandLogo;
        user.accountHolderName = accountHolderName;
        user.accountNumber = accountNumber;
        user.ifscCode = ifscCode;
        user.upiId = upiId;
        user.isOnboarded = true;
        
        await user.save();
        
        // Notify Admins about partner activation
        notifyAdmins({
            type: 'SYSTEM',
            message: `Brand Activated: ${user.businessName} has completed onboarding protocols.`,
            link: '/admin/partners'
        });
        
        res.status(200).json({
            success: true,
            message: 'Onboarding completed',
            data: {
                _id: user.id,
                first_name: user.first_name,
                isOnboarded: user.isOnboarded,
                role: user.role,
                token: generateToken(user._id)
            }
        });
    } catch(error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @desc    Update partner profile
// @route   PUT /api/auth/profile
// @access  Private
const updateProfile = async (req, res) => {
    try {
        const { 
            businessName, first_name, last_name, email, 
            mobileNumber, websiteLink, user_profile,
            bio, primaryRole, favoriteSports, socialLinks
        } = req.body;
        
        const user = await User.findById(req.user.id);
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }
        
        // Update fields if provided
        if (businessName !== undefined) user.businessName = businessName;
        if (first_name !== undefined) user.first_name = first_name;
        if (last_name !== undefined) user.last_name = last_name;
        if (email !== undefined) user.email = email;
        if (mobileNumber !== undefined) user.mobileNumber = mobileNumber;
        if (websiteLink !== undefined) user.websiteLink = websiteLink;
        if (user_profile !== undefined) user.user_profile = user_profile;
        if (bio !== undefined) user.bio = bio;
        if (primaryRole !== undefined) user.primaryRole = primaryRole;
        if (favoriteSports !== undefined) user.favoriteSports = favoriteSports;
        if (socialLinks !== undefined) user.socialLinks = socialLinks;
        
        await user.save();
        
        // Same shape as GET /me, with real XP and tier, plus a fresh token
        const data = await playerProfile(user);
        res.status(200).json({
            success: true,
            message: 'Profile updated successfully',
            data: { ...data, token: generateToken(user._id) }
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @desc    Change password
// @route   PUT /api/auth/change-password
// @access  Private
const changePassword = async (req, res) => {
    try {
        const { currentPassword, oldPassword, newPassword } = req.body;
        const passwordToVerify = currentPassword || oldPassword;
        
        const user = await User.findById(req.user.id).select('+password');
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }
        
        // If user already has a password, verify current password
        if (user.password) {
            if (!passwordToVerify) {
                return res.status(400).json({ success: false, message: 'Current password is required' });
            }
            const isMatch = await bcrypt.compare(passwordToVerify, user.password);
            if (!isMatch) {
                return res.status(400).json({ success: false, message: 'Incorrect current password' });
            }
        }
        
        // Hash new password
        const salt = await bcrypt.genSalt(10);
        user.password = await bcrypt.hash(newPassword, salt);
        
        await user.save();
        
        // Send alert email asynchronously
        try {
            sendPasswordChangeAlert({
                email: user.email,
                name: user.first_name || 'User'
            });
        } catch (emailErr) {
            console.error('Error sending password change alert:', emailErr);
        }
        
        res.status(200).json({
            success: true,
            message: 'Password changed successfully'
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// Reset links expire after this many minutes and work once
const RESET_TOKEN_MINUTES = 30;
const MIN_PASSWORD_LENGTH = 6;
const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
// Links always point at our own site (never at a host taken from the request)
const frontendUrl = () => (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');
const { escapeRegex } = require('../utils/validation');

// @desc    Email a one-time password reset link
// @route   POST /api/auth/forgot-password
// @access  Public
// Always answers the same way, so it can't be used to find out who has an account.
const forgotPassword = async (req, res) => {
    const generic = { success: true, message: "If an account exists for that email, we've sent a link to reset the password." };
    try {
        const email = String(req.body?.email || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
        }

        const user = await User.findOne({ email: new RegExp(`^${escapeRegex(email)}$`, 'i') });
        // Banned accounts and partner applications that are still under review can't reset
        if (user && !user.isBanned && !(user.role === 'partner' && !user.isApproved)) {
            const token = crypto.randomBytes(32).toString('hex');
            await User.updateOne(
                { _id: user._id },
                { $set: { resetPasswordTokenHash: hashToken(token), resetPasswordExpires: new Date(Date.now() + RESET_TOKEN_MINUTES * 60 * 1000) } }
            );
            sendPasswordResetEmail({
                email: user.email,
                name: user.first_name || 'there',
                link: `${frontendUrl()}/reset-password/${token}`,
                minutes: RESET_TOKEN_MINUTES
            });
        }
        res.status(200).json(generic);
    } catch (error) {
        console.error('Forgot password error:', error);
        res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
    }
};

// @desc    Set a new password using the emailed token
// @route   POST /api/auth/reset-password
// @access  Public
const resetPassword = async (req, res) => {
    try {
        const { token, password } = req.body || {};
        if (!token || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
            return res.status(400).json({ success: false, code: 'INVALID_TOKEN', message: 'This reset link is not valid. Please request a new one.' });
        }
        if (!password || String(password).length < MIN_PASSWORD_LENGTH) {
            return res.status(400).json({ success: false, message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
        }

        const salt = await bcrypt.genSalt(10);
        const hashed = await bcrypt.hash(String(password), salt);
        // Consume the token atomically, so a link can only ever be used once
        const user = await User.findOneAndUpdate(
            { resetPasswordTokenHash: hashToken(token), resetPasswordExpires: { $gt: new Date() } },
            {
                $set: { password: hashed, passwordChangedAt: new Date() },
                $unset: { resetPasswordTokenHash: '', resetPasswordExpires: '' }
            },
            { returnDocument: 'after' }
        );
        if (!user) {
            return res.status(400).json({ success: false, code: 'INVALID_TOKEN', message: 'This reset link has expired or was already used. Please request a new one.' });
        }

        try {
            sendPasswordChangeAlert({ email: user.email, name: user.first_name || 'there' });
        } catch (mailErr) {
            console.error('Password change alert failed:', mailErr.message);
        }
        res.status(200).json({ success: true, message: 'Your password has been updated. You can log in now.' });
    } catch (error) {
        console.error('Reset password error:', error);
        res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
    }
};

// @desc    Update push token
// @route   PUT /api/auth/push-token
// @access  Private
const updatePushToken = async (req, res) => {
    try {
        const { pushToken } = req.body;
        await User.findByIdAndUpdate(req.user.id, { pushToken });
        res.status(200).json({ success: true, message: 'Push token updated' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

module.exports = {
    registerUser,
    loginUser,
    getMe,
    onboardPartner,
    updateProfile,
    changePassword,
    updatePushToken,
    forgotPassword,
    resetPassword
};
