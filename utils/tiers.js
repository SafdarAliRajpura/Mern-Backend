// Skill tiers by XP. The single source of truth for the API; the web client mirrors these
// thresholds in src/features/profile/tiers.js. A player is in a tier once their XP reaches `from`.
const TIERS = [
    { name: 'Rookie', from: 0 },
    { name: 'Amateur', from: 100 },
    { name: 'Semi-Pro', from: 500 },
    { name: 'Pro', from: 1000 },
    { name: 'Elite', from: 2500 },
    { name: 'Legend', from: 5000 }
];

const tierFor = (xp = 0) => {
    const value = Number(xp) || 0;
    for (let i = TIERS.length - 1; i >= 0; i -= 1) {
        if (value >= TIERS[i].from) return TIERS[i].name;
    }
    return TIERS[0].name;
};

// The same rule as an aggregation expression, so a database update can set the tier atomically
const tierExpression = (xpField = '$xp') => ({
    $switch: {
        branches: TIERS.slice(1).reverse().map((t) => ({ case: { $gte: [xpField, t.from] }, then: t.name })),
        default: TIERS[0].name
    }
});

module.exports = { TIERS, tierFor, tierExpression };
