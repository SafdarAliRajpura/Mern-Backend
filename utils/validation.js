const mongoose = require('mongoose');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id) && String(new mongoose.Types.ObjectId(id)) === String(id);

// Express param guard: responds 400 for malformed ObjectIds instead of a 500 CastError
const validateIdParam = (paramName = 'id') => (req, res, next) => {
    if (!isValidId(req.params[paramName])) {
        return res.status(400).json({ success: false, message: 'Invalid ID format' });
    }
    next();
};

// Copy only whitelisted keys that are actually present on the source object
const pick = (source, keys) => {
    const out = {};
    for (const key of keys) {
        if (source && Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined) {
            out[key] = source[key];
        }
    }
    return out;
};

const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = { isValidId, validateIdParam, pick, escapeRegex };
