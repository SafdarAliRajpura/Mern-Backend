<div align="center">

# ⚡ TurfX API

**The backend for TurfX: a sports turf booking and tournament platform for athletes, venue partners and admins.**

[![Node.js](https://img.shields.io/badge/Node.js-20.19%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/) [![Express](https://img.shields.io/badge/Express-5-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/) [![MongoDB](https://img.shields.io/badge/MongoDB-Mongoose%209-47A248?style=for-the-badge&logo=mongodb&logoColor=white)](https://mongoosejs.com/) [![JWT](https://img.shields.io/badge/Auth-JWT-FB015B?style=for-the-badge&logo=jsonwebtokens&logoColor=white)](https://jwt.io/) [![Razorpay](https://img.shields.io/badge/Payments-Razorpay-0C2451?style=for-the-badge&logo=razorpay&logoColor=white)](https://razorpay.com/)

[Features](#-features) • [Architecture](#-architecture) • [Getting started](#-getting-started) • [API reference](#-api-reference) • [Security](#-security) • [Frontend repo](https://github.com/SafdarAliRajpura/Responsive-Turf-Booking-Site)

</div>

---

## 📖 Overview

TurfX lets athletes discover sports venues, book hourly slots, pay online and join tournaments. Venue partners list and manage their turfs, run their day from a schedule and a gate scanner, and run knockout tournaments, while admins oversee the whole platform. This repository is the **REST API**. It handles authentication, venues, slot booking with real-time availability, Razorpay payments and refunds, tournaments with live brackets, community features and analytics.

> The web client lives in **[Responsive-Turf-Booking-Site](https://github.com/SafdarAliRajpura/Responsive-Turf-Booking-Site)**.

## ✨ Features

| | |
|---|---|
| 🔐 **Role-based auth** | JWT authentication for `user`, `partner` and `admin` roles, with partner onboarding, admin approval and emailed password reset links |
| 🏟️ **Venue management** | Courts, operating slots, weekend and peak-hour pricing, image galleries, map coordinates and an admin approval workflow |
| 📅 **Slot booking** | Live availability, conflict detection and 15-minute holds while a player pays |
| 💳 **Razorpay payments** | Server-side pricing, HMAC signature verification and idempotent confirmation |
| ↩️ **Cancellations and refunds** | Players cancel their own bookings (full refund up to 24 hours before, 50% after); a venue cancelling refunds the player in full. Refunds go through Razorpay automatically, and any that can't start are kept as "Refund pending" for the team to finish |
| 🗓️ **Day schedule** | A court-by-time grid for each venue and day, walk-in and phone bookings paid at the venue, and blocked slots taken off sale |
| ✅ **Gate check-in** | Partners scan a player's QR entry pass or type its 15-character pass code. Check-in opens an hour before the slot, completes the booking and awards XP; today's arrivals list feeds the scanner |
| 🏆 **Tournaments** | Team registration with paid entry, capacity limits, deadlines and rosters. Organisers can cancel an event and every paying team is refunded |
| 🧩 **Knockout brackets** | Organisers make the draw (random or seeded by hand, byes to the top seeds) and enter scores; winners move on and the final crowns a champion. Status follows the bracket: Upcoming → Ongoing → Completed |
| 💬 **Community** | Discussions, likes, comments, events and a player leaderboard |
| 📊 **Analytics** | A partner report over 30 days, 90 days, 12 months or all time: revenue, payout, occupancy, busy hours and per-venue and per-court figures, compared with the period before. Admins get platform-wide stats |
| 🔔 **Notifications** | In-app notifications plus transactional emails via Nodemailer |
| 🎮 **XP and skill tiers** | Players earn XP for showing up and taking part, climb six tiers from Rookie to Legend, and get a live global rank. This powers the web app's player card and the leaderboard |
| 🎯 **Arena Pro tools** | Saved tactic boards, match scorecards with career stats, and captain draft sessions |

## 🏗️ Architecture

```mermaid
flowchart LR
    Web["React web app"] -->|REST + JWT| API
    Mobile["Mobile app"] -->|REST + JWT| API
    subgraph API["Express API"]
        direction TB
        MW["Middleware<br/>auth · rate limits · validation"] --> C["Controllers"]
        C --> R["Booking rules<br/>pricing · holds · conflicts"]
        J["Hold-expiry job"]
    end
    C --> DB[("MongoDB")]
    J --> DB
    C -->|orders · verify| RZ["Razorpay"]
    C -->|emails| SMTP["Gmail SMTP"]
```

### Booking and payment flow

```mermaid
sequenceDiagram
    participant P as Player
    participant A as TurfX API
    participant R as Razorpay
    P->>A: POST /api/payments/order {venueId, court, date, time}
    A->>A: Validate slot, compute price, check conflicts
    A->>R: Create order (server-side amount)
    A-->>P: order + 15-minute hold
    P->>R: Pay in checkout
    R-->>P: payment id + signature
    P->>A: POST /api/payments/verify
    A->>A: Verify HMAC signature, confirm booking
    A-->>P: Booking confirmed (notification + email)
```

Unpaid holds are released automatically after `PENDING_HOLD_MINUTES`, so abandoned checkouts never block a slot for long.

### Cancellations and refunds

| Who cancels | When | Refund |
|---|---|---|
| Player | 24 hours or more before the slot | Full refund |
| Player | Less than 24 hours before | 50% (the rest is a late-cancellation fee) |
| Player | After the slot has started | Not allowed |
| Venue partner or admin | Any time | Full refund, with the reason shown to the player |
| Organiser cancels a tournament | Before it has finished | Every team that paid gets its entry fee back |

`GET /api/bookings/:id/cancel-quote` shows the player exactly what they would get back before they confirm. Refunds are made through Razorpay (`utils/refunds.js`); if one can't start, the record stays as **Refund pending** so the team can finish it by hand. Slot times are read in the venue's timezone (`VENUE_UTC_OFFSET_MINUTES`).

### Knockout brackets

```mermaid
flowchart LR
    R["Registration<br/>(teams confirm and pay)"] --> D["Organiser makes the draw<br/>random or seeded by hand"]
    D -->|"registration closes<br/>teams notified"| U["Upcoming"]
    U -->|"first result<br/>or match day"| O["Ongoing"]
    O -->|"final result"| C["Completed<br/>champion crowned"]
```

- **The draw** uses the confirmed teams. The bracket is the next power of two, seed 1 meets the lowest seed, and the missing places are byes that go to the top seeds. It waits while any team is still paying, and can be redone or scrapped until the first result is in.
- **Results**: a level score needs the organiser to pick who went through (for example on penalties). The winner moves into their next match straight away. A result can be corrected or cleared until the winner has played their next match.
- **Safety**: every change bumps a revision number, so if two people save at once the second is refused instead of overwriting the first. A payment that completes after the draw is refunded.
- **Notifications** go to each team when the draw is made, after each of their matches, and when a champion is crowned, with a link straight to the bracket.

The rules live in `utils/bracket.js`; the bracket is stored on the tournament.

### XP and skill tiers

Players earn XP for taking part:

| Action | XP |
|---|---:|
| Booking and paying for a slot online | +50 |
| Checking in at a booked match | +25 |
| Starting a community discussion | +30 |
| Reviewing a venue | +20 |
| Commenting on a discussion | +10 |
| Each like your discussion receives | +5 |

Each award is a single atomic database update that also sets the new tier, so rewards that land at the same moment never overwrite each other. `GET /api/auth/me` and `PUT /api/auth/profile` both return the player's XP, tier and global rank (rank counts only player accounts), together with live booking, post and tournament counts. The thresholds live in `utils/tiers.js`:

| Tier | Rookie | Amateur | Semi-Pro | Pro | Elite | Legend |
|---|---|---|---|---|---|---|
| **From** | 0 XP | 100 XP | 500 XP | 1,000 XP | 2,500 XP | 5,000 XP |

The web client turns this into the profile's player card: tier colours, an overall rating and a Rookie-to-Legend career path.

## 🧰 Tech stack

| Layer | Technology |
|---|---|
| Runtime | Node.js 20.19+ |
| Framework | Express 5 |
| Database | MongoDB with Mongoose 9 |
| Auth | JSON Web Tokens, bcrypt password hashing |
| Payments | Razorpay Orders API |
| Email | Nodemailer (Gmail SMTP) |
| Dev tooling | Nodemon |

## 🚀 Getting started

### Prerequisites

- **Node.js 20.19 or newer** (required by Mongoose 9)
- **MongoDB**: a local instance or a MongoDB Atlas cluster
- A **Razorpay** account (test mode works) and a **Gmail app password** for emails

### Installation

```bash
git clone https://github.com/SafdarAliRajpura/Mern-Backend.git
cd Mern-Backend
npm install
cp .env.example .env    # then fill in the values below
npm run dev             # http://localhost:5000
```

### Environment variables

| Variable | Required | Description |
|---|:---:|---|
| `PORT` | | Port to listen on (default `5000`) |
| `MONGODB_URI` | ✅ | MongoDB connection string |
| `JWT_SECRET` | ✅ | Secret for signing tokens. **Must be at least 16 characters**; the server refuses to start otherwise |
| `RAZORPAY_KEY_ID` | ✅ | Razorpay key ID |
| `RAZORPAY_KEY_SECRET` | ✅ | Razorpay key secret |
| `EMAIL_SERVICE` | | Mail service (default `gmail`) |
| `EMAIL_USER` / `EMAIL_PASS` | | SMTP credentials (use a Gmail app password) |
| `EMAIL_FROM` | | Sender shown on outgoing emails |
| `FRONTEND_URL` | | Public address of the website, used for links in emails such as password reset (default `http://localhost:3000`) |
| `COMMISSION_RATE` | | Platform commission percentage on bookings |
| `PENDING_HOLD_MINUTES` | | How long an unpaid checkout holds a slot (default `15`) |
| `VENUE_UTC_OFFSET_MINUTES` | | Venue timezone as minutes from UTC (default `330`, India). Used for slot start times, check-in and the 24-hour cancellation rule |
| `CHECKIN_OPENS_MINUTES` | | How long before a slot players can check in (default `60`) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | | Used only by `scripts/seed_admin.js` |

> [!IMPORTANT]
> Never commit `.env`. It's ignored by git; share configuration through `.env.example` only.

### Create an admin account

```bash
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-long-unique-password' node scripts/seed_admin.js
```

If you leave `ADMIN_PASSWORD` empty, a strong random password is generated and printed once.

### Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start with Nodemon (auto-restart on changes) |
| `npm start` | Start in production mode |
| `node scripts/seed_admin.js` | Create or reset the admin account |
| `node scripts/repair_tournament_counts.js` | Recalculate tournament team counts from confirmed registrations |
| `npm run seed:turfs` / `npm run seed:tournaments` | Add sample turfs or tournaments to a local database |

## 📚 API reference

Base URL: `http://localhost:5000/api`. Protected routes expect `Authorization: Bearer <token>`.

<details>
<summary><b>🔐 Auth</b>: <code>/api/auth</code></summary>

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `POST` | `/register` | Public | Create a user or partner account |
| `POST` | `/login` | Public | Log in and receive a JWT |
| `POST` | `/forgot-password` | Public | Email a one-time reset link, valid for 30 minutes (rate-limited) |
| `POST` | `/reset-password` | Public | Set a new password with the emailed token |
| `GET` | `/me` | Auth | Current user's profile, with XP, skill tier, global rank and live stats |
| `PUT` | `/onboard` | Partner | Complete partner onboarding |
| `PUT` | `/profile` | Auth | Update profile |
| `PUT` | `/change-password` | Auth | Change password |
| `PUT` | `/push-token` | Auth | Register a mobile push token |

</details>

<details>
<summary><b>🏟️ Venues</b>: <code>/api/venues</code></summary>

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/` | Public | Active venues with map coordinates (`?search=`, `?sport=`); `?owner=<id>` for a partner's venues; `?all=true` for admins |
| `GET` | `/categories` | Public | Sport categories with venue counts |
| `GET` | `/:id` | Public | Venue details |
| `GET` | `/:id/image` · `/:id/images/:index` | Public | Venue cover and gallery images |
| `POST` | `/` | Partner/Admin | Create a venue (partner listings start as **Pending**) |
| `PATCH` | `/:id` | Owner/Admin | Update details; partners toggle Active/Closed, admins approve or suspend |

</details>

<details>
<summary><b>📅 Bookings and payments</b>: <code>/api/bookings</code>, <code>/api/payments</code></summary>

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/bookings/public` | Public | Occupied slots for a venue and date |
| `GET` | `/bookings` | Auth | Your bookings (partners: bookings at your venues; admins: all) |
| `POST` | `/bookings` | Partner/Admin | Record an offline booking |
| `PATCH` | `/bookings/:id` | Partner/Admin | Update booking status; cancelling a paid online booking refunds it in full |
| `GET` | `/bookings/:id/cancel-quote` | Auth | What the player would get back if they cancelled now |
| `PATCH` | `/bookings/:id/cancel` | Auth | The player cancels their own booking; paid bookings are refunded through Razorpay |
| `GET` | `/bookings/schedule?venueId=&date=` | Partner/Admin | Court-by-time grid for one venue and day, with bookings, walk-ins and blocked slots |
| `POST` | `/bookings/walk-in` | Partner/Admin | Record a walk-in or phone booking paid at the venue |
| `POST` · `DELETE` | `/bookings/blocks` · `/bookings/blocks/:id` | Partner/Admin | Take slots off sale, or put one back |
| `GET` | `/bookings/arrivals?venueId=` | Partner/Admin | Today's bookings at your venues, for the gate scanner |
| `PATCH` | `/bookings/:id/check-in` | Partner/Admin | Check a player in by booking ID (from the QR) or the last 15 characters of it (typed pass code), from an hour before the slot until it ends. Completes the booking and awards +25 XP |
| `POST` | `/payments/order` | Auth | Price the slot, create a Razorpay order and hold the slot |
| `POST` | `/payments/verify` | Auth | Verify the payment signature, confirm the booking and award +50 XP (once, even if verified twice) |
| `GET` | `/payments/checkout/:orderId` | Public | Hosted checkout page (used by the mobile app) |
| `POST` | `/payments/callback` | Public | Razorpay redirect callback |

</details>

<details>
<summary><b>🏆 Tournaments</b>: <code>/api/tournaments</code></summary>

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/` | Public | All tournaments with computed status, slots left and the bracket once drawn |
| `GET` | `/:id` | Public | Tournament details, including the bracket |
| `POST` | `/:id/register` | Auth | Register a team (paid events return a Razorpay order) |
| `POST` | `/registrations/verify` | Auth | Verify the entry-fee payment |
| `GET` | `/my-registrations` | Auth | Your team registrations |
| `GET` | `/my-tournaments` | Partner/Admin | Tournaments you organise |
| `GET` | `/:id/registrations` | Partner/Admin | Registered teams |
| `POST` · `PATCH` · `DELETE` | `/` · `/:id` | Partner/Admin | Create, update and delete tournaments (deleting is only for events nobody has entered) |
| `POST` | `/:id/cancel` | Owner/Admin | Cancel the tournament and refund every team that paid |
| `POST` | `/:id/bracket` | Owner/Admin | Make (or redo) the draw. Body: `{ seeding: 'random' \| 'manual', order?: [registrationId] }` |
| `DELETE` | `/:id/bracket` | Owner/Admin | Scrap the draw (only before any results) |
| `PATCH` | `/:id/bracket/matches/:key` | Owner/Admin | Record or correct a result. Body: `{ homeScore, awayScore, winner? }`; `winner` (`home`/`away`) is needed for a level score |
| `DELETE` | `/:id/bracket/matches/:key` | Owner/Admin | Clear a result entered by mistake |

</details>

<details>
<summary><b>👥 Users, reviews and community</b></summary>

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/users` | Admin | All users |
| `PUT` | `/users/:id/ban` | Admin | Ban or unban a user |
| `PUT` · `DELETE` | `/users/:id/approve-partner` · `/reject-partner` | Admin | Review partner applications |
| `GET` | `/users/:id/avatar` | Public | Profile image |
| `POST` | `/reviews` | Auth | Review a venue (1–5 stars) |
| `GET` | `/reviews/:venueId` · `/reviews/highlights` | Public | Venue reviews and top reviews |
| `GET` · `POST` | `/community/discussions` | Public/Auth | List or create discussions |
| `PUT` · `POST` | `/community/discussions/:id/like` · `/comment` | Auth | Like or comment |
| `GET` · `POST` | `/community/events` | Public/Auth | List or create community events |
| `GET` | `/leaderboard` | Public | Top players |
| `GET` | `/search` | Public | Global search across venues, tournaments and players |

</details>

<details>
<summary><b>📊 Analytics, notifications and contact</b></summary>

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/analytics/dashboard` | Partner/Admin | Revenue, occupancy and player metrics |
| `GET` | `/analytics/partner-report?range=30d\|90d\|12m\|all` | Partner/Admin | Partner report: totals against the previous period, a time series, per-venue and per-court figures, a busy-hours heatmap and payout |
| `GET` | `/analytics/platform-stats` | Public | Platform-wide stats |
| `GET` | `/notifications` | Auth | Your notifications |
| `PUT` | `/notifications/:id/read` · `/read-all` | Auth | Mark as read |
| `DELETE` | `/notifications/clear-all` | Auth | Clear notifications |
| `POST` | `/contacts` | Public | Contact form (rate-limited) |
| `GET` · `PUT` · `POST` · `DELETE` | `/contacts/...` | Admin | Manage and reply to inquiries |

</details>

<details>
<summary><b>🎯 Arena Pro</b>: <code>/api/tactics</code>, <code>/api/scorecards</code>, <code>/api/drafts</code></summary>

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` · `POST` | `/tactics` | Auth | List or save tactic boards |
| `GET` | `/tactics/booking/:bookingId` | Auth | Tactic board for a booking |
| `GET` · `POST` | `/scorecards` | Auth | List or record match scorecards |
| `GET` | `/scorecards/career-stats` | Auth | Career statistics |
| `GET` | `/scorecards/booking/:bookingId` | Auth | Scorecard for a booking |
| `GET` · `POST` · `DELETE` | `/drafts` · `/drafts/:id` | Auth | Captain draft sessions |

</details>

## 🛡️ Security

- **Least privilege**: public signup can only create `user` or `partner` accounts; admin-only and owner-only routes are enforced server-side
- **Trusted pricing**: the server computes every amount; client-sent prices are ignored
- **Payment integrity**: constant-time HMAC signature checks, ownership checks and idempotent verification
- **Abuse protection**: rate limits on login (per account and per IP), signup and the contact form
- **Input validation**: ObjectId validation on route parameters, field whitelists on updates, image-only uploads with a size limit and a clear error for oversized photos
- **Password reset**: single-use tokens stored only as hashes, valid for 30 minutes, with rate limits per IP and per email
- **Data hygiene**: password hashes and push tokens are never returned in API responses
- **Secrets**: no hardcoded fallbacks; the server won't start without a strong `JWT_SECRET`

## 📁 Project structure

```
Mern-Backend/
├── app.js              # Express app, routes and startup checks
├── config/             # Database connection
├── controllers/        # Route handlers (auth, venues, bookings, payments, ...)
├── middleware/         # JWT auth, roles, rate limiting
├── models/             # Mongoose schemas
├── routes/             # Express routers mounted under /api
├── services/           # Background jobs (hold expiry)
├── utils/              # Booking rules, brackets, refunds, tiers, media helpers, validation, email
├── uploads/            # Static assets (default venue image)
├── scripts/            # Admin bootstrap, seeding, repair and backup scripts
└── docs/               # Project docs, demo accounts and restore guide
```

## ☁️ Deployment

**One-click on Render:** `render.yaml` describes the service. In Render choose **New → Blueprint**, pick this repository and fill in the secrets it asks for (`JWT_SECRET` is generated for you). Images are stored in MongoDB, so nothing is lost when the free instance restarts.

**Anywhere else:**

1. Provision MongoDB (for example, MongoDB Atlas) and copy its connection string.
2. Set every required [environment variable](#environment-variables) on your host (Render, Railway, a VPS, ...).
3. Run `npm install` and start the server with `npm start`.
4. Point the web client's `REACT_APP_API_URL` at `https://<your-api-host>/api`.

The API trusts one proxy hop (`trust proxy`), so rate limiting works correctly behind platforms like Render or Railway.

---

<div align="center">

Built by **[Safdar Ali Rajpura](https://github.com/SafdarAliRajpura)** · Web client: **[Responsive-Turf-Booking-Site](https://github.com/SafdarAliRajpura/Responsive-Turf-Booking-Site)**

</div>
