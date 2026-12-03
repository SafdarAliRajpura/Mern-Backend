const mongoose = require('mongoose');

const TournamentRegistrationSchema = new mongoose.Schema({
    tournamentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tournament',
        required: true
    },
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    teamName: {
        type: String,
        required: [true, 'Team name is required'],
        trim: true
    },
    captainName: {
        type: String,
        required: [true, 'Captain name is required']
    },
    email: {
        type: String,
        required: [true, 'Contact email is required']
    },
    contactNumber: {
        type: String,
        required: [true, 'Contact number is required']
    },
    players: [{
        type: String,
        required: true
    }],
    status: {
        type: String,
        // Pending = awaiting entry-fee payment (held for PENDING_HOLD_MINUTES), Expired = abandoned checkout
        enum: ['Pending', 'Confirmed', 'Rejected', 'Expired', 'Refund Pending', 'Refunded'],
        default: 'Pending'
    },
    amount: { type: Number, default: 0 },
    orderId: { type: String },
    paymentId: { type: String },
    registeredAt: {
        type: Date,
        default: Date.now
    }
}, {
    timestamps: true
});

// Tactical Indices
TournamentRegistrationSchema.index({ tournamentId: 1 });
TournamentRegistrationSchema.index({ userId: 1 });

module.exports = mongoose.model('TournamentRegistration', TournamentRegistrationSchema);
