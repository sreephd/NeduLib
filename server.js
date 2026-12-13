'use strict';
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const path = require('path');

const config = require('./src/config');
const { connectDb, fixLibraryUserNumberNulls, hardDeleteSoftDeletedUsers, resetPreBrevoMailFailures } = require('./src/db');
const { retryFailedMail } = require('./src/lib/mailer');
const { attachUser } = require('./src/middleware/auth');
const { apiLimiter } = require('./src/middleware/rateLimit');
const { notFoundHandler, errorHandler } = require('./src/middleware/errorHandler');

const authRoutes = require('./src/routes/auth.routes');
const usersRoutes = require('./src/routes/users.routes');
const homesRoutes = require('./src/routes/homes.routes');
const categoriesRoutes = require('./src/routes/categories.routes');
const itemsRoutes = require('./src/routes/items.routes');
const copiesRoutes = require('./src/routes/copies.routes');
const loansRoutes = require('./src/routes/loans.routes');
const { finesRouter, paymentsRouter } = require('./src/routes/fines.routes');
const reportsRoutes = require('./src/routes/reports.routes');
const miscRoutes = require('./src/routes/misc.routes');
const internalRoutes = require('./src/routes/internal.routes');
const lookupRoutes = require('./src/routes/lookup.routes');
const reservationsRoutes = require('./src/routes/reservations.routes');
const recommendationsRoutes = require('./src/routes/recommendations.routes');
const { expireStaleHolds } = require('./src/services/reservationsService');

function createApp() {
  const app = express();
  app.disable('x-powered-by');

  app.use(helmet({
    contentSecurityPolicy: false, // the SPA loads a couple of CDN scripts (QR/chart libs); see public/index.html
  }));
  app.use(cors({ origin: true, credentials: true }));
  // Raised from 1mb to fit a resized/compressed item photo (a base64 data: URI, see Add/Edit Item in
  // app.js — client-side resize keeps these well under 1mb, this just leaves headroom).
  app.use(express.json({ limit: '3mb' }));
  app.use(cookieParser());
  if (config.env !== 'test') app.use(morgan(config.env === 'production' ? 'tiny' : 'dev'));
  app.use(attachUser);
  app.use('/api', apiLimiter);

  app.use('/api/auth', authRoutes);
  app.use('/api/users', usersRoutes);
  app.use('/api/homes', homesRoutes);
  app.use('/api/categories', categoriesRoutes);
  app.use('/api/items', itemsRoutes);
  app.use('/api/copies', copiesRoutes);
  app.use('/api/loans', loansRoutes);
  app.use('/api/reservations', reservationsRoutes);
  app.use('/api/recommendations', recommendationsRoutes);
  app.use('/api/fines', finesRouter);
  app.use('/api/payments', paymentsRouter);
  app.use('/api/reports', reportsRoutes);
  app.use('/api/lookup', lookupRoutes);
  app.use('/api', miscRoutes);
  app.use('/api', internalRoutes);

  app.get('/api/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
  app.use('/api', notFoundHandler);

  // Serve the frontend (one combined deployment — see SETUP.md).
  const publicDir = path.join(__dirname, 'public');
  app.use(express.static(publicDir, { maxAge: config.env === 'production' ? '1h' : 0 }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  app.use(errorHandler);
  return app;
}

async function main() {
  await connectDb();
  // One-time data fix for a registration bug — see src/db.js for the full explanation. Safe to run
  // on every boot; it only does work the first time after this fix is deployed.
  await fixLibraryUserNumberNulls().catch((err) => console.error('[migrate] libraryUserNumber fix failed:', err.message));
  // One-time cleanup for the switch from soft-delete to permanent delete — see src/db.js for why.
  await hardDeleteSoftDeletedUsers().catch((err) => console.error('[migrate] hardDeleteSoftDeletedUsers failed:', err.message));
  // One-time retry reset for mail failures that happened before the Gmail SMTP → Brevo swap — see
  // src/db.js for why those are worth a fresh chance rather than staying stuck at their old ceiling.
  await resetPreBrevoMailFailures().catch((err) => console.error('[migrate] resetPreBrevoMailFailures failed:', err.message));
  const app = createApp();
  app.listen(config.port, () => console.log(`[nedulib] listening on port ${config.port} (${config.env})`));

  // Automatic recovery for emails that failed to send (SMTP hiccup, transient network stall, etc.) —
  // see src/models/MailLog.js and src/lib/mailer.js's retryFailedMail() for the full story. Runs
  // every 10 minutes for as long as the process stays up; .unref() so it never keeps the process
  // alive on its own (tests/CLI scripts that import server.js without calling main() are unaffected).
  if (config.env !== 'test') {
    setInterval(() => { retryFailedMail().catch((err) => console.error('[mailer] retry pass failed:', err.message)); }, 10 * 60 * 1000).unref();
  }

  // Reservations/waiting-list: a copy held for a member who never collects it needs to cascade to the
  // next person in line on its own — see reservationsService.expireStaleHolds for the full reasoning.
  // Every 15 minutes is frequent enough that a lapsed hold never sits idle for long, without adding
  // meaningful load.
  if (config.env !== 'test') {
    setInterval(() => { expireStaleHolds().catch((err) => console.error('[reservations] expiry sweep failed:', err.message)); }, 15 * 60 * 1000).unref();
  }
}

if (require.main === module) {
  main().catch((err) => { console.error('[nedulib] fatal startup error:', err); process.exit(1); });
}

module.exports = { createApp };
