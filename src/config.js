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
  smtp: {
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT) || 465,
    secure: (process.env.SMTP_SECURE ?? 'true') === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
  },
  // IMPORTANT: Gmail's SMTP relay (smtp.gmail.com) checks the "From" header against the authenticated
  // account and, for a From address on a domain it has no record of at all (like the placeholder
  // below), will reliably refuse or bounce the send — this is a *systematic* failure (every single
  // email), not an occasional one, which is exactly the pattern of "message(s) haven't gone out" that
  // never clears on its own. If MAIL_FROM isn't explicitly set, default to the authenticated SMTP_USER
  // address itself (always accepted) rather than a fake domain, so a forgotten MAIL_FROM env var can
  // no longer silently break every outgoing email.
  mailFrom: process.env.MAIL_FROM || (process.env.SMTP_USER ? `NeduLib <${process.env.SMTP_USER}>` : 'NeduLib <no-reply@nedulib.local>'),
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
