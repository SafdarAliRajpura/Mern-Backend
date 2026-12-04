const Venue = require('../models/Venue');
const { notifyAdmins } = require('./notificationController');
const { pick, escapeRegex } = require('../utils/validation');
const { exposeImage, imageUrl, isDataUri, defaultVenueImage, sendStoredImage } = require('../utils/media');

// Venue status lifecycle:
//   Pending -> (admin approves) -> Active <-> Closed (partner toggles)
//   Any     -> (admin)          -> Banned
const PARTNER_TOGGLE_STATUSES = ['Active', 'Closed'];
const ADMIN_STATUSES = ['Pending', 'Active', 'Closed', 'Banned'];

// Fields a partner/admin may edit. owner, rating, distance and timestamps are never client-editable.
const EDITABLE_FIELDS = [
    'name', 'description', 'location', 'price', 'weekendPrice', 'peakHourPrice',
    'image', 'images', 'amenities', 'sports', 'slots', 'courts', 'coordinates'
];

const PUBLIC_OWNER_FIELDS = 'first_name last_name user_profile';

const isAdmin = (user) => user && String(user.role).toLowerCase() === 'admin';

// Swap heavy base64 images for small URLs that stream them
const serializeVenue = (req, venueDoc) => {
    const v = venueDoc.toObject ? venueDoc.toObject() : { ...venueDoc };
    const id = String(v._id);
    v.image = v.image ? exposeImage(req, v.image, `venues/${id}/image`, v.updatedAt) : defaultVenueImage(req);
    if (v.owner && typeof v.owner === 'object' && v.owner.user_profile) {
        v.owner.user_profile = exposeImage(req, v.owner.user_profile, `users/${v.owner._id}/avatar`);
    }
    if (Array.isArray(v.images)) {
        v.images = v.images.map((img, i) => exposeImage(req, img, `venues/${id}/images/${i}`, v.updatedAt));
    }
    return v;
};

// When a client echoes back image URLs we generated, map them back to the stored data
const resolveIncomingImages = (venue, incoming) => {
    const id = String(venue._id);
    const galleryRe = new RegExp(`/api/venues/${id}/images/(\\d+)`);
    const primaryRe = new RegExp(`/api/venues/${id}/image(\\?|$)`);
    const resolveOne = (val) => {
        if (typeof val !== 'string') return val;
        const g = val.match(galleryRe);
        if (g) return (venue.images || [])[Number(g[1])];
        if (primaryRe.test(val)) return venue.image;
        return val;
    };
    const out = {};
    if (incoming.images !== undefined) {
        out.images = (Array.isArray(incoming.images) ? incoming.images : []).map(resolveOne).filter(Boolean);
    }
    if (incoming.image !== undefined) {
        out.image = resolveOne(incoming.image);
    }
    return out;
};

// Bookings and tournaments refer to a venue by its name, so names must be unique (ignoring case)
const nameTaken = async (name, exceptId) => {
    const clean = String(name || '').trim();
    if (!clean) return false;
    const q = { name: { $regex: new RegExp(`^\\s*${escapeRegex(clean)}\\s*$`, 'i') } };
    if (exceptId) q._id = { $ne: exceptId };
    return Boolean(await Venue.exists(q));
};

// Photos are stored inside the venue document, which MongoDB caps at 16MB.
// Keep well under that so the rest of the venue always fits.
const MAX_PHOTOS = 12;
const MAX_PHOTO_BYTES = 14 * 1024 * 1024;
const storedLength = (img) => (typeof img === 'string' && isDataUri(img) ? img.length : 0);

// existing: the saved venue when updating, so photos that aren't being changed still count
const photoSizeError = (data, existing) => {
    const images = data.images !== undefined ? data.images : (existing ? existing.images : []);
    const image = data.image !== undefined ? data.image : (existing ? existing.image : undefined);
    const list = Array.isArray(images) ? images : [];
    if (list.length > MAX_PHOTOS) return `You can add up to ${MAX_PHOTOS} photos. Please remove a few and try again.`;
    // The cover photo is saved separately from the gallery, so it counts again
    const total = list.reduce((sum, img) => sum + storedLength(img), 0) + storedLength(image);
    if (total > MAX_PHOTO_BYTES) return 'Your photos are too large together. Please use fewer or smaller photos and try again.';
    return null;
};

const validateVenuePayload = (data) => {
    if (data.price !== undefined && !(Number(data.price) > 0)) return 'Price must be a positive number';
    for (const key of ['weekendPrice', 'peakHourPrice']) {
        if (data[key] !== undefined && data[key] !== null && data[key] !== '' && !(Number(data[key]) >= 0)) {
            return `${key} must be a non-negative number`;
        }
    }
    if (data.courts !== undefined) {
        if (!Array.isArray(data.courts)) return 'Courts must be a list';
        for (const c of data.courts) {
            if (!c || !String(c.name || '').trim() || !(Number(c.price) > 0)) return 'Every court needs a name and a positive price';
        }
    }
    for (const img of [data.image, ...(Array.isArray(data.images) ? data.images : [])]) {
        if (img && typeof img === 'string' && isDataUri(img) && !/^data:image\//i.test(img)) return 'Only image uploads are allowed';
    }
    return null;
};

// @route   GET /api/venues
// @desc    Get venues. Public: active venues only. ?owner=<id>: that owner's venues. ?all=true (admin): everything.
// @access  Public (optional auth)
exports.getVenues = async (req, res) => {
    try {
        const query = {};
        const { owner, search, sport, all } = req.query;

        if (owner) {
            query.owner = owner;
        } else if (!(all === 'true' && isAdmin(req.user))) {
            query.status = { $regex: /^active$/i };
        }

        if (search) {
            const rx = new RegExp(escapeRegex(search), 'i');
            query.$or = [{ name: rx }, { location: rx }];
        }

        if (sport && sport !== 'All') {
            query.sports = { $in: [new RegExp(`^${escapeRegex(sport)}$`, 'i')] };
        }

        // Public lists skip the gallery/slots; an owner's own list keeps them because
        // the partner edit form round-trips them (images go out as small URLs either way).
        const venues = await Venue.find(query)
            .select(owner ? '' : '-images -slots')
            .populate('owner', PUBLIC_OWNER_FIELDS)
            .sort({ rating: -1, createdAt: -1 });

        res.status(200).json({ success: true, count: venues.length, data: venues.map(v => serializeVenue(req, v)) });
    } catch (error) {
        console.error('Get Venues Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   GET /api/venues/:id
// @access  Public
exports.getVenue = async (req, res) => {
    try {
        const venue = await Venue.findById(req.params.id).populate('owner', PUBLIC_OWNER_FIELDS);
        if (!venue) {
            return res.status(404).json({ success: false, message: 'Venue not found' });
        }
        res.status(200).json({ success: true, data: serializeVenue(req, venue) });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   GET /api/venues/:id/image  and  /api/venues/:id/images/:index
// @access  Public
exports.getVenueImage = async (req, res) => {
    try {
        const venue = await Venue.findById(req.params.id).select('image images');
        if (!venue) return res.status(404).json({ success: false, message: 'Venue not found' });
        const value = req.params.index !== undefined ? (venue.images || [])[Number(req.params.index)] : venue.image;
        return sendStoredImage(req, res, value, defaultVenueImage(req));
    } catch (error) {
        console.error('Venue image error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   POST /api/venues
// @access  Partner/Admin
exports.createVenue = async (req, res) => {
    try {
        const data = pick(req.body, EDITABLE_FIELDS);
        const validationError = validateVenuePayload(data) || photoSizeError(data);
        if (validationError) return res.status(400).json({ success: false, message: validationError });

        if (typeof data.name === 'string') data.name = data.name.trim();
        if (await nameTaken(data.name)) {
            return res.status(400).json({ success: false, message: `A venue called "${data.name}" already exists. Please choose a different name.` });
        }

        data.owner = req.user.id;
        // Partner listings go live only after an admin reviews them
        data.status = isAdmin(req.user) ? 'Active' : 'Pending';
        if (!data.image && Array.isArray(data.images) && data.images.length) data.image = data.images[0];

        const venue = await Venue.create(data);

        notifyAdmins({
            type: 'SYSTEM',
            message: `New Arena awaiting approval: ${venue.name} in ${venue.location}`,
            link: '/admin/venues'
        });

        res.status(201).json({ success: true, data: serializeVenue(req, venue) });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   PATCH /api/venues/:id
// @desc    Update venue details or status
// @access  Partner (own venues only) / Admin
exports.updateVenueStatus = async (req, res) => {
    try {
        const venue = await Venue.findById(req.params.id);
        if (!venue) {
            return res.status(404).json({ success: false, message: 'Venue not found' });
        }

        const admin = isAdmin(req.user);
        if (!admin && String(venue.owner) !== String(req.user.id)) {
            return res.status(403).json({ success: false, message: 'You can only manage your own venues' });
        }

        const updates = pick(req.body, EDITABLE_FIELDS);
        Object.assign(updates, resolveIncomingImages(venue, req.body));

        if (req.body.status !== undefined) {
            const status = String(req.body.status);
            if (admin) {
                if (!ADMIN_STATUSES.includes(status)) {
                    return res.status(400).json({ success: false, message: `Status must be one of ${ADMIN_STATUSES.join(', ')}` });
                }
            } else {
                if (!PARTNER_TOGGLE_STATUSES.includes(status)) {
                    return res.status(400).json({ success: false, message: 'Partners can only open or close a venue' });
                }
                if (!PARTNER_TOGGLE_STATUSES.includes(venue.status)) {
                    const reason = venue.status === 'Banned' ? 'This venue has been suspended by the admin.' : 'This venue is still awaiting admin approval.';
                    return res.status(403).json({ success: false, message: reason });
                }
            }
            updates.status = status;
        }

        const validationError = validateVenuePayload(updates) || photoSizeError(updates, venue);
        if (validationError) return res.status(400).json({ success: false, message: validationError });

        const oldName = venue.name;
        if (typeof updates.name === 'string') updates.name = updates.name.trim();
        const renamed = typeof updates.name === 'string' && updates.name && updates.name !== oldName;
        if (renamed && await nameTaken(updates.name, venue._id)) {
            return res.status(400).json({ success: false, message: `A venue called "${updates.name}" already exists. Please choose a different name.` });
        }

        venue.set(updates);
        await venue.save();

        // Bookings and tournaments point at the venue by name: carry them over to the new name
        if (renamed) {
            const Booking = require('../models/Booking');
            const Tournament = require('../models/Tournament');
            const [b, t] = await Promise.all([
                Booking.updateMany({ turfName: oldName }, { $set: { turfName: venue.name } }),
                Tournament.updateMany({ owner: venue.owner, location: oldName }, { $set: { location: venue.name } })
            ]);
            console.log(`[VENUE] Renamed "${oldName}" -> "${venue.name}": ${b.modifiedCount} bookings, ${t.modifiedCount} tournaments moved`);
        }

        res.status(200).json({ success: true, data: serializeVenue(req, venue) });
    } catch (error) {
        console.error('Error updating venue', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   GET /api/venues/categories
// @desc    Get dynamic sport categories with counts
// @access  Public
exports.getSportCategories = async (req, res) => {
    try {
        const categories = await Venue.aggregate([
            { $match: { status: { $regex: /^active$/i } } },
            { $unwind: '$sports' },
            { $group: {
                _id: '$sports',
                count: { $sum: 1 },
                venueId: { $first: '$_id' },
                hasImage: { $first: { $cond: [{ $ifNull: ['$image', false] }, true, false] } },
                imageIsData: { $first: { $eq: [{ $substrCP: [{ $ifNull: ['$image', ''] }, 0, 5] }, 'data:'] } },
                imageUrl: { $first: { $cond: [{ $eq: [{ $substrCP: [{ $ifNull: ['$image', ''] }, 0, 5] }, 'data:'] }, null, '$image'] } },
                updatedAt: { $first: '$updatedAt' }
            }},
            { $sort: { count: -1 } },
            { $limit: 6 }
        ]);

        const enhanced = categories.map(c => ({
            title: c._id,
            count: c.count,
            image: c.imageIsData
                ? imageUrl(req, `venues/${c.venueId}/image`, c.updatedAt)
                : (c.hasImage ? c.imageUrl : null),
            desc: `Experience premium ${String(c._id).toLowerCase()} facilities across ${c.count} verified arenas.`
        }));

        res.status(200).json({ success: true, data: enhanced });
    } catch (error) {
        console.error('Category Aggregation Error:', error);

        const fallbacks = [
            { title: 'Football', count: 12, desc: 'FIFA-grade floodlights and premium grass.', image: null },
            { title: 'Cricket', count: 8, desc: 'Pro-level bowling machines and practice nets.', image: null },
            { title: 'Badminton', count: 5, desc: 'Indoor wooden courts with climate control.', image: null }
        ];

        res.status(200).json({ success: true, data: fallbacks, isFallback: true });
    }
};

exports.serializeVenue = serializeVenue;
