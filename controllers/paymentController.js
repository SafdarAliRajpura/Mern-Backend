const Razorpay = require('razorpay');
const crypto = require('crypto');
const Booking = require('../models/Booking');
const Venue = require('../models/Venue');
const User = require('../models/User');
const { createNotification } = require('./notificationController');
const { addXP } = require('./leaderboardController');
const { sendBookingConfirmation } = require('../utils/sendEmail');
const { quoteSlot, slotConflictQuery, PENDING_HOLD_MINUTES } = require('../utils/bookingRules');
const { isValidId } = require('../utils/validation');

// XP a player earns when an online booking is paid for and confirmed
const BOOKING_XP = 50;

// Initialize Razorpay lazily to ensure env vars are loaded
const getRazorpay = () => {
    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
        console.error('[RAZORPAY CRITICAL] Keys missing in .env!');
    }
    return new Razorpay({
        key_id: process.env.RAZORPAY_KEY_ID,
        key_secret: process.env.RAZORPAY_KEY_SECRET
    });
};

exports.getRazorpay = getRazorpay;
exports.BOOKING_XP = BOOKING_XP;

// Constant-time comparison of the Razorpay HMAC signature
const isValidSignature = (orderId, paymentId, signature) => {
    if (!orderId || !paymentId || !signature) return false;
    const expected = crypto
        .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
        .update(`${orderId}|${paymentId}`)
        .digest('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(String(signature));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

// Translate the legacy payload ({ bookingData: { turfName, date: "20 Dec 2026", timeSlot: "08:00 PM (Court A (...) - ₹x/hr) - 1h" } })
// used by older web builds and the mobile app into the canonical request shape.
const normalizeLegacyRequest = (bookingData = {}) => {
    const out = { turfName: bookingData.turfName, sport: bookingData.sport };
    const d = /^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})$/.exec(String(bookingData.date || '').trim());
    if (d && MONTHS[d[2].toLowerCase()]) {
        out.date = `${d[3]}-${String(MONTHS[d[2].toLowerCase()]).padStart(2, '0')}-${d[1].padStart(2, '0')}`;
    }
    const t = /^(\d{1,2}:\d{2}\s*[AP]M)\s*\((.+?) \(/i.exec(String(bookingData.timeSlot || ''));
    if (t) {
        out.time = t[1].toUpperCase();
        out.courtName = t[2];
    }
    return out;
};

// @route   POST /api/payments/order
// @desc    Price a slot on the server, hold it, and create a Razorpay order.
//          Body: { venueId, courtName, sport, date: 'YYYY-MM-DD', time: '08:00 PM' }
//          (legacy { bookingData: {...} } is still accepted; any client-sent amount is ignored)
// @access  Private
exports.createOrder = async (req, res) => {
    try {
        let { venueId, courtName, sport, date, time } = req.body;

        if (!venueId && req.body.bookingData) {
            const legacy = normalizeLegacyRequest(req.body.bookingData);
            ({ courtName, sport, date, time } = legacy);
            const legacyVenue = legacy.turfName ? await Venue.findOne({ name: legacy.turfName }).select('_id') : null;
            venueId = legacyVenue && legacyVenue._id;
        }

        if (!venueId || !isValidId(venueId)) {
            return res.status(400).json({ success: false, message: 'Complete booking data is required' });
        }

        const venue = await Venue.findById(venueId).select('-images');
        const quote = quoteSlot({ venue, courtName, sport, date, time });
        if (quote.error) {
            return res.status(quote.status || 400).json({ success: false, message: quote.error });
        }

        const slotKey = { turfName: quote.turfName, date: quote.date, time: quote.time, courtName: quote.court.name };

        // Let a user retry their own abandoned checkout for the same slot
        await Booking.updateMany(
            { ...slotConflictQuery(slotKey), userId: req.user._id, status: 'Pending', orderId: { $exists: true }, paymentId: { $exists: false } },
            { $set: { status: 'Expired', color: 'bg-slate-500' } }
        );

        const conflict = await Booking.findOne(slotConflictQuery(slotKey));
        if (conflict) {
            return res.status(409).json({
                success: false,
                message: conflict.status === 'Blocked'
                    ? "The venue isn't taking bookings for this slot. Please choose another time."
                    : 'This slot was just booked by another athlete. Please choose another time.'
            });
        }

        let order;
        try {
            order = await getRazorpay().orders.create({
                amount: Math.round(quote.amount * 100),
                currency: 'INR',
                receipt: `receipt_${Date.now()}`,
                notes: { venueId: String(venue._id), userId: String(req.user._id) }
            });
        } catch (rzpErr) {
            console.error('[RAZORPAY CRITICAL ERROR]:', rzpErr);
            return res.status(502).json({
                success: false,
                message: 'Payment gateway is unavailable. Please try again.',
                error: rzpErr.description || rzpErr.message
            });
        }

        const commissionRate = Number(process.env.COMMISSION_RATE) || 10;
        const adminCommission = Math.round(quote.amount * commissionRate) / 100;
        const partnerShare = quote.amount - adminCommission;

        // Pending hold, released automatically after PENDING_HOLD_MINUTES if unpaid
        const newBooking = await Booking.create({
            userId: req.user._id,
            user: `${req.user.first_name} ${req.user.last_name}`.trim(),
            turfName: quote.turfName,
            sport: quote.sport,
            date: quote.date,
            timeSlot: quote.timeSlot,
            price: String(quote.amount),
            status: 'Pending',
            orderId: order.id,
            adminCommission,
            partnerShare
        });

        res.status(200).json({
            success: true,
            order,
            bookingId: newBooking._id,
            amount: quote.amount,
            pricing: { isWeekend: quote.isWeekend, isPeak: quote.isPeak },
            holdMinutes: PENDING_HOLD_MINUTES,
            booking: {
                turfName: newBooking.turfName,
                sport: newBooking.sport,
                date: newBooking.date,
                timeSlot: newBooking.timeSlot,
                price: newBooking.price
            }
        });
    } catch (error) {
        console.error('[CRITICAL BACKEND ERROR]:', error);
        res.status(500).json({ success: false, message: 'Could not start the payment. Please try again.' });
    }
};

// @route   POST /api/payments/verify
// @desc    Verify Razorpay signature and confirm the booking that belongs to that order
// @access  Private
exports.verifyPayment = async (req, res) => {
    try {
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

        if (!isValidSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
            return res.status(400).json({ success: false, message: 'Signature verification failed.' });
        }

        // The booking is looked up by the signed order id, never by a client-supplied booking id
        const booking = await Booking.findOne({ orderId: razorpay_order_id });
        if (!booking) {
            return res.status(404).json({ success: false, message: 'No booking found for this payment.' });
        }
        if (String(booking.userId) !== String(req.user._id)) {
            return res.status(403).json({ success: false, message: 'This payment belongs to another account.' });
        }

        // Idempotent: verifying the same payment twice is fine
        if (booking.status === 'Confirmed' && booking.paymentId === razorpay_payment_id) {
            return res.status(200).json({ success: true, message: 'Payment already verified.', data: booking });
        }

        // If the hold expired before payment completed, only confirm if nobody else took the slot meanwhile
        const t = /^(\d{1,2}:\d{2}\s*[AP]M)\s*\((.+?) \(/i.exec(booking.timeSlot);
        if (t) {
            const clash = await Booking.findOne({
                ...slotConflictQuery({ turfName: booking.turfName, date: booking.date, time: t[1], courtName: t[2] }),
                _id: { $ne: booking._id },
                status: { $in: ['Confirmed', 'Completed', 'confirmed', 'completed'] }
            });
            if (clash) {
                booking.status = 'Refund Pending';
                booking.paymentId = razorpay_payment_id;
                booking.color = 'bg-orange-500';
                await booking.save();
                return res.status(409).json({
                    success: false,
                    message: 'Your payment went through, but the slot was taken after your hold expired. Our team will refund you shortly.'
                });
            }
        }

        // Confirm atomically, so if the same payment is verified twice at once only one request
        // confirms it and the player's booking XP is awarded exactly once
        const confirmed = await Booking.findOneAndUpdate(
            { _id: booking._id, status: { $nin: ['Confirmed', 'Completed'] } },
            { $set: { status: 'Confirmed', paymentId: razorpay_payment_id, color: 'bg-emerald-500' } },
            { returnDocument: 'after' }
        );
        if (!confirmed) {
            const current = await Booking.findById(booking._id);
            return res.status(200).json({ success: true, message: 'Payment already verified.', data: current });
        }

        // Reward the player for booking (check-in at the venue adds more)
        await addXP(confirmed.userId, BOOKING_XP, 'totalBookings');

        await createNotification({
            recipient: booking.userId,
            type: 'BOOKING',
            message: `Payment Verified! Your slot at ${booking.turfName} is confirmed. View your credentials in 'My Bookings'.`,
            link: '/bookings'
        });

        try {
            const user = await User.findById(booking.userId).select('email first_name last_name');
            if (user && user.email) {
                sendBookingConfirmation({
                    email: user.email,
                    name: user.first_name || booking.user || 'Athlete',
                    venueName: booking.turfName,
                    date: booking.date,
                    timeSlot: booking.timeSlot
                });
            }
        } catch (emailErr) {
            console.error('[EMAIL] Failed to send booking confirmation:', emailErr.message);
        }

        try {
            const venue = await Venue.findOne({ name: booking.turfName }).select('owner name');
            if (venue && venue.owner) {
                await createNotification({
                    recipient: venue.owner,
                    sender: booking.userId,
                    type: 'BOOKING',
                    message: `Payment Received: ${booking.user} confirmed a slot at ${venue.name}. Check your ledger.`,
                    link: '/partner/bookings'
                });
            }
        } catch (pNotifErr) {
            console.error('Partner Notification Failure in Payment Sync:', pNotifErr);
        }

        res.status(200).json({ success: true, message: 'Payment verified successfully.', data: confirmed });
    } catch (error) {
        console.error('Verify Payment Error:', error);
        res.status(500).json({ success: false, message: 'Server error during payment verification' });
    }
};

// @route   GET /api/payments/checkout/:orderId
// @desc    Host a simple HTML page for Razorpay Checkout (Smooth Mobile Integration)
// @access  Public
exports.renderCheckout = async (req, res) => {
    try {
        const { orderId } = req.params;
        console.log(`[PAYMENT GATEWAY] Initializing checkout for Order: ${orderId} | Key ID: ${process.env.RAZORPAY_KEY_ID}`);
        
        const booking = await Booking.findOne({ orderId }).populate('userId', 'email first_name last_name');
        
        if (!booking) {
            console.error(`[PAYMENT GATEWAY] Booking not found for Order ID: ${orderId}`);
            return res.status(404).send('Booking not found in tactical ledger.');
        }

        const amountPaise = parseInt(booking.price) * 100;
        console.log(`[PAYMENT GATEWAY] Injecting Key: ${process.env.RAZORPAY_KEY_ID} for amount: ${amountPaise} paise`);
        const baseUrl = req.protocol + '://' + req.get('host');

        const html = `
            <!DOCTYPE html>
            <html>
                <head>
                    <meta name="viewport" content="width=device-width, initial-scale=1.0">
                    <title>Arena Pro Checkout</title>
                    <style>
                        body { background: #070A14; color: #FFF; font-family: sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; }
                        .loader { border: 4px solid #1E293B; border-top: 4px solid #00FF00; border-radius: 50%; width: 50px; height: 50px; animation: spin 1s linear infinite; }
                        @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
                        h2 { margin-top: 25px; font-weight: 900; letter-spacing: 1px; color: #00FF00; font-size: 16px; text-align: center; }
                        p { color: #94A3B8; font-size: 12px; text-align: center; margin-top: 10px; }
                        .error-card { background: #131C31; border: 1px solid #FF4444; padding: 25px; border-radius: 20px; width: 100%; text-align: center; }
                        .retry-btn { background: #00FF00; color: #000; border: none; padding: 12px 25px; border-radius: 12px; font-weight: 900; margin-top: 20px; width: 100%; }
                    </style>
                </head>
                <body>
                    <div id="loading-zone">
                        <div class="loader" style="margin: 0 auto;"></div>
                        <h2>SECURING MATCH GATEWAY...</h2>
                        <p>Preparing tactical checkout for ${String(booking.turfName).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))}</p>
                    </div>

                    <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
                    <script>
                        function showError(msg) {
                            document.getElementById('loading-zone').innerHTML = 
                                "<div class='error-card'>" +
                                "<h2 style='color: #FF4444; margin-top: 0;'>PAYMENT BREACH</h2>" +
                                "<p>" + msg + "</p>" +
                                "<button class='retry-btn' onclick='location.reload()'>RETRY DEPLOYMENT</button>" +
                                "</div>";
                        }

                        try {
                            var options = {
                                "key": "${String(process.env.RAZORPAY_KEY_ID).trim()}",
                                "amount": "${amountPaise}",
                                "currency": "INR",
                                "order_id": ${JSON.stringify(orderId)},
                                "name": "Arena Pro",
                                "description": ${JSON.stringify("Booking: " + booking.turfName)},
                                "callback_url": "${baseUrl}/api/payments/callback?bookingId=${booking._id}",
                                "redirect": true,
                                "prefill": {
                                    "name": ${JSON.stringify(booking.user)},
                                    "email": ${JSON.stringify(booking.userId?.email || '')},
                                    "contact": "9999999999"
                                },
                                "theme": { "color": "#00FF00" },
                                "modal": {
                                    "ondismiss": function(){
                                        window.location.href = "footballturf://payment-cancel";
                                    }
                                }
                            };
                            var rzp1 = new Razorpay(options);
                            rzp1.on('payment.failed', function (response){
                                showError(response.error.description || response.error.reason || "The payment could not be processed by the bank.");
                            });
                            rzp1.open();
                        } catch (err) {
                            showError("Gateway Initialization Failed: " + err.message);
                        }
                    </script>
                </body>
            </html>
        `;
        res.send(html);
    } catch (error) {
        console.error("Render Checkout Error:", error);
        res.status(500).send('Tactical Error: Failed to launch financial gateway.');
    }
};

// @route   POST /api/payments/callback
// @desc    Handle Razorpay full-page redirect to avoid WebView popup blockers
// @access  Public
exports.paymentCallback = async (req, res) => {
    try {
        console.log(`[PAYMENT GATEWAY] Received secure callback from Bank via Razorpay.`);
        const { razorpay_payment_id, razorpay_order_id, razorpay_signature } = req.body;
        const bookingId = req.query.bookingId;

        if (!razorpay_payment_id || !razorpay_order_id || !razorpay_signature) {
            console.error('[PAYMENT GATEWAY] Missing signature parameters in callback!');
            return res.redirect('footballturf://payment-cancel');
        }

        // Bridge back into the React Native WebView deep link interceptor!
        const deepLink = `footballturf://payment-success?razorpay_payment_id=${razorpay_payment_id}&razorpay_order_id=${razorpay_order_id}&razorpay_signature=${razorpay_signature}&bookingId=${bookingId}`;
        res.redirect(deepLink);
    } catch (error) {
        console.error("Callback Processing Error:", error);
        res.redirect('footballturf://payment-cancel');
    }
};
