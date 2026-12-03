const User = require('../models/User');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { sendWelcomeEmail, sendPasswordChangeAlert } = require('../utils/sendEmail');
const { notifyAdmins } = require('./notificationController');
const Booking = require('../models/Booking');
const Discussion = require('../models/Discussion');
const TournamentRegistration = require('../models/TournamentRegistration');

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

// @desc    Get current user profile with dynamic rank
// @route   GET /api/auth/me
// @access  Private
const getMe = async (req, res) => {
    try {
        // Calculate dynamic stats for dashboard accuracy
        const [totalBookings, discussionsCreated, tournamentEntries] = await Promise.all([
            Booking.countDocuments({ userId: req.user.id, status: { $ne: 'Cancelled' } }),
            Discussion.countDocuments({ author: req.user.id }),
            TournamentRegistration.countDocuments({ userId: req.user.id })
        ]);

        // Trust the PERSISTED XP in the database (it includes check-ins and special rewards)
        const realXp = req.user.xp || 0;
        
        // Ensure skill level is synced with current real XP
        let calculatedLevel = 'Rookie';
        if (realXp >= 5000) calculatedLevel = 'Legend';
        else if (realXp >= 2500) calculatedLevel = 'Elite';
        else if (realXp >= 1000) calculatedLevel = 'Pro';
        else if (realXp >= 500) calculatedLevel = 'Semi-Pro';
        else if (realXp >= 100) calculatedLevel = 'Amateur';

        // Calculate global rank based on REAL XP
        const rank = await User.countDocuments({ 
            role: 'user', 
            xp: { $gt: realXp } 
        }) + 1;

        // Spread the user doc and append the verified rank and dynamic stats
        const userData = {
            ...req.user._doc,
            rank,
            xp: realXp,
            skillLevel: calculatedLevel,
            stats: {
                ...req.user.stats,
                totalBookings,
                discussionsCreated,
                tournamentEntries
            }
        };

        res.status(200).json({
            success: true,
            data: userData
        });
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
        
        // Pre-calculate dynamic values
        const b = await Booking.countDocuments({ userId: user.id, status: { $ne: 'Cancelled' } });
        const d = await Discussion.countDocuments({ author: user.id });
        const t = await TournamentRegistration.countDocuments({ userId: user.id });
        const calculatedXp = (b * 100) + (d * 50) + (t * 200);
        
        let calculatedLevel = 'Rookie';
        if (calculatedXp >= 5000) calculatedLevel = 'Legend';
        else if (calculatedXp >= 2500) calculatedLevel = 'Elite';
        else if (calculatedXp >= 1000) calculatedLevel = 'Pro';
        else if (calculatedXp >= 500) calculatedLevel = 'Semi-Pro';
        else if (calculatedXp >= 100) calculatedLevel = 'Amateur';

        res.status(200).json({
            success: true,
            message: 'Profile updated successfully',
            data: {
                _id: user.id,
                first_name: user.first_name,
                last_name: user.last_name,
                email: user.email,
                mobileNumber: user.mobileNumber,
                user_profile: user.user_profile,
                businessName: user.businessName,
                websiteLink: user.websiteLink,
                role: user.role,
                bio: user.bio,
                primaryRole: user.primaryRole,
                favoriteSports: user.favoriteSports,
                socialLinks: user.socialLinks,
                badges: user.badges,
                isOnboarded: user.isOnboarded,
                token: generateToken(user._id),
                stats: {
                    totalBookings: b,
                    discussionsCreated: d,
                    tournamentEntries: t
                },
                xp: calculatedXp,
                skillLevel: calculatedLevel
            }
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
    updatePushToken
};
