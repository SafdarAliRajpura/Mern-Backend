// Minimal in-memory rate limiter (no external dependency).
// Good enough for a single Node process; use a shared store (e.g. Redis)
// if the API is ever scaled horizontally.

const createRateLimiter = ({ windowMs, max, keyFn, message }) => {
    const hits = new Map(); // key -> { count, resetAt }

    // Periodically drop expired buckets so the map cannot grow forever
    setInterval(() => {
        const now = Date.now();
        for (const [key, bucket] of hits) {
            if (bucket.resetAt <= now) hits.delete(key);
        }
    }, windowMs).unref();

    return (req, res, next) => {
        const key = keyFn(req);
        const now = Date.now();
        let bucket = hits.get(key);

        if (!bucket || bucket.resetAt <= now) {
            bucket = { count: 0, resetAt: now + windowMs };
            hits.set(key, bucket);
        }

        bucket.count += 1;

        if (bucket.count > max) {
            const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
            res.set('Retry-After', String(retryAfter));
            return res.status(429).json({ success: false, message });
        }

        next();
    };
};

// 10 login attempts per 15 minutes per IP + email combination,
// plus a looser 50/15min cap per IP to slow down credential stuffing.
const loginLimiterPerAccount = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    keyFn: (req) => `${req.ip}|${String(req.body?.email || '').toLowerCase()}`,
    message: 'Too many login attempts. Please wait 15 minutes and try again.'
});

const loginLimiterPerIp = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 50,
    keyFn: (req) => req.ip,
    message: 'Too many login attempts from this network. Please try again later.'
});

// Password reset requests: a few per email address, and a cap per network
const forgotLimiterPerIp = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 10,
    keyFn: (req) => req.ip,
    message: 'Too many reset requests from this network. Please try again later.'
});

const forgotLimiterPerEmail = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 3,
    keyFn: (req) => String(req.body?.email || '').trim().toLowerCase(),
    message: 'We already sent a few reset links to this address. Please check your inbox and try again in an hour.'
});

const resetLimiter = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 20,
    keyFn: (req) => req.ip,
    message: 'Too many attempts. Please try again later.'
});

const registerLimiter = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 20,
    keyFn: (req) => req.ip,
    message: 'Too many sign-up attempts. Please try again later.'
});

module.exports = {
    forgotLimiterPerIp,
    forgotLimiterPerEmail,
    resetLimiter, createRateLimiter, loginLimiterPerAccount, loginLimiterPerIp, registerLimiter };
