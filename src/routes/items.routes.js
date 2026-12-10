'use strict';
const router = require('express').Router();
const Item = require('../models/Item');
const Copy = require('../models/Copy');
const Feedback = require('../models/Feedback');
const Reservation = require('../models/Reservation');
const inventoryService = require('../services/inventoryService');
const { requireAuth, requireStaff } = require('../middleware/auth');
const { Errors } = require('../lib/errors');

// A resized/compressed JPEG data: URI from the browser's canvas (see Add/Edit Item in app.js) comes
// in well under this; it exists only to reject something pasted/forced in far larger than intended.
const MAX_PHOTO_DATA_URI_LEN = 2_000_000;
function checkPhotoSize(body) {
  if (body && typeof body.photoUrl === 'string' && body.photoUrl.length > MAX_PHOTO_DATA_URI_LEN) {
    throw Errors.badRequest('That photo is too large. Please use a smaller image.');
  }
}

/** Public browse/search — title, author, ISBN, type, category, language, home, availability, keyword. */
router.get('/', async (req, res, next) => {
  try {
    const { q, itemType, categoryId, language, homeId, availability, page = 1, pageSize = 24 } = req.query;
    const query = { isActive: true };
    if (q) query.$text = { $search: q };
    if (itemType) query.itemType = itemType;
    if (categoryId) query.categoryId = categoryId;
    if (language) query.language = language;

    let items = await Item.find(query).sort(q ? { score: { $meta: 'textScore' } } : { title: 1 }).limit(500).lean();
    const itemIds = items.map((i) => i._id);
    const copyFilter = { itemId: { $in: itemIds } };
    if (homeId) copyFilter.homeId = homeId;
    const copies = await Copy.find(copyFilter).lean();
    const byItem = {};
    for (const c of copies) (byItem[String(c.itemId)] ||= []).push(c);

    items = items.map((i) => {
      const cs = byItem[String(i._id)] || [];
      return { ...i, copyCount: cs.length, availableCount: cs.filter((c) => c.status === 'available').length };
    });
    if (homeId) items = items.filter((i) => i.copyCount > 0);
    if (availability === 'available') items = items.filter((i) => i.availableCount > 0);
    if (availability === 'issued') items = items.filter((i) => i.copyCount > 0 && i.availableCount === 0);

    const start = (Number(page) - 1) * Number(pageSize);
    const paged = items.slice(start, start + Number(pageSize));
    res.json({ items: paged, total: items.length });
  } catch (err) { next(err); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const item = await Item.findById(req.params.id).lean();
    if (!item) throw Errors.notFound('That title was not found.');
    const copies = await Copy.find({ itemId: item._id }).populate('homeId', 'name shortCode').lean();
    const feedback = await Feedback.find({ itemId: item._id }).sort({ createdAt: -1 }).limit(50)
      .populate('userId', 'fullName').lean();
    // Reservation/waiting-list context: how many are already waiting, and whether the signed-in
    // viewer (if any) already has an active reservation on this title — lets the item-detail page show
    // "Reserve" / "You're #N in line" / "Ready — scan to collect" without a second round trip.
    const waitingCount = await Reservation.countDocuments({ itemId: item._id, status: 'waiting' });
    let myReservation = null;
    if (req.user) {
      myReservation = await Reservation.findOne({ itemId: item._id, userId: req.user._id, status: { $in: ['waiting', 'ready'] } }).lean();
    }
    res.json({ item, copies, feedback, waitingCount, myReservation });
  } catch (err) { next(err); }
});

router.post('/', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const { itemType, title, isbn } = req.body || {};
    if (!itemType) throw Errors.badRequest('Please choose an item type.');
    if (!title || !title.trim()) throw Errors.badRequest('Please enter a title.');
    if (itemType === 'book' && (!isbn || !String(isbn).trim())) throw Errors.badRequest('Please enter an ISBN for a book, or fetch/enter its details, before saving.');
    checkPhotoSize(req.body);
    const item = await inventoryService.createItem(req.user, req.body);
    res.status(201).json({ item });
  } catch (err) { next(err); }
});

router.patch('/:id', requireAuth, requireStaff, async (req, res, next) => {
  try {
    checkPhotoSize(req.body);
    // A sub-admin may only edit a shared title's metadata if at least one copy of it lives at their
    // home — titles themselves have no single home, but this keeps them from reaching into a title
    // that's purely another home's collection.
    if (req.scopeHomeId) {
      const hasCopyHere = await Copy.exists({ itemId: req.params.id, homeId: req.scopeHomeId });
      if (!hasCopyHere) throw Errors.forbidden('You can only edit titles that have at least one copy at your assigned home.');
    }
    res.json({ item: await inventoryService.updateItem(req.user, req.params.id, req.body || {}) });
  } catch (err) { next(err); }
});

router.post('/:id/copies', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const body = { ...req.body };
    if (req.scopeHomeId) body.homeId = req.scopeHomeId; // a sub-admin can only ever add copies to their own home
    if (!body.homeId) throw Errors.badRequest('Please choose a home/library location.');
    const copies = await inventoryService.addCopies(req.user, req.params.id, body);
    res.status(201).json({ copies, count: copies.length });
  } catch (err) { next(err); }
});

module.exports = router;
