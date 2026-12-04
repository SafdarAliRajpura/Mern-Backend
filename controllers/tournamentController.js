const Razorpay = require('razorpay');
const crypto = require('crypto');
const Tournament = require('../models/Tournament');
const TournamentRegistration = require('../models/TournamentRegistration');
const { notifyAdmins, createNotification } = require('./notificationController');
const { sendTournamentRegistrationEmail, sendTournamentCancelledEmail } = require('../utils/sendEmail');
const { refundPayment, AUTO_REFUND_NOTE, MANUAL_REFUND_NOTE } = require('../utils/refunds');
const { pick } = require('../utils/validation');
const { exposeImage, isDataUri, sendStoredImage } = require('../utils/media');
const { PENDING_HOLD_MINUTES } = require('../utils/bookingRules');
const { playedCount, buildBracket, setResult, clearResult, roundName, findMatch, MAX_TEAMS } = require('../utils/bracket');

const DAY_MS = 24 * 60 * 60 * 1000;

const EDITABLE_FIELDS = [
    'name', 'description', 'category', 'location', 'date', 'time', 'entryFee', 'prizePool',
    'totalSlots', 'minPlayers', 'maxPlayers', 'teamSize', 'image', 'status', 'lastRegistrationDate'
];

const isAdmin = (user) => user && String(user.role).toLowerCase() === 'admin';
const isOwner = (tournament, user) => tournament.owner && String(tournament.owner._id || tournament.owner) === String(user.id);

// Tournament dates are stored as strings ("2026-04-29" or "April 15, 2026"). Returns end of that day, or null.
const endOfDay = (value) => {
    if (!value) return null;
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).trim());
    const d = iso ? new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) : new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    d.setHours(23, 59, 59, 999);
    return d;
};

// Derived, always-current state so the UI never offers registration for past or full events
const registrationState = (t) => {
    const now = Date.now();
    const eventEnd = endOfDay(t.date);
    const deadline = endOfDay(t.lastRegistrationDate) || eventEnd;
    const slotsLeft = Math.max(0, Number(t.totalSlots || 0) - Number(t.registeredTeams || 0));

    let computedStatus = t.status || 'Upcoming';
    const drawn = Boolean(t.bracket && t.bracket.matches && t.bracket.matches.length);
    if (computedStatus !== 'Cancelled' && drawn) {
        // Once the draw is made, the results decide: Upcoming -> Ongoing (first result, or the day arrives) -> Completed (a champion)
        const kickoff = endOfDay(t.date);
        const started = playedCount(t.bracket) > 0 || (kickoff && kickoff.getTime() - DAY_MS < now);
        computedStatus = t.bracket.champion && t.bracket.champion.name ? 'Completed' : started ? 'Ongoing' : 'Upcoming';
    } else if (computedStatus !== 'Cancelled' && eventEnd && eventEnd.getTime() < now) computedStatus = 'Completed';

    let closedReason = null;
    if (computedStatus === 'Cancelled') closedReason = 'This tournament has been cancelled by the organiser.';
    else if (computedStatus === 'Completed') closedReason = 'This tournament has already taken place.';
    else if (computedStatus === 'Ongoing') closedReason = 'This tournament is already underway.';
    else if (drawn) closedReason = 'The draw has been made, so registration is closed.';
    else if (deadline && deadline.getTime() < now) closedReason = 'Registration deadline has passed.';
    else if (slotsLeft <= 0) closedReason = 'All team slots are filled.';

    return { computedStatus, slotsLeft, isRegistrationOpen: !closedReason, closedReason };
};

const serializeTournament = (req, doc) => {
    const t = doc.toObject ? doc.toObject() : { ...doc };
    t.image = exposeImage(req, t.image, `tournaments/${t._id}/image`, t.updatedAt);
    return { ...t, ...registrationState(t) };
};

const getRazorpay = () => new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET
});

const isValidSignature = (orderId, paymentId, signature) => {
    if (!orderId || !paymentId || !signature) return false;
    const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(String(signature));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const freshPendingFilter = () => ({
    status: 'Pending',
    createdAt: { $gt: new Date(Date.now() - PENDING_HOLD_MINUTES * 60 * 1000) }
});

// Mark a registration confirmed, bump the team count and send notifications
const finalizeRegistration = async (registration, tournament, user) => {
    registration.status = 'Confirmed';
    await registration.save();

    await Tournament.findByIdAndUpdate(tournament._id, { $inc: { registeredTeams: 1 } });

    await createNotification({
        recipient: user.id,
        type: 'TOURNAMENT',
        message: `Squad Registered: ${registration.teamName} is confirmed for ${tournament.name}!`,
        link: '/tournaments'
    });

    if (tournament.owner) {
        await createNotification({
            recipient: tournament.owner,
            sender: user.id,
            type: 'TOURNAMENT',
            message: `New Competitor: ${registration.teamName} (Capt. ${registration.captainName}) joined ${tournament.name}.`,
            link: '/partner/tournaments'
        });
    }

    sendTournamentRegistrationEmail({
        email: user.email,
        name: `${user.first_name} ${user.last_name}`,
        tournamentName: tournament.name,
        teamName: registration.teamName,
        entryFee: tournament.entryFee,
        date: tournament.date,
        players: registration.players
    });
};

// @route   POST /api/tournaments/:id/register
// @desc    Register a team. Free events confirm immediately; paid events return a Razorpay order
//          and the registration is confirmed by POST /api/tournaments/registrations/verify.
// @access  Private (Athlete)
exports.registerTournament = async (req, res) => {
    try {
        const tournament = await Tournament.findById(req.params.id);
        if (!tournament) {
            return res.status(404).json({ success: false, message: 'Tournament not found' });
        }

        const state = registrationState(tournament);
        if (!state.isRegistrationOpen) {
            return res.status(400).json({ success: false, message: state.closedReason });
        }

        const { teamName, captainName, email, contactNumber } = req.body;
        const players = (Array.isArray(req.body.players) ? req.body.players : [])
            .map(p => String(p || '').trim())
            .filter(Boolean);

        if (!String(teamName || '').trim() || !String(captainName || '').trim() || !String(email || '').trim() || !String(contactNumber || '').trim()) {
            return res.status(400).json({ success: false, message: 'Please fill in all team details.' });
        }
        const minPlayers = Number(tournament.minPlayers) || 1;
        const maxPlayers = Number(tournament.maxPlayers) || players.length;
        if (players.length < minPlayers || players.length > maxPlayers) {
            return res.status(400).json({ success: false, message: `Teams need between ${minPlayers} and ${maxPlayers} players.` });
        }

        // One active registration per account (expired/rejected attempts don't count)
        const existing = await TournamentRegistration.findOne({
            tournamentId: tournament._id,
            userId: req.user.id,
            $or: [{ status: 'Confirmed' }, freshPendingFilter()]
        });
        if (existing && existing.status === 'Confirmed') {
            return res.status(400).json({ success: false, message: 'You have already registered a team for this event.' });
        }
        if (existing) {
            // Retrying an abandoned checkout: release the old hold first
            existing.status = 'Expired';
            await existing.save();
        }

        // Fresh unpaid holds also count against capacity so the event cannot be oversold
        const heldSlots = await TournamentRegistration.countDocuments({ tournamentId: tournament._id, ...freshPendingFilter() });
        if (Number(tournament.registeredTeams || 0) + heldSlots >= Number(tournament.totalSlots || 0)) {
            return res.status(400).json({ success: false, message: 'All team slots are filled or currently being paid for. Please check back shortly.' });
        }

        const fee = Number(tournament.entryFee) || 0;
        const registration = await TournamentRegistration.create({
            tournamentId: tournament._id,
            userId: req.user.id,
            teamName: String(teamName).trim(),
            captainName: String(captainName).trim(),
            email: String(email).trim(),
            contactNumber: String(contactNumber).trim(),
            players,
            status: fee > 0 ? 'Pending' : 'Confirmed',
            amount: fee
        });

        if (fee <= 0) {
            await finalizeRegistration(registration, tournament, req.user);
            return res.status(201).json({ success: true, requiresPayment: false, data: registration });
        }

        let order;
        try {
            order = await getRazorpay().orders.create({
                amount: Math.round(fee * 100),
                currency: 'INR',
                receipt: `tour_${Date.now()}`,
                notes: { tournamentId: String(tournament._id), registrationId: String(registration._id) }
            });
        } catch (rzpErr) {
            console.error('[RAZORPAY] Tournament order failed:', rzpErr);
            registration.status = 'Expired';
            await registration.save();
            return res.status(502).json({ success: false, message: 'Payment gateway is unavailable. Please try again.' });
        }

        registration.orderId = order.id;
        await registration.save();

        res.status(201).json({
            success: true,
            requiresPayment: true,
            order,
            registrationId: registration._id,
            amount: fee,
            holdMinutes: PENDING_HOLD_MINUTES
        });
    } catch (error) {
        console.error('Tournament Registration Error:', error);
        res.status(500).json({ success: false, message: 'Failed to process tournament enrollment.' });
    }
};

// @route   POST /api/tournaments/registrations/verify
// @desc    Verify the entry-fee payment and confirm the registration
// @access  Private (Athlete)
exports.verifyTournamentPayment = async (req, res) => {
    try {
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
        if (!isValidSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
            return res.status(400).json({ success: false, message: 'Signature verification failed.' });
        }

        const registration = await TournamentRegistration.findOne({ orderId: razorpay_order_id });
        if (!registration) return res.status(404).json({ success: false, message: 'No registration found for this payment.' });
        if (String(registration.userId) !== String(req.user.id)) {
            return res.status(403).json({ success: false, message: 'This payment belongs to another account.' });
        }
        if (registration.status === 'Confirmed') {
            return res.status(200).json({ success: true, message: 'Registration already confirmed.', data: registration });
        }

        const tournament = await Tournament.findById(registration.tournamentId);
        if (!tournament) return res.status(404).json({ success: false, message: 'Tournament not found' });

        registration.paymentId = razorpay_payment_id;

        // Cancelled while the player was paying: give the money straight back
        if (tournament.status === 'Cancelled') {
            registration.status = 'Refund Pending';
            registration.refundAmount = registration.amount;
            await registration.save();
            const refund = await refundPayment({ paymentId: razorpay_payment_id, amount: registration.amount, notes: { registrationId: String(registration._id), reason: 'Tournament cancelled' } });
            if (refund.ok) await TournamentRegistration.updateOne({ _id: registration._id }, { $set: { status: 'Refunded', refundId: refund.id, refundStatus: refund.status } });
            return res.status(409).json({ success: false, message: `This tournament was cancelled by the organiser while you were paying. Your entry fee is being refunded. ${refund.ok ? AUTO_REFUND_NOTE : MANUAL_REFUND_NOTE}` });
        }

        // The hold expired and the organiser made the draw before the payment came through
        if (tournament.bracket && tournament.bracket.matches && tournament.bracket.matches.length) {
            registration.status = 'Refund Pending';
            registration.refundAmount = registration.amount;
            await registration.save();
            const refund = await refundPayment({ paymentId: razorpay_payment_id, amount: registration.amount, notes: { registrationId: String(registration._id), reason: 'Draw already made' } });
            if (refund.ok) await TournamentRegistration.updateOne({ _id: registration._id }, { $set: { status: 'Refunded', refundId: refund.id, refundStatus: refund.status } });
            return res.status(409).json({ success: false, message: `The draw for this tournament was made before your payment came through, so your team could not be added. Your entry fee is being refunded. ${refund.ok ? AUTO_REFUND_NOTE : MANUAL_REFUND_NOTE}` });
        }

        // The hold may have expired and the event filled up in the meantime
        if (Number(tournament.registeredTeams || 0) >= Number(tournament.totalSlots || 0)) {
            registration.status = 'Refund Pending';
            await registration.save();
            return res.status(409).json({ success: false, message: 'Payment received, but the tournament filled up before it completed. Your entry fee will be refunded.' });
        }

        await finalizeRegistration(registration, tournament, req.user);
        res.status(200).json({ success: true, message: 'Registration confirmed.', data: registration });
    } catch (error) {
        console.error('Verify Tournament Payment Error:', error);
        res.status(500).json({ success: false, message: 'Server error during payment verification' });
    }
};

// @route   GET /api/tournaments
// @access  Public
exports.getTournaments = async (req, res) => {
    try {
        const query = req.query.owner ? { owner: req.query.owner } : {};
        const tournaments = await Tournament.find(query)
            .select('-description')
            .populate('owner', 'first_name last_name');
        res.status(200).json({ success: true, count: tournaments.length, data: tournaments.map(t => serializeTournament(req, t)) });
    } catch (error) {
        console.error('Get Tournaments Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   GET /api/tournaments/my-tournaments
// @access  Private (Partner/Admin)
exports.getMyTournaments = async (req, res) => {
    try {
        const query = isAdmin(req.user) ? {} : { owner: req.user.id };
        const tournaments = await Tournament.find(query).sort({ createdAt: -1 });
        res.status(200).json({ success: true, count: tournaments.length, data: tournaments.map(t => serializeTournament(req, t)) });
    } catch (error) {
        console.error('Fetch My Tournaments Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   GET /api/tournaments/my-registrations
// @access  Private (Athlete)
exports.getMyRegistrations = async (req, res) => {
    try {
        const registrations = await TournamentRegistration.find({ userId: req.user.id, status: { $ne: 'Expired' } })
            .populate('tournamentId', '-description')
            .sort({ createdAt: -1 });
        const data = registrations.map(r => {
            const obj = r.toObject();
            if (obj.tournamentId) obj.tournamentId = serializeTournament(req, obj.tournamentId);
            return obj;
        });
        res.status(200).json({ success: true, data });
    } catch (error) {
        console.error('Fetch My Registrations Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   GET /api/tournaments/:id
// @access  Public
exports.getTournamentById = async (req, res) => {
    try {
        const tournament = await Tournament.findById(req.params.id).populate('owner', 'first_name last_name');
        if (!tournament) {
            return res.status(404).json({ success: false, message: 'Tournament not found' });
        }
        res.status(200).json({ success: true, data: serializeTournament(req, tournament) });
    } catch (error) {
        console.error('Get Single Tournament Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   GET /api/tournaments/:id/image
// @access  Public
exports.getTournamentImage = async (req, res) => {
    try {
        const tournament = await Tournament.findById(req.params.id).select('image');
        if (!tournament) return res.status(404).json({ success: false, message: 'Tournament not found' });
        return sendStoredImage(req, res, tournament.image);
    } catch (error) {
        console.error('Tournament image error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

const validateTournamentPayload = (data) => {
    for (const key of ['entryFee', 'prizePool']) {
        if (data[key] !== undefined && !(Number(data[key]) >= 0)) return `${key} must be a non-negative number`;
    }
    if (data.totalSlots !== undefined && !(Number(data.totalSlots) >= 1)) return 'totalSlots must be at least 1';
    if (data.minPlayers !== undefined && data.maxPlayers !== undefined && Number(data.minPlayers) > Number(data.maxPlayers)) {
        return 'minPlayers cannot exceed maxPlayers';
    }
    if (data.image && isDataUri(data.image) && !/^data:image\//i.test(data.image)) return 'Only image uploads are allowed';
    return null;
};

// @route   POST /api/tournaments
// @access  Partner/Admin
exports.createTournament = async (req, res) => {
    try {
        const data = pick(req.body, EDITABLE_FIELDS);
        const validationError = validateTournamentPayload(data);
        if (validationError) return res.status(400).json({ success: false, message: validationError });

        data.owner = req.user.id;
        data.registeredTeams = 0;
        const tournament = await Tournament.create(data);

        notifyAdmins({
            type: 'TOURNAMENT',
            message: `New Tournament Hosted: ${tournament.name} at ${tournament.location}`,
            link: '/admin/tournaments'
        });

        res.status(201).json({ success: true, data: serializeTournament(req, tournament) });
    } catch (error) {
        console.error('Create Tournament Error:', error);
        if (error.name === 'ValidationError') return res.status(400).json({ success: false, message: error.message });
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   PATCH /api/tournaments/:id
// @access  Partner (own tournaments) / Admin
exports.updateTournament = async (req, res) => {
    try {
        const tournament = await Tournament.findById(req.params.id);
        if (!tournament) {
            return res.status(404).json({ success: false, message: 'Tournament not found' });
        }
        if (!isAdmin(req.user) && !isOwner(tournament, req.user)) {
            return res.status(403).json({ success: false, message: 'You can only edit your own tournaments' });
        }

        if (tournament.status === 'Cancelled') {
            return res.status(400).json({ success: false, message: 'This tournament is cancelled, so it can no longer be edited.' });
        }
        const updates = pick(req.body, EDITABLE_FIELDS);
        // Once the draw is made the bracket sets the status
        if (tournament.bracket && tournament.bracket.matches && tournament.bracket.matches.length) delete updates.status;
        if (updates.status === 'Cancelled') {
            return res.status(400).json({ success: false, message: 'Use "Cancel tournament" so that teams who paid are refunded.' });
        }
        // The client may echo back the image URL we generated; keep the stored image in that case
        if (typeof updates.image === 'string' && updates.image.includes(`/api/tournaments/${tournament._id}/image`)) {
            delete updates.image;
        }
        const validationError = validateTournamentPayload(updates);
        if (validationError) return res.status(400).json({ success: false, message: validationError });
        if (updates.totalSlots !== undefined && Number(updates.totalSlots) < Number(tournament.registeredTeams || 0)) {
            return res.status(400).json({ success: false, message: `totalSlots cannot be lower than the ${tournament.registeredTeams} teams already registered` });
        }

        tournament.set(updates);
        await tournament.save();
        res.status(200).json({ success: true, data: serializeTournament(req, tournament) });
    } catch (error) {
        console.error('Update Tournament Error:', error);
        if (error.name === 'ValidationError') return res.status(400).json({ success: false, message: error.message });
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   DELETE /api/tournaments/:id
// @access  Private (Owner Partner/Admin)
// Only for tournaments nobody has entered yet. Once teams are in, cancel it instead so they're refunded.
exports.deleteTournament = async (req, res) => {
    try {
        const tournament = await Tournament.findById(req.params.id);
        if (!tournament) {
            return res.status(404).json({ success: false, message: 'Tournament not found' });
        }
        if (!isAdmin(req.user) && !isOwner(tournament, req.user)) {
            return res.status(403).json({ success: false, message: 'You can only delete your own tournaments' });
        }

        const entered = await TournamentRegistration.countDocuments({
            tournamentId: tournament._id,
            $or: [{ status: { $in: ['Confirmed', 'Refund Pending'] } }, freshPendingFilter()]
        });
        if (entered > 0 && tournament.status !== 'Cancelled') {
            return res.status(400).json({
                success: false,
                code: 'HAS_TEAMS',
                message: `${entered} team${entered === 1 ? ' has' : 's have'} already entered. Cancel the tournament instead, so their entry fees are refunded.`
            });
        }

        // Abandoned checkouts only (or the history of a cancelled tournament's refunds is kept)
        if (tournament.status !== 'Cancelled') {
            await TournamentRegistration.deleteMany({ tournamentId: tournament._id, status: { $in: ['Pending', 'Expired'] } });
        }
        await tournament.deleteOne();
        res.status(200).json({ success: true, data: {} });
    } catch (error) {
        console.error('Delete Tournament Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   POST /api/tournaments/:id/cancel
// @desc    Cancel a tournament: every team that paid gets its entry fee back
// @access  Private (Owner Partner/Admin)
exports.cancelTournament = async (req, res) => {
    try {
        const reason = String(req.body?.reason || '').trim().slice(0, 200);
        const tournament = await Tournament.findById(req.params.id);
        if (!tournament) {
            return res.status(404).json({ success: false, message: 'Tournament not found' });
        }
        if (!isAdmin(req.user) && !isOwner(tournament, req.user)) {
            return res.status(403).json({ success: false, message: 'You can only cancel your own tournaments' });
        }
        if (tournament.status === 'Cancelled') {
            return res.status(400).json({ success: false, message: 'This tournament is already cancelled.' });
        }
        if (registrationState(tournament).computedStatus === 'Completed') {
            return res.status(400).json({ success: false, message: 'This tournament has already taken place, so it can no longer be cancelled.' });
        }

        // Claim it first, so two clicks can't refund anyone twice
        const claimed = await Tournament.findOneAndUpdate(
            { _id: tournament._id, status: { $ne: 'Cancelled' } },
            { $set: { status: 'Cancelled', cancelledAt: new Date(), cancelReason: reason || undefined } },
            { returnDocument: 'after' }
        );
        if (!claimed) return res.status(409).json({ success: false, message: 'This tournament was just cancelled.' });

        // Unfinished checkouts simply stop
        await TournamentRegistration.updateMany(
            { tournamentId: tournament._id, status: 'Pending' },
            { $set: { status: 'Cancelled' } }
        );

        const teams = await TournamentRegistration.find({ tournamentId: tournament._id, status: 'Confirmed' });
        const summary = { teams: teams.length, refunded: 0, manual: 0, free: 0, amount: 0 };

        for (const team of teams) {
            const paid = Boolean(team.paymentId) && Number(team.amount) > 0;
            const reg = await TournamentRegistration.findOneAndUpdate(
                { _id: team._id, status: 'Confirmed' },
                { $set: paid ? { status: 'Refund Pending', refundAmount: team.amount } : { status: 'Cancelled' } },
                { returnDocument: 'after' }
            );
            if (!reg) continue;

            let refundNote = '';
            if (paid) {
                const refund = await refundPayment({
                    paymentId: reg.paymentId,
                    amount: reg.amount,
                    notes: { registrationId: String(reg._id), reason: 'Tournament cancelled' }
                });
                if (refund.ok) {
                    await TournamentRegistration.updateOne({ _id: reg._id }, { $set: { status: 'Refunded', refundId: refund.id, refundStatus: refund.status } });
                    summary.refunded++;
                    refundNote = AUTO_REFUND_NOTE;
                } else {
                    await TournamentRegistration.updateOne({ _id: reg._id }, { $set: { refundStatus: 'failed' } });
                    summary.manual++;
                    refundNote = MANUAL_REFUND_NOTE;
                }
                summary.amount += Number(reg.amount);
            } else {
                summary.free++;
            }

            await createNotification({
                recipient: reg.userId,
                type: 'TOURNAMENT',
                message: `${tournament.name} has been cancelled by the organiser.${paid ? ` Your ₹${reg.amount} entry fee is being refunded.` : ''}`,
                link: '/bookings'
            });
            try {
                sendTournamentCancelledEmail({
                    email: reg.email,
                    name: reg.captainName || 'there',
                    tournamentName: tournament.name,
                    teamName: reg.teamName,
                    reason,
                    refundAmount: paid ? reg.amount : 0,
                    refundNote
                });
            } catch (mailErr) {
                console.error('Tournament cancellation email failed:', mailErr.message);
            }
        }

        const parts = [`${tournament.name} is cancelled.`];
        if (summary.teams === 0) parts.push('No teams had entered yet.');
        if (summary.refunded) parts.push(`${summary.refunded} team${summary.refunded === 1 ? '' : 's'} refunded.`);
        if (summary.manual) parts.push(`${summary.manual} refund${summary.manual === 1 ? '' : 's'} couldn't start automatically and ${summary.manual === 1 ? 'is' : 'are'} marked "Refund pending" for the team.`);
        if (summary.free) parts.push(`${summary.free} free entr${summary.free === 1 ? 'y' : 'ies'} cancelled.`);
        res.status(200).json({ success: true, message: parts.join(' '), data: { tournament: serializeTournament(req, claimed), summary } });
    } catch (error) {
        console.error('Cancel Tournament Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   GET /api/tournaments/:id/registrations
// @access  Private (Partner/Admin)
exports.getTournamentRegistrations = async (req, res) => {
    try {
        const tournament = await Tournament.findById(req.params.id);
        if (!tournament) {
            return res.status(404).json({ success: false, message: 'Tournament not found' });
        }

        if (!isAdmin(req.user) && !isOwner(tournament, req.user)) {
            return res.status(403).json({ success: false, message: 'Unauthorized intelligence access.' });
        }

        const registrations = await TournamentRegistration.find({ tournamentId: req.params.id, status: { $ne: 'Expired' } })
            .populate('userId', 'first_name last_name email')
            .sort({ createdAt: -1 });

        res.status(200).json({ success: true, count: registrations.length, data: registrations });
    } catch (error) {
        console.error('Fetch Tournament Registrations Error:', error);
        res.status(500).json({ success: false, message: 'Failed to retrieve roster data.' });
    }
};

// ---------------------------------------------------------------------------
// Knockout bracket (draw, results). The bracket lives on the tournament; see utils/bracket.js.
// ---------------------------------------------------------------------------

const hasDraw = (t) => Boolean(t && t.bracket && t.bracket.matches && t.bracket.matches.length);
const statusFromBracket = (bracket) => {
    if (bracket && bracket.champion && bracket.champion.name) return 'Completed';
    return playedCount(bracket) > 0 ? 'Ongoing' : 'Upcoming';
};
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// The owner (or an admin) of a tournament that is not cancelled
const loadManagedTournament = async (req, res) => {
    const tournament = await Tournament.findById(req.params.id);
    if (!tournament) {
        res.status(404).json({ success: false, message: 'Tournament not found' });
        return null;
    }
    if (!isAdmin(req.user) && !isOwner(tournament, req.user)) {
        res.status(403).json({ success: false, message: 'You can only run the draw for your own tournaments.' });
        return null;
    }
    if (tournament.status === 'Cancelled') {
        res.status(400).json({ success: false, message: 'This tournament is cancelled.' });
        return null;
    }
    return tournament;
};

// Saves only if nobody else changed the bracket since we read it. Returns the saved tournament or null.
const saveBracket = async (tournament, bracket) => {
    const filter = { _id: tournament._id, status: { $ne: 'Cancelled' } };
    if (hasDraw(tournament)) filter['bracket.revision'] = Number(tournament.bracket.revision || 0);
    else filter['bracket.matches.0'] = { $exists: false };

    const update = bracket
        ? { $set: { bracket: { ...bracket, revision: (hasDraw(tournament) ? Number(tournament.bracket.revision || 0) : 0) + 1 }, status: statusFromBracket(bracket) } }
        : { $unset: { bracket: 1 }, $set: { status: 'Upcoming' } };
    return Tournament.findOneAndUpdate(filter, update, { returnDocument: 'after', runValidators: true });
};

const CHANGED_MESSAGE = 'Someone else just changed this bracket. Reload it and try again.';
const bracketLink = (t) => `/tournaments?bracket=${t._id}`;

const notifyTeams = async (regIds, messageFor) => {
    if (!regIds.length) return;
    const regs = await TournamentRegistration.find({ _id: { $in: regIds } }).select('userId');
    await Promise.all(regs.map((r) => {
        const message = messageFor(String(r._id));
        return message && r.userId ? createNotification({ recipient: r.userId, type: 'TOURNAMENT', message, link: messageFor.link }) : null;
    }));
};

// @route   POST /api/tournaments/:id/bracket
// @desc    Make (or redo, while no results are in) the knockout draw from the confirmed teams.
//          Body: { seeding: 'random' | 'manual', order?: [registrationId, ...] in seed order }
// @access  Private (Owner Partner/Admin)
exports.drawBracket = async (req, res) => {
    try {
        const tournament = await loadManagedTournament(req, res);
        if (!tournament) return;
        if (hasDraw(tournament) && playedCount(tournament.bracket) > 0) {
            return res.status(400).json({ success: false, message: 'Results are already in, so the draw can no longer be redone.' });
        }

        const paying = await TournamentRegistration.countDocuments({ tournamentId: tournament._id, ...freshPendingFilter() });
        if (paying > 0) {
            return res.status(409).json({ success: false, code: 'PAYMENTS_IN_PROGRESS', message: `${plural(paying, 'team is', 'teams are')} still paying the entry fee. Try again in ${PENDING_HOLD_MINUTES} minutes, once they finish.` });
        }

        const regs = await TournamentRegistration.find({ tournamentId: tournament._id, status: 'Confirmed' }).select('teamName').sort({ createdAt: 1 });
        if (regs.length < 2) {
            return res.status(400).json({ success: false, message: 'You need at least 2 confirmed teams to make the draw.' });
        }
        if (regs.length > MAX_TEAMS) {
            return res.status(400).json({ success: false, message: `A knockout draw can have at most ${MAX_TEAMS} teams.` });
        }

        const seeding = req.body?.seeding === 'manual' ? 'manual' : 'random';
        let ordered;
        if (Array.isArray(req.body?.order) && req.body.order.length) {
            const ids = req.body.order.map(String);
            const byId = new Map(regs.map((r) => [String(r._id), r]));
            if (ids.length !== regs.length || new Set(ids).size !== ids.length || !ids.every((id) => byId.has(id))) {
                return res.status(409).json({ success: false, code: 'TEAMS_CHANGED', message: 'The list of confirmed teams has changed. Reload it and try again.' });
            }
            ordered = ids.map((id) => byId.get(id));
        } else {
            ordered = [...regs];
            for (let i = ordered.length - 1; i > 0; i--) {
                const j = crypto.randomInt(i + 1);
                [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
            }
        }

        const redo = hasDraw(tournament);
        const bracket = buildBracket(ordered.map((r) => ({ regId: r._id, name: r.teamName })), seeding);
        const saved = await saveBracket(tournament, bracket);
        if (!saved) return res.status(409).json({ success: false, code: 'BRACKET_CHANGED', message: CHANGED_MESSAGE });

        // Tell every team who they play first
        const firstRound = bracket.matches.filter((m) => m.round === 1);
        const opening = roundName(1, bracket.rounds);
        const messageFor = (regId) => {
            const m = firstRound.find((x) => [x.home, x.away].some((t) => t && String(t.regId) === regId));
            if (!m) return null;
            const mine = m.home && String(m.home.regId) === regId ? m.home : m.away;
            const other = mine === m.home ? m.away : m.home;
            const lead = `${redo ? 'The draw was redone' : 'The draw is out'} for ${tournament.name}.`;
            return other
                ? `${lead} ${mine.name} plays ${other.name} in the ${opening}.`
                : `${lead} ${mine.name} has a bye into the ${roundName(2, bracket.rounds)}.`;
        };
        messageFor.link = bracketLink(tournament);
        await notifyTeams(ordered.map((r) => r._id), messageFor);

        res.status(redo ? 200 : 201).json({
            success: true,
            message: `${redo ? 'Draw redone' : 'Draw made'}: ${plural(regs.length, 'team', 'teams')}, ${plural(bracket.rounds, 'round', 'rounds')}.`,
            data: serializeTournament(req, saved)
        });
    } catch (error) {
        console.error('Draw Bracket Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   DELETE /api/tournaments/:id/bracket
// @desc    Scrap the draw (only while no results are in). Registration reopens if the dates allow.
// @access  Private (Owner Partner/Admin)
exports.resetBracket = async (req, res) => {
    try {
        const tournament = await loadManagedTournament(req, res);
        if (!tournament) return;
        if (!hasDraw(tournament)) return res.status(400).json({ success: false, message: 'There is no draw to scrap.' });
        if (playedCount(tournament.bracket) > 0) {
            return res.status(400).json({ success: false, message: 'Results are already in, so the draw can no longer be scrapped.' });
        }
        const saved = await saveBracket(tournament, null);
        if (!saved) return res.status(409).json({ success: false, code: 'BRACKET_CHANGED', message: CHANGED_MESSAGE });
        res.status(200).json({ success: true, message: 'Draw scrapped.', data: serializeTournament(req, saved) });
    } catch (error) {
        console.error('Reset Bracket Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

const MATCH_KEY = /^r\d{1,2}m\d{1,3}$/;

// @route   PATCH /api/tournaments/:id/bracket/matches/:key
// @desc    Record or correct a result. Body: { homeScore, awayScore, winner? ('home'|'away', needed for a tie) }
// @access  Private (Owner Partner/Admin)
exports.setMatchResult = async (req, res) => {
    try {
        if (!MATCH_KEY.test(req.params.key)) return res.status(400).json({ success: false, message: 'Invalid match' });
        const tournament = await loadManagedTournament(req, res);
        if (!tournament) return;
        if (!hasDraw(tournament)) return res.status(400).json({ success: false, message: 'Make the draw first.' });

        const bracket = tournament.toObject().bracket;
        const before = findMatch(bracket, req.params.key);
        const previousWinner = before ? before.winner : null;
        const hadChampion = Boolean(bracket.champion && bracket.champion.name);

        const result = setResult(bracket, req.params.key, req.body || {});
        if (result.error) return res.status(400).json({ success: false, message: result.error });

        const saved = await saveBracket(tournament, bracket);
        if (!saved) return res.status(409).json({ success: false, code: 'BRACKET_CHANGED', message: CHANGED_MESSAGE });

        const m = result.match;
        const winner = m.winner === 'home' ? m.home : m.away;
        const loser = m.winner === 'home' ? m.away : m.home;
        const score = (m.winner === 'home' ? `${m.homeScore}-${m.awayScore}` : `${m.awayScore}-${m.homeScore}`)
            + (m.homeScore === m.awayScore ? ' on penalties' : '');
        const champion = result.champion && result.champion.name ? result.champion : null;

        if (previousWinner !== m.winner) {
            const next = m.round < bracket.rounds ? roundName(m.round + 1, bracket.rounds) : null;
            const messages = {
                [String(winner.regId)]: champion
                    ? `${winner.name} won ${tournament.name}! They beat ${loser.name} ${score} in the final.`
                    : `${winner.name} beat ${loser.name} ${score} and go through to the ${next} of ${tournament.name}.`,
                [String(loser.regId)]: `${loser.name} went out of ${tournament.name}, losing ${score} to ${winner.name}.`
            };
            const messageFor = (regId) => messages[regId] || null;
            messageFor.link = bracketLink(tournament);
            await notifyTeams([winner.regId, loser.regId], messageFor);

            if (champion && !hadChampion) {
                const others = bracket.teams.map((t) => t.regId).filter((id) => ![String(winner.regId), String(loser.regId)].includes(String(id)));
                const shout = () => `${champion.name} are the champions of ${tournament.name}. Thanks for taking part!`;
                shout.link = bracketLink(tournament);
                await notifyTeams(others, shout);
            }
        }

        res.status(200).json({
            success: true,
            message: champion ? `${champion.name} are the champions!` : `${winner.name} go through.`,
            data: serializeTournament(req, saved)
        });
    } catch (error) {
        console.error('Set Match Result Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   DELETE /api/tournaments/:id/bracket/matches/:key
// @desc    Clear a result entered by mistake (only while the winner hasn't played their next match)
// @access  Private (Owner Partner/Admin)
exports.clearMatchResult = async (req, res) => {
    try {
        if (!MATCH_KEY.test(req.params.key)) return res.status(400).json({ success: false, message: 'Invalid match' });
        const tournament = await loadManagedTournament(req, res);
        if (!tournament) return;
        if (!hasDraw(tournament)) return res.status(400).json({ success: false, message: 'Make the draw first.' });

        const bracket = tournament.toObject().bracket;
        const result = clearResult(bracket, req.params.key);
        if (result.error) return res.status(400).json({ success: false, message: result.error });

        const saved = await saveBracket(tournament, bracket);
        if (!saved) return res.status(409).json({ success: false, code: 'BRACKET_CHANGED', message: CHANGED_MESSAGE });
        res.status(200).json({ success: true, message: 'Result cleared.', data: serializeTournament(req, saved) });
    } catch (error) {
        console.error('Clear Match Result Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};
