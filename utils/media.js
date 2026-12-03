// Helpers for images that are stored in MongoDB as base64 data URIs.
// Instead of shipping multi-megabyte data URIs inside every JSON list response,
// API responses expose small URLs that stream the decoded image (cacheable by the browser).

const DATA_URI_RE = /^data:([^;,]+)?(;base64)?,/i;

const isDataUri = (value) => typeof value === 'string' && DATA_URI_RE.test(value);

const publicOrigin = (req) => `${req.protocol}://${req.get('host')}`;

// Build a cache-busting URL to an image endpoint, e.g. /api/venues/:id/image
const imageUrl = (req, path, version) => {
    const v = version ? `?v=${new Date(version).getTime()}` : '';
    return `${publicOrigin(req)}/api/${path}${v}`;
};

// Replace a data URI with an endpoint URL; leave normal URLs untouched
const exposeImage = (req, value, path, version) => (isDataUri(value) ? imageUrl(req, path, version) : value);

const DEFAULT_VENUE_IMAGE_PATH = '/uploads/venue_default.jpg';
const defaultVenueImage = (req) => `${publicOrigin(req)}${DEFAULT_VENUE_IMAGE_PATH}`;

// Stream a stored image value. Data URIs are decoded; URLs are redirected to.
const sendStoredImage = (req, res, value, fallbackUrl) => {
    if (!value) {
        if (fallbackUrl) return res.redirect(fallbackUrl);
        return res.status(404).json({ success: false, message: 'Image not found' });
    }
    if (!isDataUri(value)) {
        return res.redirect(value);
    }
    const commaIdx = value.indexOf(',');
    const meta = value.substring(5, commaIdx); // e.g. "image/png;base64"
    const mime = meta.split(';')[0] || 'application/octet-stream';
    if (!/^image\//i.test(mime)) {
        return res.status(415).json({ success: false, message: 'Unsupported media type' });
    }
    const payload = value.substring(commaIdx + 1);
    const buffer = /;base64/i.test(meta) ? Buffer.from(payload, 'base64') : Buffer.from(decodeURIComponent(payload));
    res.set('Content-Type', mime);
    res.set('Cache-Control', 'public, max-age=86400');
    res.set('X-Content-Type-Options', 'nosniff');
    // Uploaded SVGs could carry scripts; never let them execute on the API origin
    res.set('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    return res.send(buffer);
};

module.exports = { isDataUri, exposeImage, imageUrl, defaultVenueImage, sendStoredImage, publicOrigin, DEFAULT_VENUE_IMAGE_PATH };
