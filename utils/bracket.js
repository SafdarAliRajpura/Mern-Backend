// Single-elimination (knockout) brackets.
//
// Teams are seeded 1..T. The bracket size is the next power of two; the missing seats are byes,
// and because seed k meets seed (size + 1 - k) in round one, byes always go to the top seeds.
// Matches are keyed "r<round>m<slot>": the winner of slot s goes to slot floor(s/2) of the next
// round, as the home side when s is even and the away side when s is odd.

const MAX_TEAMS = 64;

const nextPow2 = (n) => 2 ** Math.ceil(Math.log2(Math.max(2, n)));

/** Seed numbers in bracket order, e.g. 8 -> [1, 8, 4, 5, 2, 7, 3, 6]. */
const seedPositions = (size) => {
    let order = [1, 2];
    while (order.length < size) {
        const n = order.length * 2;
        order = order.flatMap((s) => [s, n + 1 - s]);
    }
    return order;
};

const roundName = (round, rounds) => {
    const teams = 2 ** (rounds - round + 1);
    return { 2: 'Final', 4: 'Semi-finals', 8: 'Quarter-finals' }[teams] || `Round of ${teams}`;
};

const keyOf = (round, slot) => `r${round}m${slot}`;
const plain = (team) => (team ? { regId: team.regId, name: team.name, seed: team.seed } : null);
const findMatch = (bracket, key) => bracket.matches.find((m) => m.key === key);
const sideTeam = (match, side) => (side === 'home' ? match.home : match.away);

/** Where the winner of a match goes next, or null after the final. */
const nextSpot = (bracket, match) => {
    if (match.round >= bracket.rounds) return null;
    return { key: keyOf(match.round + 1, Math.floor(match.slot / 2)), side: match.slot % 2 === 0 ? 'home' : 'away' };
};

const placeWinner = (bracket, match) => {
    const winner = match.winner ? plain(sideTeam(match, match.winner)) : null;
    const spot = nextSpot(bracket, match);
    if (!spot) {
        bracket.champion = winner;
        bracket.completedAt = winner ? new Date() : null;
        return;
    }
    const next = findMatch(bracket, spot.key);
    next[spot.side] = winner;
};

/**
 * A new bracket from teams in seed order: [{ regId, name }, ...] (index 0 is seed 1).
 * Byes are settled straight away, so their teams already sit in round two.
 */
const buildBracket = (teams, seeding) => {
    const seeded = teams.map((t, i) => ({ regId: t.regId, name: t.name, seed: i + 1 }));
    const size = nextPow2(seeded.length);
    const rounds = Math.log2(size);
    const bySeed = (s) => seeded[s - 1] || null;
    const positions = seedPositions(size);

    const matches = [];
    for (let round = 1; round <= rounds; round++) {
        const count = size / 2 ** round;
        for (let slot = 0; slot < count; slot++) {
            matches.push({
                key: keyOf(round, slot), round, slot,
                home: round === 1 ? bySeed(positions[2 * slot]) : null,
                away: round === 1 ? bySeed(positions[2 * slot + 1]) : null,
                homeScore: null, awayScore: null, winner: null, bye: false, playedAt: null
            });
        }
    }

    const bracket = { size, rounds, seeding, createdAt: new Date(), teams: seeded, matches, champion: null, completedAt: null };
    matches.filter((m) => m.round === 1 && (!m.home || !m.away)).forEach((m) => {
        m.bye = true;
        m.winner = m.home ? 'home' : m.away ? 'away' : null;
        if (m.winner) placeWinner(bracket, m);
    });
    return bracket;
};

/** Has this match been decided on the pitch (not a bye)? */
const isPlayed = (m) => Boolean(m && m.winner && !m.bye);
const playedCount = (bracket) => (bracket && bracket.matches ? bracket.matches.filter(isPlayed).length : 0);

const nextIsPlayed = (bracket, match) => {
    const spot = nextSpot(bracket, match);
    return spot ? isPlayed(findMatch(bracket, spot.key)) : false;
};

const toScore = (v) => {
    if (v === '' || v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 999 ? n : NaN;
};

/**
 * Records (or corrects) a result. A tie needs `winner` ("home"/"away"), e.g. decided on penalties.
 * Returns { error } or { match, champion }.
 */
const setResult = (bracket, key, { homeScore, awayScore, winner }) => {
    const match = findMatch(bracket, key);
    if (!match) return { error: 'That match is not in this bracket.' };
    if (match.bye) return { error: 'This team went through on a bye; there is no match to score.' };
    if (!match.home || !match.away) return { error: 'Both teams for this match are not known yet.' };

    const hs = toScore(homeScore);
    const as = toScore(awayScore);
    if (Number.isNaN(hs) || Number.isNaN(as) || hs === null || as === null) {
        return { error: 'Enter both scores as whole numbers (0 or more).' };
    }
    let side;
    if (hs > as) side = 'home';
    else if (as > hs) side = 'away';
    else if (winner === 'home' || winner === 'away') side = winner;
    else return { error: 'The scores are level. Pick who went through (for example on penalties).' };

    if (match.winner && match.winner !== side && nextIsPlayed(bracket, match)) {
        return { error: `${sideTeam(match, match.winner).name} has already played their next match. Clear that result first.` };
    }

    match.homeScore = hs;
    match.awayScore = as;
    match.winner = side;
    match.playedAt = new Date();
    placeWinner(bracket, match);
    return { match, champion: bracket.champion };
};

/** Removes a result, taking the winner back out of the next round. */
const clearResult = (bracket, key) => {
    const match = findMatch(bracket, key);
    if (!match) return { error: 'That match is not in this bracket.' };
    if (match.bye) return { error: 'Byes cannot be cleared. Redo the draw instead.' };
    if (!match.winner) return { error: 'This match has no result yet.' };
    if (nextIsPlayed(bracket, match)) {
        return { error: `${sideTeam(match, match.winner).name} has already played their next match. Clear that result first.` };
    }
    match.homeScore = null;
    match.awayScore = null;
    match.winner = null;
    match.playedAt = null;
    placeWinner(bracket, match);
    return { match };
};

module.exports = {
    MAX_TEAMS, nextPow2, seedPositions, roundName, buildBracket, setResult, clearResult, isPlayed, playedCount, findMatch
};
