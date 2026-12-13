# NeduLib — Setup & Deployment Guide (MongoDB + Render edition)

This is the second architecture for NeduLib. The first version ran as a single static HTML file on
Firebase; this version is a real Node.js + Express backend with MongoDB as the database, because:

- **MongoDB needs a server to talk to it securely** — a static page can't hold a database connection
  string without exposing it to every visitor, so this version has an actual backend (`server.js`)
  that the frontend calls over a small REST API.
- **Registration now gates on administrator approval, not SMS OTP.** A new member's account is
  created with `status: "pending"`; they cannot sign in until an administrator approves them from
  **Users → Pending Verification**, at which point they're assigned a library number like `NEDU_0001`
  and emailed that they can now log in. This sidesteps the Firebase phone-auth billing issues
  entirely — there is no SMS sending in this version at all, only email (via Brevo's email API).

Total setup time: **20–30 minutes**, done once.

---

## 1. Create a free MongoDB Atlas cluster

1. Go to [mongodb.com/cloud/atlas/register](https://www.mongodb.com/cloud/atlas/register) and create a free account.
2. Create a new **Project** (any name, e.g. "NeduLib").
3. **Build a Database** → choose the **M0 Free** tier → pick a region close to India (e.g. Mumbai) → create it. This takes a minute or two to provision.
4. **Database Access** (left sidebar) → **Add New Database User** → choose a username/password (autogenerate a strong password and save it somewhere safe) → give it **Read and write to any database**.
5. **Network Access** (left sidebar) → **Add IP Address** → **Allow access from anywhere** (`0.0.0.0/0`). This is fine for this use case since the database user's password is the real protection; Render's servers don't have a fixed IP on the free tier.
6. **Database → Connect → Drivers** → copy the connection string. It looks like:
   ```
   mongodb+srv://<username>:<password>@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority
   ```
   Replace `<username>`/`<password>` with the real values from step 4, and add a database name before the `?`, e.g.:
   ```
   mongodb+srv://nedulib_app:yourpassword@cluster0.xxxxx.mongodb.net/nedulib?retryWrites=true&w=majority
   ```
   This full string is your `MONGODB_URI`.

## 2. Create a free Brevo account (for sending email)

NeduLib sends email (new-registration alerts to admins, approval/rejection notices, due-date
reminders, payment receipts, etc.) through [Brevo](https://www.brevo.com)'s transactional email API.

This used to be your own Gmail account over SMTP — that no longer works on Render's free web-service
tier, because Render blocks **all** outbound SMTP traffic (ports 25, 465, and 587) on that tier to
prevent abuse. Brevo's API sends over plain HTTPS (port 443) instead, which isn't blocked, so this
needs no Render plan upgrade. Brevo's free plan sends up to 300 emails/day forever, with no credit
card required — comfortably more than a family library needs.

1. Go to [brevo.com](https://www.brevo.com), sign up for a free account (no credit card needed).
2. **Senders, Domains & Dedicated IPs → Senders → Add a Sender.** Enter the email address you want
   NeduLib's mail to come from — your own Gmail address (e.g. `sreenedumpally@gmail.com`) is fine,
   since Brevo supports verifying a single sender address without owning a custom domain. Brevo
   emails that address a confirmation link; click it to verify.
3. **Settings (your profile icon, top right) → SMTP & API → API Keys → Generate a new API key.**
   Name it "NeduLib" and copy the key immediately (Brevo won't show it again) — this is your
   `BREVO_API_KEY`.

## 3. Deploy the backend to Render

1. Push this project to a GitHub repository (or upload it directly — Render also supports deploying from a zip via "Public Git Repository" with a repo URL, but GitHub is easiest).
2. Go to [render.com](https://render.com), sign up, **New → Web Service**, connect your repository.
   - If you'd rather skip manual field-filling, Render can read the included `render.yaml` automatically via **New → Blueprint** instead.
3. Settings:
   - **Runtime**: Node
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Instance Type**: Free
4. Under **Environment**, add these variables (see `.env.example` for the full list and descriptions):

   | Key | Value |
   |---|---|
   | `MONGODB_URI` | the connection string from step 1 |
   | `JWT_ACCESS_SECRET` | a long random string — generate with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
   | `JWT_REFRESH_SECRET` | a different long random string, same way |
   | `BREVO_API_KEY` | the API key from step 2 |
   | `BREVO_SENDER_EMAIL` | the sender address you verified in step 2, e.g. `sreenedumpally@gmail.com` |
   | `BREVO_SENDER_NAME` | `NeduLib` (optional — this is what the name defaults to if left unset) |
   | `ADMIN_NOTIFY_EMAILS` | `sreenedumpally@gmail.com` (comma-separate more admins later) |
   | `PUBLIC_APP_URL` | your Render URL once known, e.g. `https://nedulib.onrender.com` (you can fill this in after the first deploy, then redeploy) |
   | `NODE_ENV` | `production` |
   | `TIMEZONE` | `Asia/Kolkata` |

5. **Create Web Service**. Render builds and starts it — watch the logs for `[nedulib] listening on port ...` and `[mongo] connected to nedulib`. If you see a MongoDB connection error instead, double-check the connection string and that Network Access allows `0.0.0.0/0`.

Render's free tier spins the service down after 15 minutes of no traffic and takes ~30–60 seconds to
wake back up on the next request — normal for a family-scale app, just expect the first visit after a
quiet period to feel slow once.

## 4. Create the first administrator

There's no admin yet to approve anyone, so the very first admin has to be created directly, once.
There are two ways — pick whichever is easier for you; both do the same thing.

### Option A — through the website itself (no terminal needed)

1. Make sure you set a `SETUP_TOKEN` environment variable on Render (see the table in step 4 below) — any long random value, it's just a one-time password for this one page.
2. Visit `https://<your-render-url>/#/setup`.
3. Enter that setup key, plus your name, mobile number, email, and a password.
4. Submit — you're now the first administrator, assigned `NEDU_0001`. Sign in normally from then on.

This page checks that no administrator already exists every time, so it automatically and permanently
disables itself the moment the first one is created — nobody else can use it afterwards, with or
without the key, so there's nothing to go back and remove.

### Option B — a one-time local script (if you're comfortable with a terminal)

1. On your own computer, with Node installed, clone the same project and run `npm install`.
2. Create a local `.env` file (copy `.env.example`) and set at least `MONGODB_URI` to the same Atlas connection string from step 1.
3. Run:
   ```
   ADMIN_MOBILE="9876543210" ADMIN_PASSWORD="choose-a-strong-password" npm run seed
   ```
   (You can also set `ADMIN_FULLNAME` and `ADMIN_EMAIL`; they default to Sreekumar Nedumpally's details.) This also seeds the four family homes (KPM/VNLY/SKP/DLHY) and the starter categories if they don't already exist.
4. The script prints the new administrator's mobile number and library user number (e.g. `NEDU_0001`).

Either way: from then on, that administrator can approve every other family member's registration
from the website itself — this step is only ever needed once.

## 5. Configure UPI payments (optional)

Once signed in as admin, go to **System → Library Policies** and fill in your UPI VPA (e.g.
`yourname@okhdfcbank`) and payee name. This turns on a "Pay by UPI" option (QR code + deep link) for
members with outstanding fines. Leave it blank for now if you're not ready — members will simply be
told to contact an administrator to arrange payment, and nothing else breaks.

## 6. Known limitations (and how to remove them later)

1. **Payment confirmation is manual.** A member who pays by UPI types in their reference/UTR number; an administrator checks it against their bank and clicks "Confirm" under **Fines & Payments → Payments**. True automatic verification needs a payment gateway webhook (e.g. Razorpay), which is a small addition on top of the existing `Payment` model and doesn't require touching anything else.
2. **Render's free tier sleeps when idle.** The app wakes on the next request automatically; there's no data loss, just a brief delay. Upgrading to Render's lowest paid tier (a few dollars a month) removes the sleep entirely, if that delay ever bothers the family.

## 6a. Turn on daily due-date/overdue reminder emails

The route exists (`POST /api/internal/run-reminders`) — it just needs something to call it once a day, since Render's free web service can't run its own background timer. Two options:

**Option A — Render Cron Job (recommended, a few minutes):**

1. Set an `INTERNAL_CRON_SECRET` environment variable on the **NeduLib** web service — any long random value (same idea as `SETUP_TOKEN`, just for this one internal route).
2. On Render, **New → Cron Job**. Connect the same repository.
3. **Schedule**: `0 3 * * *` (3 AM UTC ≈ 8:30 AM IST — adjust to taste).
4. **Command**: a one-liner that POSTs to the route with the secret header, e.g.
   ```
   curl -X POST -H "x-internal-secret: $INTERNAL_CRON_SECRET" https://<your-render-url>/api/internal/run-reminders
   ```
   Add `INTERNAL_CRON_SECRET` as an environment variable on the Cron Job too (same value as the web service), so `$INTERNAL_CRON_SECRET` resolves.
5. That's it — each run emails members whose loans are due in `reminderDaysBefore` days (default 3) exactly once, and anyone currently overdue at most once per calendar day, so running it more than once a day is harmless.

**Option B — any outside scheduler** (a phone shortcut, a free cron-ping service, etc.) that can send one HTTPS POST a day with that same header — the route doesn't care who calls it, only that the secret matches.

Until `INTERNAL_CRON_SECRET` is set, the route stays disabled (returns 503) — nothing to accidentally expose.

## 6b. Set your UPI VPA for fine payments

Sign in as admin → **System → Library Policies** → enter your UPI VPA (e.g. `9544598198@ybl`) and payee name, then save. The "Pay by UPI" screen a member sees for an outstanding fine will immediately show a scannable QR code (not just a link) built from that VPA — nothing else to configure.

## 7. Verification checklist

- [ ] Register a new account on the live site.
- [ ] Check that `sreenedumpally@gmail.com` received a "new member awaiting approval" email.
- [ ] Sign in as admin → **Users → Pending Verification** → Approve → confirm a `NEDU_0001`-style number is assigned, and the member receives an "account approved" email.
- [ ] Sign in as that new member and confirm login now works.
- [ ] **Inventory → Add Item** → add a title with 1-2 copies → confirm QR codes like `KPM00001` are generated.
- [ ] Open a copy's QR label, confirm the printable sticker (house name + gold patterns top/bottom) renders, and print preview looks right.
- [ ] As the member, **Scan & Borrow** (camera or manual code entry) to check out that item.
- [ ] As admin, **Circulation → Return Item**, scan it back in with no fine (on time).
- [ ] Try to check out a 4th item as a member already holding 3 — confirm it's blocked.
- [ ] Run an **Issues** report and export it as CSV.

If every box checks out, NeduLib is ready for real family use on this architecture.

---

Questions or issues: contact Sreekumar Nedumpally — sreenedumpally@gmail.com.
