const Booking = require('../models/Booking');
const TournamentRegistration = require('../models/TournamentRegistration');
const { PENDING_HOLD_MINUTES } = require('../utils/bookingRules');

// Unpaid online checkouts (they have a Razorpay orderId but no paymentId) hold a slot
// for PENDING_HOLD_MINUTES. Queries already ignore stale holds; this job also flips their
// status so users, partners and admins see "Expired" instead of a phantom "Pending".
const expireStaleHolds = async () => {
    const cutoff = new Date(Date.now() - PENDING_HOLD_MINUTES * 60 * 1000);
    const stale = {
        status: 'Pending',
        orderId: { $exists: true, $ne: null },
        paymentId: { $exists: false },
        createdAt: { $lt: cutoff }
    };
    const [bookings, registrations] = await Promise.all([
        Booking.updateMany(stale, { $set: { status: 'Expired', color: 'bg-slate-500' } }),
        TournamentRegistration.updateMany(stale, { $set: { status: 'Expired' } })
    ]);
    const total = (bookings.modifiedCount || 0) + (registrations.modifiedCount || 0);
    if (total > 0) {
        console.log(`[HOLDS] Released ${bookings.modifiedCount} booking hold(s) and ${registrations.modifiedCount} tournament hold(s)`);
    }
};

const startHoldExpiryJob = (intervalMs = 60 * 1000) => {
    const run = () => expireStaleHolds().catch(err => console.error('[HOLDS] Expiry job failed:', err.message));
    run();
    return setInterval(run, intervalMs).unref();
};

module.exports = { expireStaleHolds, startHoldExpiryJob };
