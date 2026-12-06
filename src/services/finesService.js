'use strict';
const Fine = require('../models/Fine');
const Payment = require('../models/Payment');
const User = require('../models/User');
const Loan = require('../models/Loan');
const Item = require('../models/Item');
const { Errors } = require('../lib/errors');
const { logAudit } = require('../lib/audit');
const { Notify } = require('../lib/mailer');
const { upiReferenceProblem } = require('../lib/security');

const receiptNo = () => 'NL-RCPT-' + Date.now().toString(36).toUpperCase();

async function myFines(userId) {
  return Fine.find({ userId }).sort({ createdAt: -1 }).lean();
}

async function createPaymentAttempt(userId, fineId, method) {
  const fine = await Fine.findById(fineId);
  if (!fine) throw Errors.notFound('That fine was not found.');
  if (String(fine.userId) !== String(userId)) throw Errors.forbidden();
  if (fine.status !== 'unpaid') throw Errors.conflict('This fine is not awaiting payment.', 'NOT_UNPAID');
  const payment = await Payment.create({ fineId: fine._id, userId, amount: fine.amount, method: method || 'upi', status: 'pending' });
  return payment;
}

async function submitReference(userId, paymentId, { reference, method }) {
  const payment = await Payment.findById(paymentId);
  if (!payment) throw Errors.notFound('That payment attempt was not found.');
  if (String(payment.userId) !== String(userId)) throw Errors.forbidden();
  if (payment.status !== 'pending') throw Errors.conflict('This payment has already been submitted.', 'ALREADY_SUBMITTED');
  const effectiveMethod = method || payment.method;
  // Real format validation (a genuine UPI UTR is exactly 12 digits — see upiReferenceProblem) only
  // applies to the self-service UPI path. Cash/offline payments are recorded by an admin directly
  // (recordOffline, below) and never go through this member-facing endpoint.
  if (effectiveMethod === 'upi') {
    const problem = upiReferenceProblem(reference);
    if (problem) throw Errors.badRequest(problem);
  }
  payment.status = 'awaiting_confirmation';
  payment.reference = (reference || '').trim();
  if (method) payment.method = method;
  await payment.save();

  const admins = await User.find({ role: 'admin', status: 'active' }).lean();
  const user = await User.findById(userId);
  // Reuse the generic sendMail via Notify module's underlying mailer for a lightweight admin ping.
  const { sendMail } = require('../lib/mailer');
  Promise.all(admins.map((a) => sendMail({
    to: a.email, subject: `NeduLib — payment reference submitted (₹${payment.amount})`,
    title: 'A member submitted a payment reference',
    bodyHtml: `<p><strong>${user.fullName}</strong> (${user.libraryUserNumber || user.mobile}) says they paid ₹${payment.amount} by ${payment.method.toUpperCase()}. Reference: <strong>${payment.reference || '(none given)'}</strong>.</p><p>Please confirm it under Fines &amp; Payments → Payments.</p>`,
  }))).catch(() => {});

  return payment;
}

async function adminConfirm(adminUser, paymentId) {
  const payment = await Payment.findById(paymentId);
  if (!payment) throw Errors.notFound('That payment was not found.');
  if (payment.status === 'paid') return payment; // idempotent

  // A registration-fee payment has no linked Fine to close out — it's confirmed on its own.
  // Look the fine up (and fail loudly if it's missing) BEFORE mutating the payment, same as before.
  let fine = null;
  if (payment.purpose !== 'registration') {
    fine = await Fine.findById(payment.fineId);
    if (!fine) throw Errors.notFound('The fine for this payment was not found.');
  }

  payment.status = 'paid';
  payment.receiptNo = receiptNo();
  payment.confirmedBy = adminUser._id;
  payment.confirmedAt = new Date();
  await payment.save();

  if (fine) {
    fine.status = 'paid';
    fine.paidAt = new Date();
    await fine.save();
  }

  const user = await User.findById(payment.userId);
  await logAudit({ actor: adminUser, action: 'payment.confirmed', entityType: 'payment', entityId: payment._id, newValue: { amount: payment.amount, receiptNo: payment.receiptNo, purpose: payment.purpose } });
  Notify.paymentConfirmation(user, { amount: payment.amount, receiptNo: payment.receiptNo }).catch(() => {});
  return payment;
}

async function adminReject(adminUser, paymentId, reason) {
  const payment = await Payment.findById(paymentId);
  if (!payment) throw Errors.notFound('That payment was not found.');
  payment.status = 'rejected';
  await payment.save();
  await logAudit({ actor: adminUser, action: 'payment.rejected', entityType: 'payment', entityId: payment._id, newValue: { reason } });
  return payment;
}

async function recordOffline(adminUser, fineId, { method, reference }) {
  const fine = await Fine.findById(fineId);
  if (!fine) throw Errors.notFound('That fine was not found.');
  if (fine.status !== 'unpaid') throw Errors.conflict('This fine is not awaiting payment.', 'NOT_UNPAID');
  const payment = await Payment.create({
    fineId: fine._id, userId: fine.userId, amount: fine.amount, method: method || 'cash',
    status: 'paid', reference: reference || '', receiptNo: receiptNo(), confirmedBy: adminUser._id, confirmedAt: new Date(),
  });
  fine.status = 'paid'; fine.paidAt = new Date(); await fine.save();
  await logAudit({ actor: adminUser, action: 'payment.recorded_offline', entityType: 'payment', entityId: payment._id, newValue: { amount: payment.amount } });
  const user = await User.findById(fine.userId);
  Notify.paymentConfirmation(user, { amount: payment.amount, receiptNo: payment.receiptNo }).catch(() => {});
  return payment;
}

async function waiveFine(adminUser, fineId, reason) {
  const fine = await Fine.findById(fineId);
  if (!fine) throw Errors.notFound('That fine was not found.');
  if (fine.status !== 'unpaid') throw Errors.conflict('Only an unpaid fine can be waived.', 'NOT_UNPAID');
  fine.status = 'waived';
  fine.waivedBy = adminUser._id;
  fine.waivedReason = reason || '';
  await fine.save();
  await logAudit({ actor: adminUser, action: 'fine.waived', entityType: 'fine', entityId: fine._id, newValue: { reason } });
  return fine;
}

module.exports = { myFines, createPaymentAttempt, submitReference, adminConfirm, adminReject, recordOffline, waiveFine, receiptNo };
