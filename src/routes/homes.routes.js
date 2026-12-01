'use strict';
const router = require('express').Router();
const Home = require('../models/Home');
const inventoryService = require('../services/inventoryService');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { Errors } = require('../lib/errors');

// Public endpoint (no requireAuth — it feeds the homepage/About page before anyone signs in), but the
// phone number on each home is private to registered members: `attachUser` runs globally, so req.user
// is already populated here whenever a valid session cookie was sent, with no extra round trip needed.
router.get('/', async (req, res, next) => {
  try {
    const homes = await Home.find().sort({ name: 1 }).lean();
    const canSeeContact = !!(req.user && req.user.status === 'active');
    const payload = canSeeContact ? homes : homes.map((h) => { const { contact, ...rest } = h; return rest; });
    res.json({ homes: payload });
  } catch (err) { next(err); }
});

router.post('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const { shortCode, name, address, contact, description, tourImages } = req.body || {};
    if (!shortCode || !/^[A-Za-z]{2,4}$/.test(shortCode)) throw Errors.badRequest('Short code must be 2-4 letters (e.g. KPM, VNLY).');
    if (!name || !name.trim()) throw Errors.badRequest('Please enter the home\'s full name.');
    const home = await inventoryService.createHome(req.user, {
      shortCode, name: name.trim(), address, contact, description,
      tourImages: Array.isArray(tourImages) ? tourImages.filter(Boolean) : [],
    });
    res.status(201).json({ home });
  } catch (err) { next(err); }
});

router.patch('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try { res.json({ home: await inventoryService.updateHome(req.user, req.params.id, req.body || {}) }); } catch (err) { next(err); }
});

module.exports = router;
