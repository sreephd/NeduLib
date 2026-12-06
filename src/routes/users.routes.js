'use strict';
const router = require('express').Router();
const validator = require('validator');
const User = require('../models/User');
const Payment = require('../models/Payment');
const Loan = require('../models/Loan');
const Home = require('../models/Home');
const authService = require('../services/authService');
const reportsService = require('../services/reportsService');
const { requireAuth, requireAdmin, requireStaff } = require('../middleware/auth');
const { assertInScope } = require('../lib/scope');
const { Notify } = require('../lib/mailer');
const { Errors } = require('../lib/errors');
const { logAudit } = require('../lib/audit');

router.get('/', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const q = {};
    if (req.query.status) {
      // Deleted members are hidden from every ordinary listing (All/Pending/Active/Suspended) — a
      // deleted entry should not reappear in "All Users" once removed. They're only visible through
      // the dedicated "Deleted Users" view, which is main-admin-only (restoring/deleting is already
      // admin-only; this keeps viewing who's been deleted the same way).
      if (req.query.status === 'deleted' && req.user.role !== 'admin') {
        throw Errors.forbidden('Only the main administrator can view deleted members.');
      }
      q.status = req.query.status;
    } else {
      q.status = { $ne: 'deleted' };
    }
    if (req.query.search) {
      const re = new RegExp(req.query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      q.$or = [{ fullName: re }, { mobile: re }, { email: re }, { libraryUserNumber: re }];
    }
    // A sub-admin only ever sees members whose own home association matches the home they manage —
    // this always overrides any homeId the client might (mistakenly) send.
    if (req.scopeHomeId) q.homeId = req.scopeHomeId;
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

router.get('/:id', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const u = await User.findById(req.params.id).lean();
    if (!u) throw Errors.notFound('That member was not found.');
    assertInScope(req, u.homeId, 'You can only view members of your assigned home.');
    res.json({ user: stripSecrets(u) });
  } catch (err) { next(err); }
});

router.post('/:id/approve', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const target = await User.findById(req.params.id).lean();
    if (!target) throw Errors.notFound('That member was not found.');
    assertInScope(req, target.homeId, 'You can only approve members of your assigned home.');
    const user = await authService.approve(req.user, req.params.id);
    res.json({ user: stripSecrets(user.toObject()) });
  } catch (err) { next(err); }
});

router.post('/:id/reject', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const target = await User.findById(req.params.id).lean();
    if (!target) throw Errors.notFound('That member was not found.');
    assertInScope(req, target.homeId, 'You can only reject members of your assigned home.');
    const user = await authService.reject(req.user, req.params.id, req.body?.reason);
    res.json({ user: stripSecrets(user.toObject()) });
  } catch (err) { next(err); }
});

router.post('/:id/suspend', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const u = await User.findById(req.params.id);
    if (!u) throw Errors.notFound('That member was not found.');
    assertInScope(req, u.homeId, 'You can only suspend members of your assigned home.');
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

router.post('/:id/reactivate', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const u = await User.findById(req.params.id);
    if (!u) throw Errors.notFound('That member was not found.');
    assertInScope(req, u.homeId, 'You can only reactivate members of your assigned home.');
    const oldValue = { status: u.status };
    u.status = 'active';
    await u.save();
    await logAudit({ actor: req.user, action: 'user.reactivated', entityType: 'user', entityId: u._id, oldValue, newValue: { status: 'active' } });
    res.json({ user: stripSecrets(u.toObject()) });
  } catch (err) { next(err); }
});

/** Role changes (including promoting/demoting a sub-admin) are main-admin-only, even for a sub-admin
 *  acting on a member of their own home — this is the one lever that could otherwise be used to
 *  escalate privileges, so it deliberately stays out of reach of requireStaff. */
router.patch('/:id/role', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const { role, homeId } = req.body || {};
    if (!['user', 'admin', 'subadmin'].includes(role)) throw Errors.badRequest('Role must be "user", "admin", or "subadmin".');
    const u = await User.findById(req.params.id);
    if (!u) throw Errors.notFound('That member was not found.');
    if (u.role === 'admin' && role !== 'admin') {
      const activeAdmins = await User.countDocuments({ role: 'admin', status: 'active' });
      if (activeAdmins <= 1) throw Errors.conflict('Cannot demote the last administrator.', 'LAST_ADMIN');
    }
    let manageHomeId = null;
    if (role === 'subadmin') {
      if (!homeId) throw Errors.badRequest('Please choose which home this sub-administrator will manage.');
      const home = await Home.findById(homeId).lean();
      if (!home || !home.isActive) throw Errors.badRequest('Please choose a valid, active home.');
      manageHomeId = home._id;
    }
    const oldValue = { role: u.role, manageHomeId: u.manageHomeId };
    u.role = role;
    u.manageHomeId = manageHomeId;
    await u.save();
    await logAudit({ actor: req.user, action: 'user.role_changed', entityType: 'user', entityId: u._id, oldValue, newValue: { role, manageHomeId } });
    res.json({ user: stripSecrets(u.toObject()) });
  } catch (err) { next(err); }
});

/** Soft-delete only (see User.js's `status:'deleted'` comment) — loan/fine/payment history is left
 *  completely untouched so every report/history view keeps working; the member is just hidden from
 *  the normal Pending/Active/Suspended lists and can no longer log in. Admin-only, like role changes,
 *  and reversible via /:id/restore below. Blocked while the member still has an active loan, so a
 *  physical item can never become un-returnable because its borrower's account was deleted. */
router.delete('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const u = await User.findById(req.params.id);
    if (!u) throw Errors.notFound('That member was not found.');
    if (u.status === 'deleted') return res.json({ user: stripSecrets(u.toObject()) }); // idempotent
    if (u.role === 'admin') {
      const activeAdmins = await User.countDocuments({ role: 'admin', status: 'active' });
      if (activeAdmins <= 1) throw Errors.conflict('Cannot delete the last administrator.', 'LAST_ADMIN');
    }
    const activeLoans = await Loan.countDocuments({ userId: u._id, status: 'active' });
    if (activeLoans > 0) throw Errors.conflict(`This member has ${activeLoans} active loan(s). Please process their return(s) first.`, 'HAS_ACTIVE_LOANS');
    const oldValue = { status: u.status };
    u.status = 'deleted';
    u.deletedAt = new Date();
    u.deletedBy = req.user._id;
    await u.save();
    await logAudit({ actor: req.user, action: 'user.deleted', entityType: 'user', entityId: u._id, oldValue, newValue: { status: 'deleted' } });
    res.json({ user: stripSecrets(u.toObject()) });
  } catch (err) { next(err); }
});

/** Admin-only: directly correct a member's email or library user number — e.g. a typo at
 *  registration, or a mis-assigned/duplicate number spotted later — without going through any other
 *  flow. Kept main-admin-only like role changes and deletion, since both fields are otherwise
 *  system-managed (email normally only changes via the member's own profile; libraryUserNumber is
 *  normally only assigned once, at approval). Reached from the All Users bulk-selection toolbar. */
router.patch('/:id/admin-edit', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const { email, libraryUserNumber } = req.body || {};
    if (email === undefined && libraryUserNumber === undefined) {
      throw Errors.badRequest('Please provide an email or library user number to update.');
    }
    const u = await User.findById(req.params.id);
    if (!u) throw Errors.notFound('That member was not found.');
    const oldValue = { email: u.email, libraryUserNumber: u.libraryUserNumber };
    const newValue = {};
    if (email !== undefined) {
      const trimmed = String(email).trim().toLowerCase();
      if (!trimmed || !validator.isEmail(trimmed)) throw Errors.badRequest('Please enter a valid email address.');
      u.email = trimmed;
      newValue.email = trimmed;
    }
    if (libraryUserNumber !== undefined) {
      const trimmed = String(libraryUserNumber).trim();
      if (!trimmed) throw Errors.badRequest('Library user number cannot be blank — use Delete instead if this member should no longer have one.');
      const clash = await User.findOne({ libraryUserNumber: trimmed, _id: { $ne: u._id } }).lean();
      if (clash) throw Errors.conflict('That library user number is already assigned to someone else.', 'DUPLICATE');
      u.libraryUserNumber = trimmed;
      newValue.libraryUserNumber = trimmed;
    }
    await u.save();
    await logAudit({ actor: req.user, action: 'user.admin_edited', entityType: 'user', entityId: u._id, oldValue, newValue });
    res.json({ user: stripSecrets(u.toObject()) });
  } catch (err) { next(err); }
});

router.post('/:id/restore', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const u = await User.findById(req.params.id);
    if (!u) throw Errors.notFound('That member was not found.');
    if (u.status !== 'deleted') throw Errors.conflict('This member has not been deleted.', 'NOT_DELETED');
    const oldValue = { status: u.status };
    u.status = u.libraryUserNumber ? 'active' : 'pending';
    u.deletedAt = null;
    u.deletedBy = null;
    await u.save();
    await logAudit({ actor: req.user, action: 'user.restored', entityType: 'user', entityId: u._id, oldValue, newValue: { status: u.status } });
    res.json({ user: stripSecrets(u.toObject()) });
  } catch (err) { next(err); }
});

/** Manually re-sends whichever notification email fits this member's current status — recovery path
 *  for a mail that was slow/lost (see the mailer reliability work alongside this route) without
 *  needing to understand or reproduce the original failure. */
router.post('/:id/resend-notification', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const u = await User.findById(req.params.id).lean();
    if (!u) throw Errors.notFound('That member was not found.');
    assertInScope(req, u.homeId, 'You can only resend notifications for members of your assigned home.');
    let sent = 'nothing to resend for this status';
    if (u.status === 'pending') {
      const payment = await Payment.findOne({ userId: u._id, purpose: 'registration' }).sort({ createdAt: -1 }).lean();
      await Notify.adminNewRegistration(u, payment ? { amount: payment.amount, reference: payment.reference } : null);
      sent = 'admin registration-notification email';
    } else if (u.status === 'active' && u.libraryUserNumber) {
      await Notify.userApproved(u);
      sent = 'member approval email';
    } else if (u.status === 'rejected') {
      await Notify.userRejected(u, u.rejectedReason);
      sent = 'member rejection email';
    }
    await logAudit({ actor: req.user, action: 'user.notification_resent', entityType: 'user', entityId: u._id, newValue: { sent } });
    res.json({ ok: true, sent });
  } catch (err) { next(err); }
});

router.get('/:id/history', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const target = await User.findById(req.params.id).lean();
    if (!target) throw Errors.notFound('That member was not found.');
    assertInScope(req, target.homeId, 'You can only view borrowing history for members of your assigned home.');
    res.json(await reportsService.userHistoryReport(req.params.id));
  } catch (err) { next(err); }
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
