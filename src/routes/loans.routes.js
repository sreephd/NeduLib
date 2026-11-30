'use strict';
const router = require('express').Router();
const Loan = require('../models/Loan');
const circulation = require('../services/circulationService');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { todayLocal } = require('../lib/time');

router.post('/checkout-preview', requireAuth, async (req, res, next) => {
  try { res.json(await circulation.checkoutPreview((req.body?.code || '').toUpperCase(), req.user)); } catch (err) { next(err); }
});

router.post('/checkout', requireAuth, async (req, res, next) => {
  try { res.json(await circulation.checkout(req.user._id, (req.body?.code || '').toUpperCase())); } catch (err) { next(err); }
});

router.post('/return-preview', requireAuth, requireAdmin, async (req, res, next) => {
  try { res.json(await circulation.returnPreview((req.body?.code || '').toUpperCase())); } catch (err) { next(err); }
});

router.post('/return', requireAuth, requireAdmin, async (req, res, next) => {
  try { res.json(await circulation.returnItem(req.user, (req.body?.code || '').toUpperCase(), req.body?.note)); } catch (err) { next(err); }
});

router.post('/:id/renew', requireAuth, async (req, res, next) => {
  try { res.json(await circulation.renew(req.user._id, req.params.id)); } catch (err) { next(err); }
});

router.post('/mark-lost', requireAuth, requireAdmin, async (req, res, next) => {
  try { res.json({ copy: await circulation.markLost(req.user, (req.body?.code || '').toUpperCase(), req.body?.remarks) }); } catch (err) { next(err); }
});

router.get('/mine', requireAuth, async (req, res, next) => {
  try {
    const loans = await Loan.find({ userId: req.user._id }).sort({ createdAt: -1 }).populate('itemId', 'title itemType').lean();
    res.json({ loans });
  } catch (err) { next(err); }
});

/** Admin list, filterable by status: all | active | overdue | due_soon | returned | lost */
router.get('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const status = req.query.status || 'all';
    const today = todayLocal();
    let q = {};
    if (status === 'active') q = { status: 'active' };
    else if (status === 'returned') q = { status: 'returned' };
    else if (status === 'lost') q = { status: 'lost' };
    else if (status === 'overdue') q = { status: 'active', dueDate: { $lt: today } };
    else if (status === 'due_soon') q = { status: 'active', dueDate: { $gte: today } };
    const loans = await Loan.find(q).sort({ createdAt: -1 }).limit(500)
      .populate('itemId', 'title itemType').populate('userId', 'fullName libraryUserNumber mobile').lean();
    res.json({ loans, today });
  } catch (err) { next(err); }
});

module.exports = router;
