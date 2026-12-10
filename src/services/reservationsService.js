'use strict';
const mongoose = require('mongoose');
const Reservation = require('../models/Reservation');
const Item = require('../models/Item');
const Copy = require('../models/Copy');
const User = require('../models/User');
const { getPolicy } = require('../models/Policy');
const { Errors } = require('../lib/errors');
const { logAudit } = require('../lib/audit');
const { Notify } = require('../lib/mailer');

/** Same pattern as circulationService's private helper — falls back to best-effort sequential writes
 *  against a standalone mongod (ad-hoc local testing); every real deployment (Atlas, including the
 *  free M0 tier) is a replica set and gets real multi-document transactions. */
async function withTransaction(fn) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => { result = await fn(session); });
    return result;
  } finally {
    session.endSession();
  }
}

/** Finds the earliest still-'waiting' reservation for this item (FIFO by createdAt) and, if one
 *  exists, promotes it to 'ready' holding exactly this copy for `Policy.reservationHoldHours`; the
 *  copy's status becomes 'reserved' (not 'available') so nobody else can walk off with it in the
 *  meantime. If nobody is waiting, the copy simply becomes 'available' as it always did before
 *  reservations existed. Called from both circulationService.returnItem (a copy just came back) and
 *  from this file's own cancel/expire paths (a held copy's reservation lapsed or was cancelled, so the
 *  same copy needs to cascade to whoever's next). `session` may be null for a non-transactional caller
 *  (Mongoose accepts `.session(null)` as "no session"). */
async function promoteNextInQueue(itemId, copyId, session = null) {
  const pol = await getPolicy();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + pol.reservationHoldHours * 3600 * 1000);
  const promoted = await Reservation.findOneAndUpdate(
    { itemId, status: 'waiting' },
    { $set: { status: 'ready', heldCopyId: copyId, readyAt: now, expiresAt } },
    { sort: { createdAt: 1 }, session, new: true }
  );
  if (promoted) {
    await Copy.updateOne({ _id: copyId }, { $set: { status: 'reserved' } }).session(session);
    return { promoted: true, reservation: promoted, expiresAt };
  }
  await Copy.updateOne({ _id: copyId }, { $set: { status: 'available' } }).session(session);
  return { promoted: false };
}

async function reserve(user, itemId) {
  const item = await Item.findById(itemId);
  if (!item || !item.isActive) throw Errors.notFound('That title was not found.');

  const availableCount = await Copy.countDocuments({ itemId, status: 'available' });
  if (availableCount > 0) {
    throw Errors.conflict('A copy of this title is currently available — you can borrow it directly instead of reserving it.', 'COPY_AVAILABLE');
  }
  const anyCopies = await Copy.countDocuments({ itemId });
  if (!anyCopies) throw Errors.conflict('This title has no physical copies catalogued yet, so there is nothing to reserve.', 'NO_COPIES');

  const pol = await getPolicy();
  const activeCount = await Reservation.countDocuments({ userId: user._id, status: { $in: ['waiting', 'ready'] } });
  if (activeCount >= pol.maxActiveReservations) {
    throw Errors.conflict(`You already have ${activeCount} active reservation(s) (limit ${pol.maxActiveReservations}). Please cancel one first.`, 'RESERVATION_LIMIT');
  }

  let reservation;
  try {
    reservation = await Reservation.create({ itemId, userId: user._id, status: 'waiting' });
  } catch (err) {
    if (err.code === 11000) throw Errors.conflict('You already have an active reservation for this title.', 'ALREADY_RESERVED');
    throw err;
  }
  const position = await Reservation.countDocuments({ itemId, status: 'waiting', createdAt: { $lte: reservation.createdAt } });
  await logAudit({ actor: user, action: 'reservation.created', entityType: 'reservation', entityId: reservation._id, newValue: { itemId, title: item.title } });
  Notify.reservationPlaced(user, { title: item.title, position }).catch(() => {});
  return { reservation, position };
}

/** Cancels a 'waiting' or 'ready' reservation. A plain member may only cancel their own; `isAdmin`
 *  (an admin/sub-admin acting through the admin Reservations screen) may cancel anyone's. If the
 *  cancelled reservation had already reached 'ready' (holding a specific copy), that copy is
 *  immediately cascaded to the next person waiting, exactly like a hold expiring would. */
async function cancelReservation(actor, reservationId, { isAdmin = false } = {}) {
  const r = await Reservation.findById(reservationId);
  if (!r) throw Errors.notFound('That reservation was not found.');
  if (!isAdmin && String(r.userId) !== String(actor._id)) throw Errors.forbidden('You can only cancel your own reservations.');
  if (!['waiting', 'ready'].includes(r.status)) throw Errors.conflict('This reservation has already been fulfilled, cancelled, or has expired.', 'NOT_ACTIVE');

  const wasReady = r.status === 'ready';
  const heldCopyId = r.heldCopyId;
  const itemId = r.itemId;

  r.status = 'cancelled';
  r.cancelledBy = actor._id;
  await r.save();

  let promotion = { promoted: false };
  if (wasReady && heldCopyId) promotion = await promoteNextInQueue(itemId, heldCopyId);

  await logAudit({ actor, action: 'reservation.cancelled', entityType: 'reservation', entityId: r._id, newValue: { itemId } });
  if (promotion.promoted) {
    const item = await Item.findById(itemId).lean();
    const nextUser = await User.findById(promotion.reservation.userId).lean();
    Notify.reservationReady(nextUser, { title: item.title, code: heldCopyId, expiresAt: promotion.expiresAt }).catch(() => {});
  }
  return { reservation: r, promotion };
}

async function listMine(userId) {
  const reservations = await Reservation.find({ userId }).sort({ createdAt: -1 }).populate('itemId', 'title itemType').lean();
  for (const r of reservations) {
    if (r.status === 'waiting' && r.itemId) {
      r.position = 1 + await Reservation.countDocuments({ itemId: r.itemId._id, status: 'waiting', createdAt: { $lt: r.createdAt } });
    }
  }
  return reservations;
}

/** Admin list — intentionally NOT home-scoped. Unlike a Copy or a Loan, a Reservation is per TITLE
 *  (Item), and a title's copies can live at more than one family home at once, so there is no single
 *  "home" a reservation belongs to the way loans/fines can be scoped via their copy's home. A
 *  sub-admin therefore sees the whole reservation queue (read-only informational context on who's
 *  waiting for what), but still can't act outside their usual circulation permissions elsewhere. */
async function listAll({ status } = {}) {
  const q = status && status !== 'all' ? { status } : {};
  return Reservation.find(q).sort({ createdAt: -1 }).limit(500)
    .populate('itemId', 'title itemType')
    .populate('userId', 'fullName libraryUserNumber mobile')
    .lean();
}

/** Sweeps every 'ready' reservation whose hold has lapsed: marks it 'expired' and cascades its held
 *  copy to the next person waiting (or back to plain 'available' if nobody's waiting). Wired into
 *  server.js on an interval, the same reliability pattern as mailer.js's retryFailedMail — a lapsed
 *  hold resolves itself within one sweep interval without anyone needing to notice or intervene. */
async function expireStaleHolds() {
  const stale = await Reservation.find({ status: 'ready', expiresAt: { $lte: new Date() } }).limit(50);
  const outcomes = [];
  for (const r of stale) {
    const outcome = await withTransaction(async (session) => {
      const fresh = await Reservation.findOne({ _id: r._id, status: 'ready' }).session(session);
      if (!fresh) return null; // already handled concurrently (cancelled/fulfilled between the find above and now)
      fresh.status = 'expired';
      await fresh.save({ session });
      const promotion = await promoteNextInQueue(fresh.itemId, fresh.heldCopyId, session);
      return { expired: fresh, promotion };
    });
    if (outcome) outcomes.push(outcome);
  }
  for (const { expired, promotion } of outcomes) {
    try {
      const item = await Item.findById(expired.itemId).lean();
      const user = await User.findById(expired.userId).lean();
      if (user) Notify.reservationExpired(user, { title: item?.title || 'that title' }).catch(() => {});
      if (promotion.promoted) {
        const nextUser = await User.findById(promotion.reservation.userId).lean();
        if (nextUser) Notify.reservationReady(nextUser, { title: item?.title || 'that title', code: expired.heldCopyId, expiresAt: promotion.expiresAt }).catch(() => {});
      }
      await logAudit({ actor: null, action: 'reservation.expired', entityType: 'reservation', entityId: expired._id, newValue: { itemId: expired.itemId, copyId: expired.heldCopyId } });
    } catch (err) {
      console.error('[reservations] post-expiry notification/audit step failed:', err.message);
    }
  }
  if (stale.length) console.log(`[reservations] expiry sweep: ${outcomes.length}/${stale.length} hold(s) processed`);
  return { checked: stale.length, processed: outcomes.length };
}

module.exports = { reserve, cancelReservation, listMine, listAll, promoteNextInQueue, expireStaleHolds };
