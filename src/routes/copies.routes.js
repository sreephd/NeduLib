'use strict';
const router = require('express').Router();
const Copy = require('../models/Copy');
const Item = require('../models/Item');
const Home = require('../models/Home');
const inventoryService = require('../services/inventoryService');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { Errors } = require('../lib/errors');

/** Resolve a scanned/typed code — used by both the member "Scan & Borrow" flow and admin "Scan item". */
router.get('/:code', async (req, res, next) => {
  try {
    const code = req.params.code.toUpperCase();
    const copy = await Copy.findById(code).lean();
    if (!copy) throw Errors.notFound('No library item was found for that code.');
    const [item, home] = await Promise.all([Item.findById(copy.itemId).lean(), Home.findById(copy.homeId).lean()]);
    res.json({ copy, item, home });
  } catch (err) { next(err); }
});

router.get('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const q = {};
    if (req.query.status) q.status = req.query.status;
    if (req.query.homeId) q.homeId = req.query.homeId;
    if (req.query.itemId) q.itemId = req.query.itemId;
    const copies = await Copy.find(q).sort({ updatedAt: -1 }).limit(1000).populate('itemId', 'title itemType').populate('homeId', 'name shortCode').lean();
    res.json({ copies });
  } catch (err) { next(err); }
});

router.patch('/:code', requireAuth, requireAdmin, async (req, res, next) => {
  try { res.json({ copy: await inventoryService.updateCopy(req.user, req.params.code.toUpperCase(), req.body || {}) }); } catch (err) { next(err); }
});

router.post('/mark-printed', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const { codes } = req.body || {};
    if (!Array.isArray(codes) || !codes.length) throw Errors.badRequest('No codes given.');
    await inventoryService.markLabelsPrinted(codes.map((c) => c.toUpperCase()));
    res.json({ ok: true });
  } catch (err) { next(err); }
});

module.exports = router;
