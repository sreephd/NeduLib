'use strict';
const router = require('express').Router();
const Category = require('../models/Category');
const inventoryService = require('../services/inventoryService');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { Errors } = require('../lib/errors');

router.get('/', async (_req, res, next) => {
  try { res.json({ categories: await Category.find({ isActive: true }).sort({ name: 1 }).lean() }); } catch (err) { next(err); }
});

router.post('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const { name } = req.body || {};
    if (!name || !name.trim()) throw Errors.badRequest('Please enter a category name.');
    res.status(201).json({ category: await inventoryService.createCategory(req.user, name.trim()) });
  } catch (err) { next(err); }
});

router.patch('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const cat = await Category.findByIdAndUpdate(req.params.id, req.body || {}, { new: true });
    if (!cat) throw Errors.notFound('That category was not found.');
    res.json({ category: cat });
  } catch (err) { next(err); }
});

router.delete('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const Item = require('../models/Item');
    const inUse = await Item.countDocuments({ categoryId: req.params.id });
    if (inUse > 0) throw Errors.conflict(`${inUse} title(s) still use this category. Reassign them first.`, 'IN_USE');
    await Category.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

module.exports = router;
