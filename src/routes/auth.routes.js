'use strict';
const router = require('express').Router();
const authService = require('../services/authService');
const config = require('../config');
const User = require('../models/User');
const { requireAuth } = require('../middleware/auth');
const { authLimiter } = require('../middleware/rateLimit');
const { signAccessToken } = require('../lib/security');

// No maxAge/expires on purpose: a session cookie is cleared by the browser once it is fully closed
// (not just one tab), which is the closest equivalent a plain cookie can give us to "signed out when
// you close the browser". The JWT itself still carries its own short absolute expiry (see
// config.jwt.accessTtl) as a hard backstop; /auth/touch (below) slides that expiry forward while the
// user is actively using the app, so genuine activity is never interrupted by the hard cap.
const COOKIE_OPTS = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' };

router.post('/register', authLimiter, async (req, res, next) => {
  try {
    const result = await authService.register(req.body || {});
    res.status(201).json({ ok: true, status: result.status, message: 'Registration received. An administrator will review it and you will get an email once access is granted.' });
  } catch (err) { next(err); }
});

router.post('/login', authLimiter, async (req, res, next) => {
  try {
    const { mobile, password } = req.body || {};
    const { user, accessToken } = await authService.login(mobile, password);
    res.cookie('nl_access', accessToken, COOKIE_OPTS);
    res.json({ ok: true, accessToken, user: publicUser(user) });
  } catch (err) { next(err); }
});

router.post('/forgot-password', authLimiter, async (req, res, next) => {
  try { res.json(await authService.requestPasswordReset(req.body?.mobile)); } catch (err) { next(err); }
});

router.post('/reset-password', authLimiter, async (req, res, next) => {
  try {
    const { mobile, token, password, confirmPassword } = req.body || {};
    res.json(await authService.resetPassword(mobile, token, password, confirmPassword));
  } catch (err) { next(err); }
});

router.get('/setup-status', async (_req, res, next) => {
  try {
    const anyAdmin = await User.exists({ role: 'admin' });
    res.json({ available: !!config.setupToken && !anyAdmin });
  } catch (err) { next(err); }
});

router.post('/bootstrap-admin', authLimiter, async (req, res, next) => {
  try {
    const admin = await authService.bootstrapFirstAdmin(req.body || {});
    res.status(201).json({ ok: true, libraryUserNumber: admin.libraryUserNumber, message: 'Administrator account created — you can now sign in.' });
  } catch (err) { next(err); }
});

router.post('/logout', (req, res) => {
  res.clearCookie('nl_access');
  res.json({ ok: true });
});

// Called periodically by the frontend's idle-activity tracker while the user is genuinely active, so
// a 30-minute hard token expiry never interrupts someone who is still using the app — only real
// inactivity (tracked client-side) or closing the browser ends the session early. Re-signs a fresh
// token for the same user/role/status rather than trusting anything from the request body.
router.post('/touch', requireAuth, (req, res) => {
  const accessToken = signAccessToken(req.user);
  res.cookie('nl_access', accessToken, COOKIE_OPTS);
  res.json({ ok: true });
});

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id).lean();
    res.json({ user: publicUser(user) });
  } catch (err) { next(err); }
});

function publicUser(u) {
  return {
    id: u._id, fullName: u.fullName, mobile: u.mobile, email: u.email, role: u.role, status: u.status,
    libraryUserNumber: u.libraryUserNumber, homeId: u.homeId, address: u.address, activeLoanCount: u.activeLoanCount,
    manageHomeId: u.manageHomeId || null,
  };
}

module.exports = router;
