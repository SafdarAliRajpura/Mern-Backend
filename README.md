<div align="center">

# ⚡ TurfX API

**The backend for TurfX: a sports turf booking and tournament platform for athletes, venue partners and admins.**

[![Node.js](https://img.shields.io/badge/Node.js-20.19%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/) [![Express](https://img.shields.io/badge/Express-5-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/) [![MongoDB](https://img.shields.io/badge/MongoDB-Mongoose%209-47A248?style=for-the-badge&logo=mongodb&logoColor=white)](https://mongoosejs.com/) [![JWT](https://img.shields.io/badge/Auth-JWT-FB015B?style=for-the-badge&logo=jsonwebtokens&logoColor=white)](https://jwt.io/) [![Razorpay](https://img.shields.io/badge/Payments-Razorpay-0C2451?style=for-the-badge&logo=razorpay&logoColor=white)](https://razorpay.com/)

[Features](#-features) • [Architecture](#-architecture) • [Getting started](#-getting-started) • [API reference](#-api-reference) • [Security](#-security) • [Frontend repo](https://github.com/SafdarAliRajpura/Responsive-Turf-Booking-Site)

</div>

---

## 📖 Overview

TurfX lets athletes discover sports venues, book hourly slots, pay online and join tournaments. Venue partners list and manage their turfs, and admins oversee the whole platform. This repository is the **REST API**. It handles authentication, venues, slot booking with real-time availability, Razorpay payments, tournaments, community features and analytics.

> The web client lives in **[Responsive-Turf-Booking-Site](https://github.com/SafdarAliRajpura/Responsive-Turf-Booking-Site)**.

## ✨ Features

| | |
|---|---|
| 🔐 **Role-based auth** | JWT authentication for `user`, `partner` and `admin` roles, with partner onboarding and admin approval |
| 🏟️ **Venue management** | Courts, operating slots, weekend and peak-hour pricing, image galleries, map coordinates and an admin approval workflow |
| 📅 **Slot booking** | Live availability, conflict detection and 15-minute holds while a player pays |
| 💳 **Razorpay payments** | Server-side pricing, HMAC signature verification and idempotent confirmation |
| 🏆 **Tournaments** | Team registration with paid entry, capacity limits, deadlines and rosters |
| 💬 **Community** | Discussions, likes, comments, events and a player leaderboard |
| 📊 **Analytics** | Partner revenue and occupancy dashboards, plus platform-wide stats for admins |
| 🔔 **Notifications** | In-app notifications plus transactional emails via Nodemailer |
| 🎮 **XP and skill tiers** | Players earn XP for showing up and taking part, climb six tiers from Rookie to Legend, and get a live global rank. This powers the web app's player card and the leaderboard |
| 🎯 **Arena Pro tools** | Saved tactic boards, match scorecards with career stats, and captain draft sessions |
| ✅ **QR check-in** | Partners scan a player's QR entry pass or type its 15-character pass code; check-in completes the booking and awards XP |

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
| `COMMISSION_RATE` | | Platform commission percentage on bookings |
| `PENDING_HOLD_MINUTES` | | How long an unpaid checkout holds a slot (default `15`) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | | Used only by `seed_admin.js` |

> [!IMPORTANT]
> Never commit `.env`. It's ignored by git; share configuration through `.env.example` only.

### Create an admin account

```bash
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-long-unique-password' node seed_admin.js
```

If you leave `ADMIN_PASSWORD` empty, a strong random password is generated and printed once.

### Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start with Nodemon (auto-restart on changes) |
| `npm start` | Start in production mode |
| `node seed_admin.js` | Create or reset the admin account |
| `node repair_tournament_counts.js` | Recalculate tournament team counts from confirmed registrations |

## 📚 API reference

Base URL: `http://localhost:5000/api`. Protected routes expect `Authorization: Bearer <token>`.

<details>
<summary><b>🔐 Auth</b>: <code>/api/auth</code></summary>

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `POST` | `/register` | Public | Create a user or partner account |
| `POST` | `/login` | Public | Log in and receive a JWT |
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
| `POST` | `/bookings` | Partner/Admin | Record an offline or walk-in booking |
| `PATCH` | `/bookings/:id` | Partner/Admin | Update booking status |
| `PATCH` | `/bookings/:id/check-in` | Partner/Admin | Check a player in by booking ID (from the QR) or the last 15 characters of it (typed pass code). Completes the booking and awards +25 XP |
| `POST` | `/payments/order` | Auth | Price the slot, create a Razorpay order and hold the slot |
| `POST` | `/payments/verify` | Auth | Verify the payment signature, confirm the booking and award +50 XP (once, even if verified twice) |
| `GET` | `/payments/checkout/:orderId` | Public | Hosted checkout page (used by the mobile app) |
| `POST` | `/payments/callback` | Public | Razorpay redirect callback |

</details>

<details>
<summary><b>🏆 Tournaments</b>: <code>/api/tournaments</code></summary>

| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/` | Public | All tournaments with computed status and slots left |
| `GET` | `/:id` | Public | Tournament details |
| `POST` | `/:id/register` | Auth | Register a team (paid events return a Razorpay order) |
| `POST` | `/registrations/verify` | Auth | Verify the entry-fee payment |
| `GET` | `/my-registrations` | Auth | Your team registrations |
| `GET` | `/my-tournaments` | Partner/Admin | Tournaments you organise |
| `GET` | `/:id/registrations` | Partner/Admin | Registered teams |
| `POST` · `PATCH` · `DELETE` | `/` · `/:id` | Partner/Admin | Create, update and delete tournaments |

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
- **Input validation**: ObjectId validation on route parameters, field whitelists on updates, image-only uploads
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
├── utils/              # Booking rules, media helpers, validation, email
├── uploads/            # Static assets (default venue image)
└── seed_admin.js       # Admin account bootstrap
```

## ☁️ Deployment

1. Provision MongoDB (for example, MongoDB Atlas) and copy its connection string.
2. Set every required [environment variable](#environment-variables) on your host (Render, Railway, a VPS, ...).
3. Run `npm install` and start the server with `npm start`.
4. Point the web client's `REACT_APP_API_URL` at `https://<your-api-host>/api`.

The API trusts one proxy hop (`trust proxy`), so rate limiting works correctly behind platforms like Render or Railway.

---

<div align="center">

Built by **[Safdar Ali Rajpura](https://github.com/SafdarAliRajpura)** · Web client: **[Responsive-Turf-Booking-Site](https://github.com/SafdarAliRajpura/Responsive-Turf-Booking-Site)**

</div>
