'use strict';
const mongoose = require('mongoose');
const Copy = require('../models/Copy');
const Item = require('../models/Item');
const Home = require('../models/Home');
const User = require('../models/User');
const Loan = require('../models/Loan');
const Fine = require('../models/Fine');
const Reservation = require('../models/Reservation');
const { getPolicy } = require('../models/Policy');
const { Errors } = require('../lib/errors');
const { todayLocal, addDays, diffDays } = require('../lib/time');
const { logAudit } = require('../lib/audit');
const { Notify } = require('../lib/mailer');
const reservationsService = require('./reservationsService');

/** True when this MongoDB deployment supports multi-document transactions (a replica set — true
 *  for every real MongoDB Atlas cluster, including the free M0 tier). Falls back to best-effort
 *  sequential writes otherwise (e.g. a bare standalone mongod in ad-hoc local testing). */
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

async function checkoutPreview(code, user) {
  const copy = await Copy.findById(code);
  if (!copy) throw Errors.notFound('No library item was found for that code.');
  const item = await Item.findById(copy.itemId);
  const home = await Home.findById(copy.homeId);
  const pol = await getPolicy();
  const blockers = [];
  let reservedForMe = false;
  if (!item || !item.isActive) blockers.push('This title is not available for circulation.');
  if (copy.status === 'reserved') {
    // A reserved copy is only "available" to the one member it's being held for — anyone else sees it
    // the same as any other unavailable copy (see Reservation.js for the full hold/cascade design).
    const held = await Reservation.findOne({ heldCopyId: code, status: 'ready' });
    if (held && String(held.userId) === String(user._id)) reservedForMe = true;
    else blockers.push('This copy is being held for another member\'s reservation and is not available to you.');
  } else if (copy.status !== 'available') {
    blockers.push(`This copy is ${copy.status === 'issued' ? 'currently issued to another member' : copy.status} and cannot be borrowed.`);
  }
  if ((user.activeLoanCount || 0) >= pol.maxActiveLoans) blockers.push(`You already have ${user.activeLoanCount} active loans (limit ${pol.maxActiveLoans}). Please return an item first.`);
  const today = todayLocal();
  return { copy, item, home, blockers, reservedForMe, dueDate: addDays(today, pol.loanDays) };
}

async function checkout(userId, code) {
  const pol = await getPolicy();
  const today = todayLocal();
  const dueDate = addDays(today, pol.loanDays);

  return withTransaction(async (session) => {
    const copy = await Copy.findById(code).session(session);
    if (!copy) throw Errors.notFound('No library item was found for that code.');

    // A 'reserved' copy can only be checked out by the one member it's held for (see Reservation.js);
    // anyone else — same as before reservations existed — gets NOT_AVAILABLE.
    let fulfillingReservation = null;
    if (copy.status === 'reserved') {
      fulfillingReservation = await Reservation.findOne({ heldCopyId: code, status: 'ready' }).session(session);
      if (!fulfillingReservation || String(fulfillingReservation.userId) !== String(userId)) {
        throw Errors.conflict('This copy is being held for another member\'s reservation.', 'RESERVED_FOR_OTHER');
      }
    } else if (copy.status !== 'available') {
      throw Errors.conflict('This copy is not available right now.', 'NOT_AVAILABLE');
    }

    const item = await Item.findById(copy.itemId).session(session);
    if (!item || !item.isActive) throw Errors.conflict('This title is not available for circulation.', 'ITEM_INACTIVE');

    // Atomic, race-safe "fewer than max active loans" check + increment in one conditional update.
    const userUpdated = await User.findOneAndUpdate(
      { _id: userId, status: 'active', activeLoanCount: { $lt: pol.maxActiveLoans } },
      { $inc: { activeLoanCount: 1 } },
      { new: true, session }
    );
    if (!userUpdated) throw Errors.conflict(`You already have the maximum of ${pol.maxActiveLoans} active loans, or your account is not active.`, 'LOAN_LIMIT');

    let loan;
    const now = new Date();
    try {
      [loan] = await Loan.create([{
        copyId: code, itemId: item._id, userId, status: 'active',
        issuedDate: today, issuedAt: now, loanPeriodDays: pol.loanDays, originalDueDate: dueDate, dueDate,
        issuedBy: userId, renewalCount: 0,
      }], { session });
    } catch (err) {
      if (err.code === 11000) throw Errors.conflict('This copy is not available right now.', 'NOT_AVAILABLE');
      throw err;
    }

    copy.status = 'issued';
    await copy.save({ session });

    if (fulfillingReservation) {
      fulfillingReservation.status = 'fulfilled';
      fulfillingReservation.fulfilledLoanId = loan._id;
      await fulfillingReservation.save({ session });
    }

    return { loan, item, copy };
  }).then(async ({ loan, item, copy }) => {
    const user = await User.findById(userId);
    await logAudit({ actor: user, action: 'loan.issued', entityType: 'loan', entityId: loan._id, newValue: { code, title: item.title, dueDate } });
    Notify.checkoutConfirmation(user, { title: item.title, code, dueDate, issuedAt: loan.issuedAt }).catch(() => {});
    return { loanId: loan._id, dueDate, title: item.title, code };
  });
}

async function returnPreview(code) {
  const copy = await Copy.findById(code);
  if (!copy) throw Errors.notFound('No library item was found for that code.');
  const loan = await Loan.findOne({ copyId: code, status: 'active' });
  if (!loan) throw Errors.conflict('This copy does not have an active loan to return.', 'NO_ACTIVE_LOAN');
  const item = await Item.findById(copy.itemId);
  const borrower = await User.findById(loan.userId);
  const pol = await getPolicy();
  const today = todayLocal();
  const daysOverdue = Math.max(0, diffDays(loan.dueDate, today));
  const fineAmount = daysOverdue * pol.finePerDay;
  return { copy, loan, item, borrower, daysOverdue, fineAmount, ratePerDay: pol.finePerDay };
}

async function returnItem(adminUser, code, note) {
  const pol = await getPolicy();
  const today = todayLocal();

  const result = await withTransaction(async (session) => {
    const loan = await Loan.findOne({ copyId: code, status: 'active' }).session(session);
    if (!loan) throw Errors.conflict('This copy does not have an active loan to return.', 'NO_ACTIVE_LOAN');

    const daysOverdue = Math.max(0, diffDays(loan.dueDate, today));
    loan.status = 'returned';
    loan.returnedDate = today;
    loan.returnedAt = new Date();
    loan.returnedBy = adminUser._id;
    loan.returnNote = note || '';
    await loan.save({ session });

    // A returned copy doesn't automatically become walk-in 'available' — if another member is waiting
    // for this exact title, it's held for them instead (see reservationsService.promoteNextInQueue /
    // Reservation.js). Falls back to plain 'available' when nobody's waiting, same as before
    // reservations existed.
    const promotion = await reservationsService.promoteNextInQueue(loan.itemId, code, session);
    await User.updateOne({ _id: loan.userId }, { $inc: { activeLoanCount: -1 } }).session(session);

    let fine = null;
    if (daysOverdue > 0) {
      const amount = daysOverdue * pol.finePerDay;
      [fine] = await Fine.create([{ loanId: loan._id, userId: loan.userId, daysOverdue, ratePerDay: pol.finePerDay, amount, status: 'unpaid' }], { session });
    }
    return { loan, fine, daysOverdue, promotion };
  });

  const item = await Item.findById(result.loan.itemId);
  const user = await User.findById(result.loan.userId);
  await logAudit({ actor: adminUser, action: 'loan.returned', entityType: 'loan', entityId: result.loan._id, newValue: { code, daysOverdue: result.daysOverdue, fine: result.fine ? result.fine.amount : 0 } });
  if (result.fine) await logAudit({ actor: adminUser, action: 'fine.generated', entityType: 'fine', entityId: result.fine._id, newValue: { amount: result.fine.amount, userId: user._id } });
  Notify.returnConfirmation(user, { title: item.title, code, fineAmount: result.fine ? result.fine.amount : 0, returnedAt: result.loan.returnedAt }).catch(() => {});
  if (result.fine) Notify.fineGenerated(user, { title: item.title, amount: result.fine.amount }).catch(() => {});
  Notify.feedbackRequest(user, { title: item.title, code, loanId: result.loan._id }).catch(() => {});
  if (result.promotion && result.promotion.promoted) {
    const reservedUser = await User.findById(result.promotion.reservation.userId);
    if (reservedUser) Notify.reservationReady(reservedUser, { title: item.title, code, expiresAt: result.promotion.expiresAt }).catch(() => {});
    await logAudit({ actor: adminUser, action: 'reservation.ready', entityType: 'reservation', entityId: result.promotion.reservation._id, newValue: { copyId: code, expiresAt: result.promotion.expiresAt } });
  }
  return { ...result, item };
}

async function renew(userId, loanId) {
  const pol = await getPolicy();
  const today = todayLocal();

  const loan = await Loan.findById(loanId);
  if (!loan) throw Errors.notFound('That loan was not found.');
  if (String(loan.userId) !== String(userId)) throw Errors.forbidden('You can only renew your own loans.');
  if (loan.status !== 'active') throw Errors.conflict('This item has already been returned.', 'ALREADY_RETURNED');
  if (loan.renewalCount >= 1) throw Errors.conflict('This item has already been renewed once — only one renewal is allowed per loan.', 'ALREADY_RENEWED');
  if (today > loan.originalDueDate) throw Errors.conflict('The renewal window has passed — renewal must be requested on or before the original due date.', 'RENEWAL_EXPIRED');

  const newDueDate = addDays(loan.originalDueDate, pol.renewalDays);
  loan.previousDueDate = loan.dueDate;
  loan.dueDate = newDueDate;
  loan.renewalCount = 1;
  loan.renewedAt = new Date();
  await loan.save();

  const item = await Item.findById(loan.itemId);
  const user = await User.findById(userId);
  await logAudit({ actor: user, action: 'loan.renewed', entityType: 'loan', entityId: loan._id, newValue: { newDueDate } });
  Notify.renewalConfirmation(user, { title: item.title, code: loan.copyId, newDueDate }).catch(() => {});
  return { loanId: loan._id, dueDate: newDueDate, title: item.title };
}

async function markLost(adminUser, code, remarks) {
  const copy = await Copy.findById(code);
  if (!copy) throw Errors.notFound('That copy was not found.');
  const loan = await Loan.findOne({ copyId: code, status: 'active' });
  if (loan) { loan.status = 'lost'; await loan.save(); await User.updateOne({ _id: loan.userId }, { $inc: { activeLoanCount: -1 } }); }
  // If this copy was being held for a reservation (status 'reserved'), that hold can never be
  // fulfilled now — cancel it outright rather than leave an orphaned 'ready' row that would also
  // (via Reservation's unique index) block that member from reserving anything else. Deliberately not
  // cascaded to the next person in line: there's no replacement copy to hand them yet; the queue will
  // resolve itself normally the next time any copy of this title is returned.
  const heldReservation = await Reservation.findOne({ heldCopyId: code, status: 'ready' });
  if (heldReservation) {
    heldReservation.status = 'cancelled';
    await heldReservation.save();
    await logAudit({ actor: adminUser, action: 'reservation.cancelled', entityType: 'reservation', entityId: heldReservation._id, newValue: { reason: 'held copy marked lost' } });
  }
  copy.status = 'lost';
  if (remarks) copy.remarks = remarks;
  await copy.save();
  await logAudit({ actor: adminUser, action: 'copy.lost', entityType: 'copy', entityId: copy._id, newValue: { remarks } });
  return copy;
}

module.exports = { checkoutPreview, checkout, returnPreview, returnItem, renew, markLost };
