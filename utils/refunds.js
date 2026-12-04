// One place that talks to Razorpay for refunds, used by player cancellations,
// venue cancellations and cancelled tournaments.

const toPaise = (rupees) => Math.round(Number(rupees || 0) * 100);

/**
 * Refund (part of) a captured Razorpay payment.
 * Never throws: returns { ok: true, id, status } or { ok: false, error }.
 * When it fails, callers leave the record as "Refund Pending" so the team can finish it by hand.
 */
const refundPayment = async ({ paymentId, amount, notes = {} }) => {
    if (!paymentId) return { ok: false, error: 'No payment to refund' };
    if (!(Number(amount) > 0)) return { ok: true, id: null, status: 'not_needed' };
    try {
        // Looked up at call time so the client is built with the current env (and can be swapped in tests)
        const { getRazorpay } = require('../controllers/paymentController');
        const refund = await getRazorpay().payments.refund(paymentId, {
            amount: toPaise(amount),
            speed: 'normal',
            notes,
        });
        return { ok: true, id: refund.id, status: refund.status || 'pending' };
    } catch (err) {
        const error = (err && err.error && err.error.description) || (err && err.message) || 'Refund failed';
        console.error('[REFUND] Razorpay refund failed for payment', paymentId, error);
        return { ok: false, error };
    }
};

const MANUAL_REFUND_NOTE = "We couldn't start the refund automatically, so our team will process it by hand within 2 working days.";
const AUTO_REFUND_NOTE = 'Refunds usually reach your account in 5-7 working days.';

module.exports = { refundPayment, toPaise, MANUAL_REFUND_NOTE, AUTO_REFUND_NOTE };
