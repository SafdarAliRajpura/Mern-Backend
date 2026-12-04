const Booking = require('../models/Booking');
const User = require('../models/User');
const Venue = require('../models/Venue');
const { serializeVenue } = require('./venueController');
const Tournament = require('../models/Tournament');
const TournamentRegistration = require('../models/TournamentRegistration');
const { bookingSlotStart, isNoShow, bookingMoney, isActiveBooking, COMMISSION_RATE, venueSlots, venueCourts } = require('../utils/bookingRules');

const DAY = 24 * 60 * 60 * 1000;
const PERF_COLORS = ['#a855f7', '#39ff14', '#00f3ff', '#ff00ff', '#facc15'];
const moneyOf = bookingMoney;
const isActive = isActiveBooking;

// @desc    Get dashboard metrics for Partner/Admin
// @route   GET /api/analytics/dashboard
// @access  Private (Partner/Admin)
// Every date here is the day the game is played (not the day it was booked).
const getDashboardMetrics = async (req, res) => {
    try {
        const role = String(req.user.role || '').toLowerCase();
        const admin = role === 'admin';
        const now = Date.now();

        const venues = await Venue.find(admin ? {} : { owner: req.user.id }).select('name slots courts sports price').lean();
        const venueNames = venues.map((v) => v.name);
        const bookingsQuery = admin ? {} : { turfName: { $in: venueNames } };
        const bookings = await Booking.find(bookingsQuery)
            .select('turfName user userId date timeSlot price status orderId paymentId adminCommission partnerShare refundAmount isCheckedIn createdAt')
            .lean();

        // Slot-hours a day across every court of every venue
        const dailyCapacity = venues.reduce((sum, v) => sum + venueSlots(v).length * venueCourts(v).length, 0);

        const rows = bookings.map((b) => {
            const start = bookingSlotStart(b);
            return { b, at: (start || new Date(b.createdAt)).getTime(), money: moneyOf(b), active: isActive(b), noShow: isNoShow(b, now) };
        });

        const inRange = (from, to) => rows.filter((r) => r.at >= from && r.at < to);
        const periodStats = (list) => {
            const played = list.filter((r) => r.active);
            return {
                gross: list.reduce((s, r) => s + r.money.gross, 0),
                net: list.reduce((s, r) => s + r.money.net, 0),
                bookings: played.length,
                players: new Set(played.map((r) => String(r.b.userId || r.b.user))).size,
                occupancy: dailyCapacity > 0 ? Math.min(100, (played.length / (dailyCapacity * 30)) * 100) : 0,
                noShows: list.filter((r) => r.noShow).length
            };
        };
        const current = periodStats(inRange(now - 30 * DAY, now));
        const previous = periodStats(inRange(now - 60 * DAY, now - 30 * DAY));

        const calcTrend = (curr, prev) => {
            if (!prev) return curr > 0 ? 100 : 0;
            return parseFloat((((curr - prev) / prev) * 100).toFixed(1));
        };

        // All-time totals
        const active = rows.filter((r) => r.active);
        const totalRevenue = rows.reduce((s, r) => s + r.money.gross, 0);
        const netEarnings = rows.reduce((s, r) => s + r.money.net, 0);
        const platformEarnings = rows.reduce((s, r) => s + r.money.platform, 0);

        // Players: everyone who booked, plus everyone in a confirmed tournament team
        const tournaments = await Tournament.find(admin ? {} : { owner: req.user.id }).select('_id').lean();
        const regs = await TournamentRegistration.find({ tournamentId: { $in: tournaments.map((t) => t._id) }, status: 'Confirmed' })
            .select('userId players').lean();
        const activePlayers = new Set([
            ...active.map((r) => String(r.b.userId || r.b.user)),
            ...regs.map((r) => String(r.userId)),
            ...regs.flatMap((r) => r.players || [])
        ]).size;

        // Last 12 months, by play date
        const today = new Date(now);
        const chartData = [];
        for (let i = 11; i >= 0; i--) {
            const start = new Date(today.getFullYear(), today.getMonth() - i, 1).getTime();
            const end = new Date(today.getFullYear(), today.getMonth() - i + 1, 1).getTime();
            const list = inRange(start, end);
            chartData.push({
                month: new Date(start).toLocaleString('en-IN', { month: 'short' }),
                revenue: Math.round(list.reduce((s, r) => s + r.money.gross, 0)),
                net: Math.round(list.reduce((s, r) => s + r.money.net, 0))
            });
        }

        // Last 7 days including today, by play date
        const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
        const last7Days = [];
        for (let i = 6; i >= 0; i--) {
            const start = midnight - i * DAY;
            const list = inRange(start, start + DAY);
            last7Days.push({
                name: new Date(start).toLocaleDateString('en-IN', { weekday: 'short' }),
                revenue: Math.round(list.reduce((s, r) => s + r.money.gross, 0)),
                net: Math.round(list.reduce((s, r) => s + r.money.net, 0)),
                bookings: list.filter((r) => r.active).length
            });
        }

        // Per venue, all time
        const byVenue = {};
        rows.forEach((r) => {
            const name = r.b.turfName || 'Unnamed venue';
            byVenue[name] = byVenue[name] || { name, value: 0, net: 0, count: 0 };
            byVenue[name].value += r.money.gross;
            byVenue[name].net += r.money.net;
            if (r.active) byVenue[name].count += 1;
        });
        const turfPerformance = Object.values(byVenue)
            .filter((v) => v.count > 0 || v.value > 0)
            .sort((a, b) => b.value - a.value)
            .slice(0, 5)
            .map((v, i) => ({ ...v, value: Math.round(v.value), net: Math.round(v.net), color: PERF_COLORS[i % PERF_COLORS.length] }));

        // Today at a glance
        const todayRows = inRange(midnight, midnight + DAY).filter((r) => r.active || r.noShow);
        const todayStats = {
            bookings: todayRows.length,
            checkedIn: todayRows.filter((r) => r.b.isCheckedIn).length,
            upcoming: todayRows.filter((r) => r.at > now && !r.b.isCheckedIn).length,
            net: Math.round(todayRows.reduce((s, r) => s + r.money.net, 0))
        };

        const recentBookings = await Booking.find({ ...bookingsQuery, status: { $ne: 'Blocked' } })
            .populate('userId', 'first_name last_name user_profile')
            .sort({ createdAt: -1 })
            .limit(5)
            .lean();

        res.status(200).json({
            success: true,
            data: {
                totalBookings: active.length,
                totalRevenue: Math.round(totalRevenue),
                netEarnings: Math.round(netEarnings),
                platformEarnings: Math.round(platformEarnings),
                commissionRate: Math.round(COMMISSION_RATE() * 100),
                activePlayers,
                totalUsers: admin ? await User.countDocuments({ role: { $ne: 'partner' } }) : undefined,
                avgBookingValue: active.length ? Math.round(totalRevenue / active.length) : 0,
                occupancyPercentage: `${Math.round(current.occupancy)}%`,
                last30Days: {
                    revenue: Math.round(current.gross),
                    net: Math.round(current.net),
                    bookings: current.bookings,
                    players: current.players,
                    noShows: current.noShows
                },
                trends: {
                    revenue: calcTrend(current.gross, previous.gross),
                    net: calcTrend(current.net, previous.net),
                    bookings: calcTrend(current.bookings, previous.bookings),
                    players: calcTrend(current.players, previous.players),
                    occupancy: calcTrend(current.occupancy, previous.occupancy)
                },
                today: todayStats,
                chartData,
                last7Days,
                turfPerformance,
                recentBookings: recentBookings.map((b) => ({ ...b, noShow: isNoShow(b, now), venueShare: Math.round(moneyOf(b).net) })),
                systemStatus: 'Optimal'
            }
        });
    } catch (error) {
        console.error('Analytics Error:', error);
        res.status(500).json({ success: false, message: 'Server Error' });
    }
};

// @desc    Get public platform statistics
// @route   GET /api/analytics/platform-stats
// @access  Public
const getPlatformStats = async (req, res) => {
    try {
        const [totalUsers, totalVenues, totalTournaments, topVenue, recentUsers] = await Promise.all([
            User.countDocuments({ role: { $ne: 'partner' } }),
            Venue.countDocuments({ status: { $regex: /^active$/i } }),
            Tournament.countDocuments({ status: { $in: ['Upcoming', 'Ongoing'] } }),
            Venue.findOne({ status: { $regex: /^active$/i } }).select('-images').sort({ rating: -1 }),
            User.find({ user_profile: { $ne: null } }).sort({ createdAt: -1 }).limit(10).select('user_profile')
        ]);

        let featuredAvatars = [];
        let featuredCount = 0;

        if (topVenue) {
            const recentBookings = await Booking.find({ turfName: topVenue.name })
                .sort({ createdAt: -1 })
                .limit(30)
                .populate('userId', 'user_profile');
            
            featuredAvatars = Array.from(new Set(
                recentBookings.map(b => b.userId?.user_profile).filter(p => !!p)
            )).slice(0, 3);

            if (featuredAvatars.length < 3) {
                const globalAvatars = recentUsers.map(u => u.user_profile).filter(p => !featuredAvatars.includes(p));
                featuredAvatars = [...featuredAvatars, ...globalAvatars].slice(0, 3);
            }

            featuredCount = await Booking.countDocuments({ turfName: topVenue.name });
        }

        res.status(200).json({
            success: true,
            data: {
                users: totalUsers,
                venues: totalVenues,
                tournaments: totalTournaments,
                featuredVenue: topVenue ? serializeVenue(req, topVenue) : null,
                recentAvatars: recentUsers.map(u => u.user_profile),
                featuredVenueAvatars: featuredAvatars,
                featuredVenueBookingCount: featuredCount
            }
        });
    } catch (error) {
        console.error('Platform Stats Error:', error);
        const fallbacks = {
            users: 2400,
            venues: 45,
            tournaments: 12,
            featuredVenue: {
                name: "Elite Sports Arena",
                location: "Greater Kailash, Delhi",
                rating: 5.0,
                image: null
            },
            recentAvatars: [],
            featuredVenueAvatars: [],
            featuredVenueBookingCount: 25,
            isFallback: true
        };
        res.status(200).json({ success: true, data: fallbacks });
    }
};

module.exports = {
    getDashboardMetrics,
    getPlatformStats
};
