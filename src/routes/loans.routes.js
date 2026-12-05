'use strict';
const router = require('express').Router();
const Loan = require('../models/Loan');
const Copy = require('../models/Copy');
const Feedback = require('../models/Feedback');
const circulation = require('../services/circulationService');
const { requireAuth, requireStaff } = require('../middleware/auth');
const { homeCopyCodes, assertInScope } = require('../lib/scope');
const { todayLocal } = require('../lib/time');
const { logAudit } = require('../lib/audit');
const { Errors } = require('../lib/errors');

router.post('/checkout-preview', requireAuth, async (req, res, next) => {
  try { res.json(await circulation.checkoutPreview((req.body?.code || '').toUpperCase(), req.user)); } catch (err) { next(err); }
});

router.post('/checkout', requireAuth, async (req, res, next) => {
  try { res.json(await circulation.checkout(req.user._id, (req.body?.code || '').toUpperCase())); } catch (err) { next(err); }
});

/** Shared pre-check for the three admin circulation actions below: a sub-admin may only act on a
 *  copy that belongs to their assigned home — checked up front, before the service call, so a
 *  scoped admin can never start (or half-complete) a return/mark-lost on another home's item. */
async function assertCodeInScope(req, code) {
  if (!req.scopeHomeId) return;
  const copy = await Copy.findById(code).lean();
  if (!copy) return; // let the service's own not-found error fire
  assertInScope(req, copy.homeId, 'That copy does not belong to your assigned home.');
}

router.post('/return-preview', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const code = (req.body?.code || '').toUpperCase();
    await assertCodeInScope(req, code);
    res.json(await circulation.returnPreview(code));
  } catch (err) { next(err); }
});

router.post('/return', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const code = (req.body?.code || '').toUpperCase();
    await assertCodeInScope(req, code);
    res.json(await circulation.returnItem(req.user, code, req.body?.note));
  } catch (err) { next(err); }
});

router.post('/:id/renew', requireAuth, async (req, res, next) => {
  try { res.json(await circulation.renew(req.user._id, req.params.id)); } catch (err) { next(err); }
});

router.post('/mark-lost', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const code = (req.body?.code || '').toUpperCase();
    await assertCodeInScope(req, code);
    res.json({ copy: await circulation.markLost(req.user, code, req.body?.remarks) });
  } catch (err) { next(err); }
});

/** A member leaves at least one line of feedback about a title they've returned — only once per
 *  loan, only on their own loan, only after it's been returned (returns are always admin-processed,
 *  never self-reported, so this can't be faked by simply claiming an item back). */
router.post('/:id/feedback', requireAuth, async (req, res, next) => {
  try {
    const loan = await Loan.findById(req.params.id);
    if (!loan) throw Errors.notFound('That loan was not found.');
    if (String(loan.userId) !== String(req.user._id)) throw Errors.forbidden('You can only leave feedback on your own loans.');
    if (loan.status !== 'returned') throw Errors.conflict('Feedback can only be left once an item has been returned.', 'NOT_RETURNED');
    if (loan.feedbackGiven) throw Errors.conflict('Feedback has already been submitted for this loan.', 'ALREADY_GIVEN');
    const comment = (req.body?.comment || '').trim();
    if (!comment) throw Errors.badRequest('Please write at least one line about the material.');

    const feedback = await Feedback.create({ loanId: loan._id, itemId: loan.itemId, userId: req.user._id, comment });
    loan.feedbackGiven = true;
    await loan.save();
    await logAudit({ actor: req.user, action: 'feedback.submitted', entityType: 'loan', entityId: loan._id, newValue: { comment } });
    res.status(201).json({ ok: true, feedback });
  } catch (err) { next(err); }
});

router.get('/mine', requireAuth, async (req, res, next) => {
  try {
    const loans = await Loan.find({ userId: req.user._id }).sort({ createdAt: -1 }).populate('itemId', 'title itemType').lean();
    res.json({ loans });
  } catch (err) { next(err); }
});

/** Admin list, filterable by status: all | active | overdue | due_soon | returned | lost */
router.get('/', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const status = req.query.status || 'all';
    const today = todayLocal();
    let q = {};
    if (status === 'active') q = { status: 'active' };
    else if (status === 'returned') q = { status: 'returned' };
    else if (status === 'lost') q = { status: 'lost' };
    else if (status === 'overdue') q = { status: 'active', dueDate: { $lt: today } };
    else if (status === 'due_soon') q = { status: 'active', dueDate: { $gte: today } };
    if (req.scopeHomeId) {
      const codes = await homeCopyCodes(req.scopeHomeId);
      q.copyId = { $in: codes };
    }
    const loans = await Loan.find(q).sort({ createdAt: -1 }).limit(500)
      .populate('itemId', 'title itemType').populate('userId', 'fullName libraryUserNumber mobile').lean();
    res.json({ loans, today });
  } catch (err) { next(err); }
});

module.exports = router;
