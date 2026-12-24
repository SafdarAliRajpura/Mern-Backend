# Setting up TurfX on a fresh laptop

1. Install Node.js 22 LTS, MongoDB Community Server (tick "Install as a Service") and Git.
2. Clone both repos into C:\MERN:
   - `git clone https://github.com/SafdarAliRajpura/Mern-Backend.git`
   - `git clone https://github.com/SafdarAliRajpura/Responsive-Turf-Booking-Site.git`
3. Backend settings: copy `Mern-Backend\.env.example` to `Mern-Backend\.env` and fill in the empty values
   (JWT_SECRET is required; email and Razorpay keys are optional, without them emails are skipped and online payment fails).
   If you have the private backup zip, use its `backend.env` instead and rename it to `.env`.
4. Frontend settings: `Responsive-Turf-Booking-Site\.env` is already in the repo. `.env.example` there shows the keys.
5. Run `npm install` in both folders.
6. Data:
   - With the private backup zip (it holds `turfx_db_export.json`):
     `cd C:\MERN\Mern-Backend; node scripts\db_import.js C:\path\to\turfx_db_export.json`
     (this replaces the database contents and brings back every account, turf, booking, tournament and review).
   - Without it the database starts empty. Create an admin:
     `$env:ADMIN_EMAIL="admin@example.com"; $env:ADMIN_PASSWORD="a-password-of-12-or-more-chars"; node scripts\seed_admin.js`
     For demo data (1 partner, 3 turfs, 12 players, ~75 bookings): `node scripts\seed_review_demo.js`.
     It writes the logins with a new random password to `C:\MERN\DEMO_ACCOUNTS.md`.
   - To make a new backup of the database: `node scripts\db_export.js` (writes `C:\MERN\turfx_db_export.json`; keep it private).
7. Start the servers: `npm start` in Mern-Backend, then `npm start` in Responsive-Turf-Booking-Site, and open http://localhost:3000.

Never commit `.env` or the database export: they hold keys, user data and password hashes.
Demo logins are in DEMO_ACCOUNTS.md (they exist only in a database restored from the export).
