'use strict';
const router = require('express').Router();
const User = require('../models/User');
const Payment = require('../models/Payment');
const authService = require('../services/authService');
const reportsService = require('../services/reportsService');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { Errors } = require('../lib/errors');
const { logAudit } = require('../lib/audit');

router.get('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const q = {};
    if (req.query.status) q.status = req.query.status;
    if (req.query.search) {
      const re = new RegExp(req.query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      q.$or = [{ fullName: re }, { mobile: re }, { email: re }, { libraryUserNumber: re }];
    }
    const users = await User.find(q).sort({ createdAt: -1 }).limit(500).lean();
    // Attach each member's registration-fee payment (if any), newest first, so Pending Verification
    // can show whether it's been paid/confirmed without a separate trip to Fines & Payments.
    const regPayments = await Payment.find({ userId: { $in: users.map((u) => u._id) }, purpose: 'registration' })
      .sort({ createdAt: -1 }).lean();
    const byUser = {};
    for (const p of regPayments) { const k = String(p.userId); if (!byUser[k]) byUser[k] = p; }
    const withPayments = users.map((u) => ({ ...u, registrationPayment: byUser[String(u._id)] || null }));
    res.json({ users: withPayments.map(stripSecrets) });
  } catch (err) { next(err); }
});

router.get('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const u = await User.findById(req.params.id).lean();
    if (!u) throw Errors.notFound('That member was not found.');
    res.json({ user: stripSecrets(u) });
  } catch (err) { next(err); }
});

router.post('/:id/approve', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const user = await authService.approve(req.user, req.params.id);
    res.json({ user: stripSecrets(user.toObject()) });
  } catch (err) { next(err); }
});

router.post('/:id/reject', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const user = await authService.reject(req.user, req.params.id, req.body?.reason);
    res.json({ user: stripSecrets(user.toObject()) });
  } catch (err) { next(err); }
});

router.post('/:id/suspend', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const u = await User.findById(req.params.id);
    if (!u) throw Errors.notFound('That member was not found.');
    if (u.role === 'admin') {
      const activeAdmins = await User.countDocuments({ role: 'admin', status: 'active' });
      if (activeAdmins <= 1) throw Errors.conflict('Cannot suspend the last active administrator.', 'LAST_ADMIN');
    }
    const oldValue = { status: u.status };
    u.status = 'suspended';
    await u.save();
    await logAudit({ actor: req.user, action: 'user.suspended', entityType: 'user', entityId: u._id, oldValue, newValue: { status: 'suspended' } });
    res.json({ user: stripSecrets(u.toObject()) });
  } catch (err) { next(err); }
});

router.post('/:id/reactivate', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const u = await User.findById(req.params.id);
    if (!u) throw Errors.notFound('That member was not found.');
    const oldValue = { status: u.status };
    u.status = 'active';
    await u.save();
    await logAudit({ actor: req.user, action: 'user.reactivated', entityType: 'user', entityId: u._id, oldValue, newValue: { status: 'active' } });
    res.json({ user: stripSecrets(u.toObject()) });
  } catch (err) { next(err); }
});

router.patch('/:id/role', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const { role } = req.body || {};
    if (!['user', 'admin'].includes(role)) throw Errors.badRequest('Role must be "user" or "admin".');
    const u = await User.findById(req.params.id);
    if (!u) throw Errors.notFound('That member was not found.');
    if (u.role === 'admin' && role === 'user') {
      const activeAdmins = await User.countDocuments({ role: 'admin', status: 'active' });
      if (activeAdmins <= 1) throw Errors.conflict('Cannot demote the last administrator.', 'LAST_ADMIN');
    }
    const oldValue = { role: u.role };
    u.role = role;
    await u.save();
    await logAudit({ actor: req.user, action: 'user.role_changed', entityType: 'user', entityId: u._id, oldValue, newValue: { role } });
    res.json({ user: stripSecrets(u.toObject()) });
  } catch (err) { next(err); }
});

router.get('/:id/history', requireAuth, requireAdmin, async (req, res, next) => {
  try { res.json(await reportsService.userHistoryReport(req.params.id)); } catch (err) { next(err); }
});

// ---- self-service profile (any signed-in, active user) ----
router.patch('/me/profile', requireAuth, async (req, res, next) => {
  try {
    const allowed = ['fullName', 'email', 'address', 'homeId'];
    const patch = {};
    for (const k of allowed) if (req.body[k] !== undefined) patch[k] = req.body[k];
    const u = await User.findByIdAndUpdate(req.user._id, patch, { new: true, runValidators: true });
    res.json({ user: stripSecrets(u.toObject()) });
  } catch (err) { next(err); }
});

function stripSecrets(u) {
  const { passwordHash, resetTokenHash, resetTokenExpires, failedLoginCount, lockedUntil, ...rest } = u;
  return rest;
}

module.exports = router;
