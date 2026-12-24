const mongoose = require('mongoose');
const dotenv = require('dotenv');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const User = require('../models/User');

dotenv.config({ path: require('path').join(__dirname, '..', '.env') });

// Usage:
//   ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-long-unique-password' node scripts/seed_admin.js
// If ADMIN_PASSWORD is omitted a strong random password is generated and printed once.
// An existing account is promoted to admin but its password is only changed when ADMIN_PASSWORD is given.

const createAdmin = async () => {
    try {
        await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/football_turf');

        const email = process.env.ADMIN_EMAIL || 'admin@gmail.com';
        const providedPassword = process.env.ADMIN_PASSWORD;

        if (providedPassword && providedPassword.length < 12) {
            console.error('ADMIN_PASSWORD must be at least 12 characters.');
            process.exit(1);
        }

        const userExists = await User.findOne({ email });
        if (userExists) {
            userExists.role = 'admin';
            if (providedPassword) {
                userExists.password = await bcrypt.hash(providedPassword, 10);
            }
            await userExists.save();
            console.log(`${email} is now an ADMIN${providedPassword ? ' (password updated)' : ''}.`);
            process.exit();
        }

        const password = providedPassword || crypto.randomBytes(18).toString('base64url');
        await User.create({
            first_name: 'Super',
            last_name: 'Admin',
            email,
            mobileNumber: 9999999999,
            password: await bcrypt.hash(password, 10),
            role: 'admin',
            isBanned: false
        });

        console.log('--- SUPER ADMIN CREATED ---');
        console.log(`Email: ${email}`);
        if (!providedPassword) {
            console.log(`Password (shown once, store it safely): ${password}`);
        }
        process.exit();
    } catch (err) {
        console.error(err);
        process.exit(1);
    }
};

createAdmin();
