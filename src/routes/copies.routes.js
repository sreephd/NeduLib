'use strict';
const router = require('express').Router();
const Copy = require('../models/Copy');
const Item = require('../models/Item');
const Home = require('../models/Home');
const inventoryService = require('../services/inventoryService');
const { requireAuth, requireStaff } = require('../middleware/auth');
const { assertInScope } = require('../lib/scope');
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

router.get('/', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const q = {};
    if (req.query.status) q.status = req.query.status;
    if (req.query.itemId) q.itemId = req.query.itemId;
    // A sub-admin's view is always pinned to their own home, regardless of what's requested.
    q.homeId = req.scopeHomeId || req.query.homeId;
    if (!q.homeId) delete q.homeId;
    const copies = await Copy.find(q).sort({ updatedAt: -1 }).limit(1000).populate('itemId', 'title itemType').populate('homeId', 'name shortCode').lean();
    res.json({ copies });
  } catch (err) { next(err); }
});

router.patch('/:code', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const existing = await Copy.findById(req.params.code.toUpperCase()).lean();
    if (!existing) throw Errors.notFound('That copy was not found.');
    assertInScope(req, existing.homeId, 'You can only manage copies belonging to your assigned home.');
    const patch = { ...req.body };
    // A sub-admin can never move a copy to a different home this way, even by sending homeId
    // directly — the field is simply dropped from their patch rather than honored or rejected.
    if (req.scopeHomeId) delete patch.homeId;
    res.json({ copy: await inventoryService.updateCopy(req.user, req.params.code.toUpperCase(), patch) });
  } catch (err) { next(err); }
});

router.post('/mark-printed', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const { codes } = req.body || {};
    if (!Array.isArray(codes) || !codes.length) throw Errors.badRequest('No codes given.');
    const upper = codes.map((c) => c.toUpperCase());
    if (req.scopeHomeId) {
      const count = await Copy.countDocuments({ _id: { $in: upper }, homeId: req.scopeHomeId });
      if (count !== upper.length) throw Errors.forbidden('One or more of these copies do not belong to your assigned home.');
    }
    await inventoryService.markLabelsPrinted(upper);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

module.exports = router;
