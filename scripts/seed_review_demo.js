// Demo data for the project review: one partner with three turfs, twelve players and ~60 bookings
// spread over the last 30 days and the next 7 days. Safe to run twice (it skips if the partner exists).
//   node scripts/seed_review_demo.js
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const crypto = require('crypto');

const PARTNER = { first_name: 'Kunal', last_name: 'Shah', email: 'kunal.shah@example.com', mobileNumber: 9824012345 };
const PLAYERS = [
    ['Aarav', 'Mehta'], ['Ishaan', 'Patel'], ['Diya', 'Desai'], ['Kabir', 'Joshi'], ['Ananya', 'Iyer'], ['Vihaan', 'Trivedi'],
    ['Meera', 'Nair'], ['Arjun', 'Chauhan'], ['Saanvi', 'Parikh'], ['Rohan', 'Bhatt'], ['Neha', 'Kapoor'], ['Yash', 'Pandya'],
];
const VENUES = [
    { name: 'Kick Off Arena', location: 'Bodakdev, Ahmedabad, 380054', sports: ['Football'], price: 1400,
      courts: [{ name: 'Court A', category: 'Football (5v5)', price: 1400 }, { name: 'Court B', category: 'Football (7v7)', price: 1800 }] },
    { name: 'Green Field Sports Hub', location: 'SG Highway, Ahmedabad, 380060', sports: ['Football', 'Cricket'], price: 1600,
      courts: [{ name: 'Court A', category: 'Football (5v5)', price: 1600 }, { name: 'Court B', category: 'Box Cricket', price: 1500 }] },
    { name: 'Smash Point Arena', location: 'Satellite, Ahmedabad, 380015', sports: ['Badminton', 'Pickleball'], price: 600,
      courts: [{ name: 'Court 1', category: 'Badminton', price: 600 }, { name: 'Court 2', category: 'Pickleball', price: 700 }] },
];
const SLOTS = ['06:00 AM', '07:00 AM', '05:00 PM', '06:00 PM', '07:00 PM', '08:00 PM', '09:00 PM', '10:00 PM'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmt = d => `${String(d.getDate()).padStart(2, '0')} ${MON[d.getMonth()]} ${d.getFullYear()}`;

let seed = 23;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const pick = a => a[Math.floor(rnd() * a.length)];

(async () => {
    await mongoose.connect(process.env.MONGO_URI || process.env.MONGODB_URI);
    const db = mongoose.connection.db;
    if (await db.collection('users').findOne({ email: PARTNER.email })) {
        console.log('demo data already present, nothing to do'); process.exit(0);
    }
    const password = 'Turf' + crypto.randomInt(1000, 9999) + '!demo';
    const hash = await bcrypt.hash(password, 10);
    const now = new Date();

    const partnerId = new mongoose.Types.ObjectId();
    await db.collection('users').insertOne({
        _id: partnerId, ...PARTNER, password: hash, role: 'partner', isApproved: true, isOnboarded: true, isBanned: false,
        createdAt: new Date(now - 40 * 864e5), updatedAt: now, __v: 0,
    });
    const players = PLAYERS.map(([f, l], i) => ({
        _id: new mongoose.Types.ObjectId(), first_name: f, last_name: l, email: `${f}.${l}@example.com`.toLowerCase(),
        mobileNumber: 9898000100 + i, password: hash, role: 'user', isApproved: true, isOnboarded: true, isBanned: false,
        xp: Math.floor(rnd() * 900) + 100, createdAt: new Date(now - (35 - i) * 864e5), updatedAt: now, __v: 0,
    }));
    await db.collection('users').insertMany(players);

    // turfs: copy the photos and layout fields from an existing turf so the cards look complete
    const tmpl = await db.collection('venues').findOne({ name: 'Striker Turf' }) || await db.collection('venues').findOne({ status: 'Active' });
    const venues = VENUES.map((v, i) => {
        const doc = { ...tmpl, _id: new mongoose.Types.ObjectId(), ...v, owner: partnerId, status: 'Active',
            weekendPrice: Math.round(v.price * 1.2), peakHourPrice: Math.round(v.price * 1.3), rating: [4.6, 4.8, 4.5][i],
            courts: v.courts.map(c => ({ ...c, _id: new mongoose.Types.ObjectId() })), createdAt: new Date(now - 38 * 864e5), updatedAt: now };
        return doc;
    });
    await db.collection('venues').insertMany(venues);

    const bookings = [];
    for (let day = -30; day <= 7; day++) {
        const n = day <= 0 ? 1 + Math.floor(rnd() * 3) : Math.floor(rnd() * 2) + 1;
        for (let k = 0; k < n; k++) {
            const v = pick(venues), c = pick(v.courts), p = pick(players);
            const date = new Date(now.getTime() + day * 864e5);
            const hours = rnd() < 0.25 ? 2 : 1;
            const price = c.price * hours;
            const past = day < 0;
            const cancelled = rnd() < 0.08;
            const walkIn = !cancelled && rnd() < 0.12;
            const created = new Date(date.getTime() - Math.floor(rnd() * 4 + 1) * 864e5);
            bookings.push({
                userId: walkIn ? undefined : p._id, user: walkIn ? `${pick(PLAYERS)[0]} (walk-in)` : `${p.first_name} ${p.last_name}`,
                turfName: v.name, venueId: v._id, sport: c.category.includes('Cricket') ? 'Cricket' : c.category.split(' ')[0],
                date: fmt(date), timeSlot: `${pick(SLOTS)} (${c.name} (${c.category}) - ₹${c.price}/hr) - ${hours}h`,
                price: String(price), status: cancelled ? 'Cancelled' : 'Confirmed', color: 'bg-emerald-500',
                adminCommission: walkIn ? 0 : +(price * 0.2).toFixed(2), partnerShare: walkIn ? price : +(price * 0.8).toFixed(2),
                source: walkIn ? 'walk-in' : 'online',
                ...(walkIn ? {} : { orderId: 'order_demo' + crypto.randomBytes(5).toString('hex'), paymentId: 'pay_demo' + crypto.randomBytes(5).toString('hex') }),
                ...(cancelled ? { cancelledBy: 'user' } : {}),
                isCheckedIn: past && !cancelled, createdAt: created > now ? now : created, updatedAt: now, __v: 0,
            });
        }
    }
    for (const b of bookings) if (b.userId === undefined) delete b.userId;
    await db.collection('bookings').insertMany(bookings);

    const out = path.join(__dirname, '..', '..', 'DEMO_ACCOUNTS.md');
    fs.writeFileSync(out, `# Demo accounts for the project review (local database only)\n\nAll accounts use the password: \`${password}\`\n\n` +
        `- Partner: ${PARTNER.email} (Kunal Shah, owns Kick Off Arena, Green Field Sports Hub, Smash Point Arena)\n` +
        players.map(p => `- Player: ${p.email} (${p.first_name} ${p.last_name})`).join('\n') +
        `\n\nAdmin: use your existing admin account.\n\nCreated by Mern-Backend/scripts/seed_review_demo.js: ${bookings.length} bookings, 3 turfs, 12 players.\n`);
    console.log(`partner 1, players ${players.length}, venues ${venues.length}, bookings ${bookings.length}`);
    console.log('accounts written to C:\\MERN\\DEMO_ACCOUNTS.md');
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
