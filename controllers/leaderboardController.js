const mongoose = require('mongoose');
const User = require('../models/User');
const { tierExpression } = require('../utils/tiers');

const STAT_KEYS = ['totalBookings', 'discussionsCreated', 'commentsPosted', 'likesReceived'];

exports.getLeaderboard = async (req, res) => {
    try {
        const topUsers = await User.find({ role: 'user' })
            .select('first_name last_name user_profile xp skillLevel primaryRole badges stats')
            .sort({ xp: -1 })
            .limit(10);

        res.json({
            success: true,
            data: topUsers
        });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Failed to fetch leaderboard' });
    }
};

// Internal helper: award XP (and optionally bump one stat counter) in a single atomic update.
// The skill tier is recalculated from the new XP inside the same update, so two rewards landing at
// the same moment can never overwrite each other's XP or leave the tier out of step.
// A negative amount / statDelta takes XP or a stat back (e.g. a cancelled booking); neither goes below zero
exports.addXP = async (userId, amount, statKey = null, statDelta = 1) => {
    try {
        if (!userId || !mongoose.Types.ObjectId.isValid(String(userId))) return;
        const set = { xp: { $max: [0, { $add: [{ $ifNull: ['$xp', 0] }, Number(amount) || 0] }] } };
        if (statKey && STAT_KEYS.includes(statKey)) {
            set[`stats.${statKey}`] = { $max: [0, { $add: [{ $ifNull: [`$stats.${statKey}`, 0] }, Number(statDelta) || 0] }] };
        }
        await User.collection.updateOne(
            { _id: new mongoose.Types.ObjectId(String(userId)) },
            [{ $set: set }, { $set: { skillLevel: tierExpression('$xp') } }]
        );
    } catch (err) {
        console.error('XP/Skill Error:', err);
    }
};
