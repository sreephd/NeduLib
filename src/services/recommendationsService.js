'use strict';
const Item = require('../models/Item');
const Loan = require('../models/Loan');
const Copy = require('../models/Copy');

const DEFAULT_LIMIT = 8;

/** Content-based recommendations built entirely from the member's own reading history — no external
 *  AI/ML service, just a transparent scoring rule any admin could explain to a family member who asks
 *  "why this book?": +3 for an author they've borrowed before, +2 for a category they've borrowed
 *  before (an author match outranks a category match when a title qualifies for both). A title the
 *  member has already borrowed, at any point, is never recommended again — the list always points at
 *  something new to them, never a repeat.
 *
 *  A brand-new member (or one whose past borrows share nothing with the rest of the catalogue) would
 *  otherwise see an empty section, which looks broken rather than "no history yet" — so the list is
 *  topped up with the library's most-borrowed titles (plain popularity, counted fresh from Loan on
 *  every call; a family-scale catalogue's loan volume is far too small to need caching this), and if
 *  even that falls short (e.g. a freshly seeded library nobody has borrowed from yet), with the newest
 *  active titles. Every returned item carries a `reason` field (`author` | `category` | `popular` |
 *  `new`) so the frontend can show *why* each suggestion is there instead of presenting it as an
 *  unexplained black box. */
async function getRecommendationsForUser(userId, { limit = DEFAULT_LIMIT } = {}) {
  const pastLoans = await Loan.find({ userId }).select('itemId').lean();
  const borrowedItemIds = [...new Set(pastLoans.map((l) => String(l.itemId)))];
  const borrowedSet = new Set(borrowedItemIds);

  let picked = [];

  if (borrowedItemIds.length) {
    const borrowedItems = await Item.find({ _id: { $in: borrowedItemIds } }).select('author categoryId').lean();
    const authorSet = new Set(borrowedItems.map((i) => (i.author || '').trim().toLowerCase()).filter(Boolean));
    const categorySet = new Set(borrowedItems.map((i) => (i.categoryId ? String(i.categoryId) : null)).filter(Boolean));

    if (authorSet.size || categorySet.size) {
      const candidates = await Item.find({ isActive: true, _id: { $nin: borrowedItemIds } }).lean();
      const scored = candidates
        .map((c) => {
          const authorMatch = !!(c.author && authorSet.has(c.author.trim().toLowerCase()));
          const categoryMatch = !!(c.categoryId && categorySet.has(String(c.categoryId)));
          const score = (authorMatch ? 3 : 0) + (categoryMatch ? 2 : 0);
          return { item: c, score, reason: authorMatch ? 'author' : categoryMatch ? 'category' : null };
        })
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score || new Date(b.item.createdAt) - new Date(a.item.createdAt));
      picked = scored.slice(0, limit).map((s) => ({ ...s.item, reason: s.reason }));
    }
  }

  if (picked.length < limit) {
    const pickedIds = new Set(picked.map((p) => String(p._id)));
    // Simple popularity: how many loans (any status, any era) each title has ever had, across every
    // member — not just this one. Over-fetched a bit past `limit` since some popular titles will be
    // filtered out below (already borrowed by this member, or already picked above).
    const popularAgg = await Loan.aggregate([
      { $group: { _id: '$itemId', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: limit * 4 + borrowedItemIds.length },
    ]);
    const popularIds = popularAgg
      .map((p) => String(p._id))
      .filter((id) => !borrowedSet.has(id) && !pickedIds.has(id));
    if (popularIds.length) {
      const popularItems = await Item.find({ _id: { $in: popularIds }, isActive: true }).lean();
      const byId = new Map(popularItems.map((i) => [String(i._id), i]));
      for (const id of popularIds) {
        if (picked.length >= limit) break;
        const it = byId.get(id);
        if (it) picked.push({ ...it, reason: 'popular' });
      }
    }
  }

  if (picked.length < limit) {
    // Still short — a tiny or freshly-seeded catalogue nobody has borrowed from yet. Fall back to the
    // newest active titles so the section still shows *something* rather than staying empty.
    const excludeIds = [...borrowedItemIds, ...picked.map((p) => String(p._id))];
    const newest = await Item.find({ isActive: true, _id: { $nin: excludeIds } })
      .sort({ createdAt: -1 }).limit(limit - picked.length).lean();
    for (const it of newest) picked.push({ ...it, reason: 'new' });
  }

  if (!picked.length) return [];

  // Attach live copyCount/availableCount the same way the browse endpoint does, so the frontend's
  // existing itemCardHtml() card renderer works on this list with no special-casing.
  const ids = picked.map((p) => p._id);
  const copies = await Copy.find({ itemId: { $in: ids } }).lean();
  const byItem = {};
  for (const c of copies) (byItem[String(c.itemId)] ||= []).push(c);
  return picked.map((p) => {
    const cs = byItem[String(p._id)] || [];
    return { ...p, copyCount: cs.length, availableCount: cs.filter((c) => c.status === 'available').length };
  });
}

module.exports = { getRecommendationsForUser };
