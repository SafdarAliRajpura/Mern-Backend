const mongoose = require('mongoose');

const bookingSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    user: { type: String, default: 'Guest User' }, // Since auth might not be fully persisted locally, storing name helps
    turfName: { type: String, required: true },
    sport: { type: String, required: true },
    date: { type: String, required: true },
    timeSlot: { type: String, required: true },
    price: { type: String, required: true },
    status: { type: String, default: 'Pending' },
    color: { type: String, default: 'bg-yellow-500' },
    
    // Financial Ledger Fields
    adminCommission: { type: Number, default: 0 },
    partnerShare: { type: Number, default: 0 },
    orderId: { type: String },
    paymentId: { type: String },
    // Bookings the venue records itself (walk-ins, phone bookings) and slots it blocks
    source: { type: String, enum: ['online', 'walk-in', 'block'] },
    phone: { type: String, maxlength: 20 },
    note: { type: String, maxlength: 200 }, // walk-in note, or why a slot is blocked
    isCheckedIn: { type: Boolean, default: false },
    checkInTime: { type: Date },

    // Cancellation & refund (set when the player or the venue cancels)
    cancelledAt: { type: Date },
    cancelledBy: { type: String, enum: ['user', 'partner', 'admin'] },
    cancelReason: { type: String, maxlength: 200 },
    refundAmount: { type: Number },
    refundId: { type: String },
    refundStatus: { type: String } // Razorpay refund status: pending | processed | failed
}, { timestamps: true });

// Tactical Indices for Query Acceleration
bookingSchema.index({ userId: 1 });
bookingSchema.index({ turfName: 1 });
bookingSchema.index({ date: 1 });

module.exports = mongoose.model('Booking', bookingSchema);
