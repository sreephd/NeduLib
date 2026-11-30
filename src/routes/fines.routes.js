'use strict';
const router = require('express').Router();
const Fine = require('../models/Fine');
const Payment = require('../models/Payment');
const finesService = require('../services/finesService');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { Errors } = require('../lib/errors');

router.get('/mine', requireAuth, async (req, res, next) => {
  try { res.json({ fines: await finesService.myFines(req.user._id) }); } catch (err) { next(err); }
});

router.get('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const q = {};
    if (req.query.status) q.status = req.query.status;
    const fines = await Fine.find(q).sort({ createdAt: -1 }).limit(500).populate('userId', 'fullName libraryUserNumber mobile').populate('loanId').lean();
    res.json({ fines });
  } catch (err) { next(err); }
});

router.post('/:id/payment-attempt', requireAuth, async (req, res, next) => {
  try { res.status(201).json({ payment: await finesService.createPaymentAttempt(req.user._id, req.params.id, req.body?.method) }); } catch (err) { next(err); }
});

router.post('/:id/waive', requireAuth, requireAdmin, async (req, res, next) => {
  try { res.json({ fine: await finesService.waiveFine(req.user, req.params.id, req.body?.reason) }); } catch (err) { next(err); }
});

router.post('/:id/record-offline', requireAuth, requireAdmin, async (req, res, next) => {
  try { res.json({ payment: await finesService.recordOffline(req.user, req.params.id, req.body || {}) }); } catch (err) { next(err); }
});

// ---- payments sub-resource ----
const paymentsRouter = require('express').Router();

paymentsRouter.post('/:id/submit-reference', requireAuth, async (req, res, next) => {
  try { res.json({ payment: await finesService.submitReference(req.user._id, req.params.id, req.body || {}) }); } catch (err) { next(err); }
});

paymentsRouter.post('/:id/confirm', requireAuth, requireAdmin, async (req, res, next) => {
  try { res.json({ payment: await finesService.adminConfirm(req.user, req.params.id) }); } catch (err) { next(err); }
});

paymentsRouter.post('/:id/reject', requireAuth, requireAdmin, async (req, res, next) => {
  try { res.json({ payment: await finesService.adminReject(req.user, req.params.id, req.body?.reason) }); } catch (err) { next(err); }
});

paymentsRouter.get('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const q = {};
    if (req.query.status) q.status = req.query.status;
    const payments = await Payment.find(q).sort({ createdAt: -1 }).limit(500).populate('userId', 'fullName libraryUserNumber mobile').lean();
    res.json({ payments });
  } catch (err) { next(err); }
});

paymentsRouter.get('/mine', requireAuth, async (req, res, next) => {
  try { res.json({ payments: await Payment.find({ userId: req.user._id }).sort({ createdAt: -1 }).lean() }); } catch (err) { next(err); }
});

module.exports = { finesRouter: router, paymentsRouter };
