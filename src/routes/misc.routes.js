'use strict';
const router = require('express').Router();
const Notification = require('../models/Notification');
const AuditLog = require('../models/AuditLog');
const ContactMessage = require('../models/ContactMessage');
const SiteFeedback = require('../models/SiteFeedback');
const User = require('../models/User');
const Item = require('../models/Item');
const Copy = require('../models/Copy');
const Loan = require('../models/Loan');
const Fine = require('../models/Fine');
const Home = require('../models/Home');
const Category = require('../models/Category');
const MailLog = require('../models/MailLog');
const Reservation = require('../models/Reservation');
const { getPolicy, Policy } = require('../models/Policy');
const { requireAuth, requireAdmin, requireStaff } = require('../middleware/auth');
const { homeCopyCodes, homeUserIds } = require('../lib/scope');
const { todayLocal } = require('../lib/time');
const { logAudit } = require('../lib/audit');
const { Errors } = require('../lib/errors');
const validator = require('validator');

// ---- notifications ----
router.get('/notifications/mine', requireAuth, async (req, res, next) => {
  try { res.json({ notifications: await Notification.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(100).lean() }); } catch (err) { next(err); }
});
router.patch('/notifications/:id/read', requireAuth, async (req, res, next) => {
  try {
    await Notification.updateOne({ _id: req.params.id, userId: req.user._id }, { $set: { read: true } });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ---- audit logs (read-only for all admins) ----
router.get('/audit', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const page = Number(req.query.page) || 1;
    const pageSize = Math.min(100, Number(req.query.pageSize) || 50);
    const logs = await AuditLog.find().sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean();
    const total = await AuditLog.countDocuments();
    res.json({ logs, total, page, pageSize });
  } catch (err) { next(err); }
});

// ---- library policy ----
router.get('/policy', async (_req, res, next) => {
  try { res.json({ policy: await getPolicy() }); } catch (err) { next(err); }
});
router.patch('/policy', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const before = await getPolicy();
    const oldValue = before.toObject();
    Object.assign(before, req.body || {});
    await before.save();
    await logAudit({ actor: req.user, action: 'policy.updated', entityType: 'policy', entityId: 'library', oldValue, newValue: req.body });
    res.json({ policy: before });
  } catch (err) { next(err); }
});

// ---- contact / support ----
router.post('/contact', async (req, res, next) => {
  try {
    const { name, email, message } = req.body || {};
    if (!name || !email || !message) throw Errors.badRequest('Please fill in your name, email, and message.');
    if (!validator.isEmail(email)) throw Errors.badRequest('Please enter a valid email address.');
    await ContactMessage.create({ name, email, message });
    res.status(201).json({ ok: true });
  } catch (err) { next(err); }
});
router.get('/contact', requireAuth, requireAdmin, async (_req, res, next) => {
  try { res.json({ messages: await ContactMessage.find().sort({ createdAt: -1 }).limit(200).lean() }); } catch (err) { next(err); }
});

// ---- site-wide suggestion form (footer link / QR on every page) ----
router.post('/site-feedback', async (req, res, next) => {
  try {
    const name = (req.body?.name || '').trim();
    const suggestion = (req.body?.suggestion || '').trim();
    const homeId = req.body?.homeId || null;
    if (!name) throw Errors.badRequest('Please enter your name.');
    const wordCount = (suggestion.match(/\S+/g) || []).length;
    if (!suggestion || wordCount < 10) throw Errors.badRequest('Please write at least 10 words of feedback.');
    let homeLabel = '';
    let resolvedHomeId = null;
    if (homeId) {
      const home = await Home.findById(homeId).lean();
      if (home) { resolvedHomeId = home._id; homeLabel = home.name; }
    }
    const doc = await SiteFeedback.create({ name, homeId: resolvedHomeId, homeLabel, suggestion });
    res.status(201).json({ ok: true, id: doc._id });
  } catch (err) { next(err); }
});
router.get('/site-feedback', requireAuth, requireAdmin, async (_req, res, next) => {
  try { res.json({ items: await SiteFeedback.find().sort({ createdAt: -1 }).limit(500).lean() }); } catch (err) { next(err); }
});

// ---- admin dashboard stats ----
router.get('/stats', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const today = todayLocal();
    const scope = req.scopeHomeId; // null for a full admin, else the sub-admin's one home
    const copyFilter = scope ? { homeId: scope } : {};
    const loanCodeFilter = scope ? { copyId: { $in: await homeCopyCodes(scope) } } : {};
    const userHomeFilter = scope ? { homeId: scope } : {};
    const scopedUserIds = scope ? await homeUserIds(scope) : null;
    const itemIdsAtHome = scope ? await Copy.distinct('itemId', copyFilter) : null;

    const [totalItems, totalCopies, available, issued, overdue, activeUsers, pendingUsers] = await Promise.all([
      scope ? Item.countDocuments({ isActive: true, _id: { $in: itemIdsAtHome } }) : Item.countDocuments({ isActive: true }),
      Copy.countDocuments(copyFilter),
      Copy.countDocuments({ ...copyFilter, status: 'available' }),
      Copy.countDocuments({ ...copyFilter, status: 'issued' }),
      Loan.countDocuments({ status: 'active', dueDate: { $lt: today }, ...loanCodeFilter }),
      User.countDocuments({ status: 'active', ...userHomeFilter }),
      User.countDocuments({ status: 'pending', ...userHomeFilter }),
    ]);
    // Not home-scoped even for a sub-admin's dashboard — a reservation belongs to a title, which (like
    // itemsByCategory below) isn't tied to one home, so this is always the whole library's count.
    const activeReservations = await Reservation.countDocuments({ status: { $in: ['waiting', 'ready'] } });

    const outstandingFinesAgg = await Fine.aggregate([
      { $match: { status: 'unpaid', ...(scope ? { userId: { $in: scopedUserIds.map((id) => new (require('mongoose').Types.ObjectId)(id)) } } : {}) } },
      { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
    ]);
    const outstandingFines = outstandingFinesAgg[0] || { total: 0, count: 0 };

    const homes = scope ? await Home.find({ _id: scope }).lean() : await Home.find().lean();
    let itemsByHome;
    if (scope) {
      itemsByHome = [{ home: homes[0]?.name || 'Your home', count: totalCopies }];
    } else {
      const copiesByHome = await Copy.aggregate([{ $group: { _id: '$homeId', count: { $sum: 1 } } }]);
      const homeMap = Object.fromEntries(homes.map((h) => [String(h._id), h.name]));
      itemsByHome = copiesByHome.map((r) => ({ home: homeMap[String(r._id)] || 'Unknown', count: r.count }));
    }

    const categories = await Category.find().lean();
    const itemsByCategoryAgg = await Item.aggregate([
      { $match: { isActive: true, ...(scope ? { _id: { $in: itemIdsAtHome } } : {}) } },
      { $group: { _id: '$categoryId', count: { $sum: 1 } } },
    ]);
    const catMap = Object.fromEntries(categories.map((c) => [String(c._id), c.name]));
    const itemsByCategory = itemsByCategoryAgg.map((r) => ({ category: catMap[String(r._id)] || 'Uncategorized', count: r.count }));

    const recentIssues = await Loan.find(loanCodeFilter).sort({ createdAt: -1 }).limit(8).populate('itemId', 'title').populate('userId', 'fullName').lean();
    const recentReturns = await Loan.find({ status: 'returned', ...loanCodeFilter }).sort({ returnedAt: -1 }).limit(8).populate('itemId', 'title').populate('userId', 'fullName').lean();

    // 6-month monthly issues/returns trend
    const monthly = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(); d.setMonth(d.getMonth() - i);
      const ym = d.toISOString().slice(0, 7);
      const [iCount, rCount] = await Promise.all([
        Loan.countDocuments({ issuedDate: { $regex: `^${ym}` }, ...loanCodeFilter }),
        Loan.countDocuments({ status: 'returned', returnedDate: { $regex: `^${ym}` }, ...loanCodeFilter }),
      ]);
      monthly.push({ month: ym, issues: iCount, returns: rCount });
    }

    res.json({
      totalItems, totalCopies, available, issued, overdue, activeUsers, pendingUsers,
      outstandingFinesTotal: outstandingFines.total, outstandingFinesCount: outstandingFines.count,
      activeReservations,
      itemsByHome, itemsByCategory, recentIssues, recentReturns, monthly,
    });
  } catch (err) { next(err); }
});

/** Mail delivery diagnostics (main-admin only — email delivery is a whole-system concern, not
 *  per-home, same reasoning as Audit Logs/Library Policies being admin-only). Brevo has no delivery
 *  dashboard surfaced inside NeduLib itself, so this exposes MailLog (see that model) directly,
 *  including the real error text for each failed attempt (see mailer.js's `describeMailError`) — the
 *  admin can read the actual reason a send failed here instead of needing Render's server console.
 *  Previously this was a generic warning card on the main dashboard; moved to its own page since a
 *  count alone wasn't actionable, and the dashboard isn't the place for a growing wall of error text. */
router.get('/mail-log', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [failed, failedOutstanding, failedRecent, sentRecent] = await Promise.all([
      MailLog.find({ status: 'failed' }).sort({ updatedAt: -1 }).limit(100).lean(),
      MailLog.countDocuments({ status: 'failed' }),
      MailLog.countDocuments({ status: 'failed', createdAt: { $gte: since24h } }),
      MailLog.countDocuments({ status: 'sent', sentAt: { $gte: since24h } }),
    ]);
    res.json({ failed, summary: { failedOutstanding, failedRecent, sentRecent } });
  } catch (err) { next(err); }
});

module.exports = router;
