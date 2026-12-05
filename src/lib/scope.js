'use strict';
const Copy = require('../models/Copy');
const User = require('../models/User');
const { Errors } = require('./errors');

/** Every copy _id (QR code string) that belongs to a given home — used to scope Loan/Fine queries,
 *  which don't carry a homeId of their own, down to one home via their copyId. */
async function homeCopyCodes(homeId) {
  if (!homeId || homeId === '__none__') return [];
  const copies = await Copy.find({ homeId }).select('_id').lean();
  return copies.map((c) => c._id);
}

/** Every user _id whose own `homeId` (family/home association) matches a given home — used to scope
 *  Fine/Payment queries by the member's home rather than by copy, and the Users list itself. */
async function homeUserIds(homeId) {
  if (!homeId || homeId === '__none__') return [];
  const users = await User.find({ homeId }).select('_id').lean();
  return users.map((u) => String(u._id));
}

/** Throws 403 unless `req.scopeHomeId` is unset (full admin) or equals the given home id. Call this
 *  after loading the specific record a scoped route is about to act on (a user, a copy, a fine...)
 *  to confirm it actually belongs to the sub-admin's home before allowing the action. */
function assertInScope(req, homeId, message) {
  if (!req.scopeHomeId) return; // full admin — no restriction
  if (!homeId || String(homeId) !== String(req.scopeHomeId)) {
    throw Errors.forbidden(message || 'You can only manage items/members belonging to your assigned home.');
  }
}

module.exports = { homeCopyCodes, homeUserIds, assertInScope };
