const express = require('express');
const router = express.Router();
const { 
    getTournaments, 
    getTournamentById, 
    getMyTournaments,
    createTournament, 
    updateTournament, 
    deleteTournament,
    cancelTournament,
    registerTournament,
    getTournamentRegistrations,
    getMyRegistrations,
    verifyTournamentPayment,
    getTournamentImage,
    drawBracket,
    resetBracket,
    setMatchResult,
    clearMatchResult
} = require('../controllers/tournamentController');

const { protect, authorize } = require('../middleware/authMiddleware');
const { validateIdParam } = require('../utils/validation');

router.get('/', getTournaments);
router.get('/my-tournaments', protect, authorize('partner', 'admin'), getMyTournaments);
router.get('/my-registrations', protect, getMyRegistrations);
router.post('/registrations/verify', protect, verifyTournamentPayment);
router.get('/:id', validateIdParam(), getTournamentById);
router.get('/:id/image', validateIdParam(), getTournamentImage);

// Public/Athlete registration
router.post('/:id/register', validateIdParam(), protect, registerTournament);

// Protected routes for partners and admin
router.get('/:id/registrations', validateIdParam(), protect, authorize('partner', 'admin'), getTournamentRegistrations);

// Protected routes for partners and admin
router.post('/', protect, authorize('partner', 'admin'), createTournament);
router.patch('/:id', validateIdParam(), protect, authorize('partner', 'admin'), updateTournament);
router.delete('/:id', validateIdParam(), protect, authorize('partner', 'admin'), deleteTournament);
router.post('/:id/cancel', validateIdParam(), protect, authorize('partner', 'admin'), cancelTournament);

// Knockout bracket: the draw and results
router.post('/:id/bracket', validateIdParam(), protect, authorize('partner', 'admin'), drawBracket);
router.delete('/:id/bracket', validateIdParam(), protect, authorize('partner', 'admin'), resetBracket);
router.patch('/:id/bracket/matches/:key', validateIdParam(), protect, authorize('partner', 'admin'), setMatchResult);
router.delete('/:id/bracket/matches/:key', validateIdParam(), protect, authorize('partner', 'admin'), clearMatchResult);

module.exports = router;
