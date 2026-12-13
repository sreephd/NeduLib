'use strict';
require('dotenv').config();

function required(name, fallback) {
  const v = process.env[name];
  if (v !== undefined && v !== '') return v;
  if (fallback !== undefined) return fallback;
  // Don't crash local tooling (e.g. tests) that supply their own URI; routes that truly need the
  // value will fail loudly and specifically instead.
  return undefined;
}

const config = {
  env: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 10000,
  mongoUri: required('MONGODB_URI'),
  jwt: {
    accessSecret: required('JWT_ACCESS_SECRET', 'dev-only-insecure-access-secret'),
    refreshSecret: required('JWT_REFRESH_SECRET', 'dev-only-insecure-refresh-secret'),
    accessTtl: '30m',
    refreshTtl: '30d',
  },
  // Outbound email now goes through Brevo's HTTP transactional-email API, not SMTP. Render's free
  // web-service tier blocks all outbound SMTP traffic on ports 25/465/587 (confirmed against
  // Render's own changelog — this policy has been in effect since September 2025), which is why
  // every Gmail-SMTP mail reliability fix made earlier (connection pooling, timeouts, the From-
  // address fix) never actually worked: the connection itself never left the box, every attempt
  // failed with a plain connection timeout, and the admin-visible Mail Log (System → Mail Log)
  // confirmed exactly that pattern. Brevo's API is plain HTTPS (port 443), which the free tier does
  // not block, so no Render plan upgrade is required. See SETUP.md for how to get an API key and
  // verify a sender address (Brevo supports verifying a single email address like a Gmail account —
  // no custom domain needed, which matters since NeduLib runs on a nedulib.onrender.com address).
  brevo: {
    apiKey: process.env.BREVO_API_KEY || '',
    senderEmail: process.env.BREVO_SENDER_EMAIL || '',
    senderName: process.env.BREVO_SENDER_NAME || 'NeduLib',
  },
  adminNotifyEmails: (process.env.ADMIN_NOTIFY_EMAILS || 'sreenedumpally@gmail.com')
    .split(',').map((s) => s.trim()).filter(Boolean),
  publicAppUrl: process.env.PUBLIC_APP_URL || 'http://localhost:10000',
  timezone: process.env.TIMEZONE || 'Asia/Kolkata',

  // One-time web-based "create the first administrator" setup. Set this to a long random value in
  // your environment variables, visit /#/setup, enter it once, and the account is created — no
  // terminal or local Node.js install needed. See SETUP.md §4. Leave unset to disable the route.
  setupToken: process.env.SETUP_TOKEN || '',

  // Shared secret for the internal /api/internal/run-reminders endpoint, meant to be hit once a day
  // by a Render Cron Job (or any other external scheduler) — there is no user session to check, so
  // this header-based secret stands in for auth. Leave unset to keep the route disabled. See SETUP.md.
  internalCronSecret: process.env.INTERNAL_CRON_SECRET || '',

  // ---- Library policy defaults (admin can override at runtime via Policy collection) ----
  policy: {
    loanDays: 30,
    maxActiveLoans: 3,
    finePerDay: 5,
    renewalDays: 5,
    reminderDaysBefore: 3,
    libraryName: 'NeduLib — Nedumpally Family Library',
    maxActiveReservations: 3,
    reservationHoldHours: 48,
  },
  codeMaxLen: 8,
};

module.exports = config;
