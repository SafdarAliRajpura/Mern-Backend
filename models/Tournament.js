const mongoose = require('mongoose');

// Knockout bracket (see utils/bracket.js). Team names are copied in at the draw.
const bracketTeamSchema = new mongoose.Schema({
    regId: { type: mongoose.Schema.Types.ObjectId, ref: 'TournamentRegistration' },
    name: { type: String },
    seed: { type: Number }
}, { _id: false });

const bracketMatchSchema = new mongoose.Schema({
    key: { type: String, required: true },   // "r1m0" = round 1, first match
    round: { type: Number, required: true },
    slot: { type: Number, required: true },
    home: { type: bracketTeamSchema, default: null },
    away: { type: bracketTeamSchema, default: null },
    homeScore: { type: Number, default: null },
    awayScore: { type: Number, default: null },
    winner: { type: String, enum: ['home', 'away', null], default: null },
    bye: { type: Boolean, default: false },
    playedAt: { type: Date, default: null }
}, { _id: false });

const bracketSchema = new mongoose.Schema({
    size: { type: Number },
    rounds: { type: Number },
    seeding: { type: String, enum: ['random', 'manual'] },
    createdAt: { type: Date },
    teams: [bracketTeamSchema],
    matches: [bracketMatchSchema],
    champion: { type: bracketTeamSchema, default: null },
    completedAt: { type: Date, default: null },
    revision: { type: Number, default: 0 }   // bumped on every change, so two people can't overwrite each other
}, { _id: false });

const tournamentSchema = new mongoose.Schema({
    name: { type: String, required: true },
    description: { type: String, required: true },
    category: { type: String, required: true },
    location: { type: String, required: true },
    date: { type: String, required: true }, // Format: "April 15, 2026"
    time: { type: String, required: true }, // Format: "09:00 AM"
    entryFee: { type: Number, required: true },
    prizePool: { type: Number, required: true },
    totalSlots: { type: Number, required: true },
    minPlayers: { type: Number, default: 5 },
    maxPlayers: { type: Number, default: 11 },
    teamSize: { type: Number, default: 5 },
    registeredTeams: { type: Number, default: 0 },
    image: { type: String },
    status: { type: String, enum: ['Upcoming', 'Ongoing', 'Completed', 'Cancelled'], default: 'Upcoming' },
    cancelledAt: { type: Date },
    cancelReason: { type: String, maxlength: 200 },
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    lastRegistrationDate: { type: String },
    bracket: { type: bracketSchema, default: undefined }
}, { timestamps: true });

// Tactical Indices
tournamentSchema.index({ owner: 1 });
tournamentSchema.index({ status: 1 });

module.exports = mongoose.model('Tournament', tournamentSchema);
