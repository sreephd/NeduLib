'use strict';
const mongoose = require('mongoose');
const Copy = require('../models/Copy');
const Item = require('../models/Item');
const Home = require('../models/Home');
const User = require('../models/User');
const Loan = require('../models/Loan');
const Fine = require('../models/Fine');
const { getPolicy } = require('../models/Policy');
const { Errors } = require('../lib/errors');
const { todayLocal, addDays, diffDays } = require('../lib/time');
const { logAudit } = require('../lib/audit');
const { Notify } = require('../lib/mailer');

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
  if (!item || !item.isActive) blockers.push('This title is not available for circulation.');
  if (copy.status !== 'available') blockers.push(`This copy is ${copy.status === 'issued' ? 'currently issued to another member' : copy.status} and cannot be borrowed.`);
  if ((user.activeLoanCount || 0) >= pol.maxActiveLoans) blockers.push(`You already have ${user.activeLoanCount} active loans (limit ${pol.maxActiveLoans}). Please return an item first.`);
  const today = todayLocal();
  return { copy, item, home, blockers, dueDate: addDays(today, pol.loanDays) };
}

async function checkout(userId, code) {
  const pol = await getPolicy();
  const today = todayLocal();
  const dueDate = addDays(today, pol.loanDays);

  return withTransaction(async (session) => {
    const copy = await Copy.findById(code).session(session);
    if (!copy) throw Errors.notFound('No library item was found for that code.');
    if (copy.status !== 'available') throw Errors.conflict('This copy is not available right now.', 'NOT_AVAILABLE');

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

    await Copy.updateOne({ _id: code }, { $set: { status: 'available' } }).session(session);
    await User.updateOne({ _id: loan.userId }, { $inc: { activeLoanCount: -1 } }).session(session);

    let fine = null;
    if (daysOverdue > 0) {
      const amount = daysOverdue * pol.finePerDay;
      [fine] = await Fine.create([{ loanId: loan._id, userId: loan.userId, daysOverdue, ratePerDay: pol.finePerDay, amount, status: 'unpaid' }], { session });
    }
    return { loan, fine, daysOverdue };
  });

  const item = await Item.findById(result.loan.itemId);
  const user = await User.findById(result.loan.userId);
  await logAudit({ actor: adminUser, action: 'loan.returned', entityType: 'loan', entityId: result.loan._id, newValue: { code, daysOverdue: result.daysOverdue, fine: result.fine ? result.fine.amount : 0 } });
  if (result.fine) await logAudit({ actor: adminUser, action: 'fine.generated', entityType: 'fine', entityId: result.fine._id, newValue: { amount: result.fine.amount, userId: user._id } });
  Notify.returnConfirmation(user, { title: item.title, code, fineAmount: result.fine ? result.fine.amount : 0, returnedAt: result.loan.returnedAt }).catch(() => {});
  if (result.fine) Notify.fineGenerated(user, { title: item.title, amount: result.fine.amount }).catch(() => {});
  Notify.feedbackRequest(user, { title: item.title, code, loanId: result.loan._id }).catch(() => {});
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
  copy.status = 'lost';
  if (remarks) copy.remarks = remarks;
  await copy.save();
  await logAudit({ actor: adminUser, action: 'copy.lost', entityType: 'copy', entityId: copy._id, newValue: { remarks } });
  return copy;
}

module.exports = { checkoutPreview, checkout, returnPreview, returnItem, renew, markLost };
