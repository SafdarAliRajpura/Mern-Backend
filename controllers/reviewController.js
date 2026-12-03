const Review = require('../models/Review');
const Venue = require('../models/Venue');
const { exposeImage } = require('../utils/media');
const { isValidId } = require('../utils/validation');
const { addXP } = require('./leaderboardController');

// @route   POST /api/reviews
// @desc    Add a review to a venue
exports.addReview = async (req, res) => {
    try {
        const { venueId, comment } = req.body;
        const rating = Number(req.body.rating);

        if (!isValidId(venueId)) return res.status(400).json({ success: false, message: 'Invalid venue' });
        // Ratings outside 1-5 would skew the venue average
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
            return res.status(400).json({ success: false, message: 'Rating must be a whole number from 1 to 5' });
        }
        if (!String(comment || '').trim()) return res.status(400).json({ success: false, message: 'Please write a short review' });

        // Ensure venue exists
        const venue = await Venue.findById(venueId).select('_id');
        if (!venue) return res.status(404).json({ success: false, message: 'Venue not found' });

        const review = await Review.create({
            venueId,
            userId: req.user.id,
            // Display name comes from the account, not from the request body
            user: req.user.first_name || 'Athlete',
            rating,
            comment: String(comment).trim().slice(0, 1000)
        });

        // Autoupdate Venue Average Rating
        const allReviews = await Review.find({ venueId });
        const avg = allReviews.reduce((acc, r) => acc + r.rating, 0) / allReviews.length;
        await Venue.findByIdAndUpdate(venueId, { rating: avg.toFixed(1) }, { returnDocument: 'after' });

        // Reward for adding a review
        if (req.user) {
            await addXP(req.user.id, 20);
        }

        res.status(201).json({ success: true, data: review });
    } catch (error) {
        console.error("Add Review Error:", error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   GET /api/reviews/:venueId
// @desc    Get all reviews for a specific venue
exports.getReviewsByVenue = async (req, res) => {
    try {
        const reviews = await Review.find({ venueId: req.params.venueId }).sort({ createdAt: -1 });
        
        // Optional Bonus: Calculate total average right here dynamically for the frontend
        let avgRating = 0;
        if (reviews.length > 0) {
            const sum = reviews.reduce((acc, curr) => acc + curr.rating, 0);
            avgRating = (sum / reviews.length).toFixed(1);
        }

        res.status(200).json({ success: true, data: reviews, meta: { totalCount: reviews.length, averageRating: avgRating } });
    } catch (error) {
        console.error("Get Reviews Error:", error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @route   GET /api/reviews/highlights
// @desc    Get top rated reviews across the platform
exports.getEliteReviews = async (req, res) => {
    try {
        const reviews = await Review.find({ rating: { $gte: 4 } })
            .sort({ createdAt: -1 })
            .limit(10)
            .populate('venueId', 'name location image')
            .populate('userId', 'user_profile first_name last_name');
        // Venue images are served by URL instead of inlining multi-MB base64 data
        const data = reviews.map(rv => {
            const obj = rv.toObject();
            if (obj.venueId && obj.venueId.image) {
                obj.venueId.image = exposeImage(req, obj.venueId.image, `venues/${obj.venueId._id}/image`);
            }
            return obj;
        });
        res.status(200).json({ success: true, data });
    } catch (error) {
        console.error("Get Elite Reviews Error:", error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};
