'use strict';
const crypto = require('crypto');
const validator = require('validator');
const User = require('../models/User');
const Payment = require('../models/Payment');
const { getPolicy } = require('../models/Policy');
const { nextSeq } = require('../models/Counter');
const { Errors } = require('../lib/errors');
const { hashPassword, comparePassword, passwordProblems, signAccessToken, signRefreshToken, normalizeMobile, upiReferenceProblem } = require('../lib/security');
const { Notify } = require('../lib/mailer');
const { logAudit } = require('../lib/audit');
const config = require('../config');

const LOCKOUT_THRESHOLD = 6;
const LOCKOUT_MINUTES = 15;

/** Registration no longer gates on OTP — it gates on an administrator granting access (see
 *  approve()/reject() below). The user row is created with status:'pending' and nobody can log
 *  in until an admin flips it to 'active', at which point a library user number is assigned.
 *  When a registration fee is configured (Policy.registrationFeeAmount > 0), the member must pay
 *  it via the UPI QR shown on the registration page and type in the reference before the form can
 *  be submitted — see Views.register. The reference is recorded as a Payment awaiting the same
 *  admin confirmation flow used for fine payments (Fines & Payments → Payments), independent of
 *  the approve/reject decision itself, so an administrator always keeps final discretion. */
async function register({ fullName, mobile, email, password, confirmPassword, address, homeId, consent, paymentReference }) {
  if (!fullName || fullName.trim().length < 2) throw Errors.badRequest('Please enter your full name.');
  const normMobile = normalizeMobile(mobile);
  if (!normMobile) throw Errors.badRequest('Please enter a valid mobile number.');
  if (!email || !validator.isEmail(email)) throw Errors.badRequest('Please enter a valid email address.');
  if (!address || !address.trim()) throw Errors.badRequest('Please enter your address.');
  if (!homeId) throw Errors.badRequest('Please choose your family/home association.');
  if (password !== confirmPassword) throw Errors.badRequest('Passwords do not match.');
  const problems = passwordProblems(password);
  if (problems.length) throw Errors.badRequest(`Password must have ${problems.join(', ')}.`);
  if (!consent) throw Errors.badRequest('Please accept the library rules to continue.');

  const policy = await getPolicy();
  const feeAmount = Number(policy.registrationFeeAmount) || 0;
  const reference = (paymentReference || '').trim();
  if (feeAmount > 0) {
    if (!reference) throw Errors.badRequest(`Please pay the ₹${feeAmount} registration fee by scanning the UPI QR code and enter the payment reference before submitting.`);
    const problem = upiReferenceProblem(reference);
    if (problem) throw Errors.badRequest(problem);
  }

  const existing = await User.findOne({ $or: [{ mobile: normMobile }, { email: email.trim().toLowerCase() }] });
  if (existing) throw Errors.conflict('An account with that mobile number or email already exists.', 'ALREADY_REGISTERED');

  const passwordHash = await hashPassword(password);
  const user = await User.create({
    fullName: fullName.trim(), mobile: normMobile, email: email.trim().toLowerCase(), passwordHash,
    address: address || '', homeId: homeId || null, consentAt: new Date(),
    role: 'user', status: 'pending',
  });

  let payment = null;
  if (feeAmount > 0) {
    payment = await Payment.create({
      userId: user._id, fineId: null, purpose: 'registration', amount: feeAmount,
      method: 'upi', status: 'awaiting_confirmation', reference,
    });
  }

  await logAudit({ actor: null, action: 'user.registered', entityType: 'user', entityId: user._id, newValue: { mobile: normMobile, email: user.email, registrationFee: payment ? { amount: feeAmount, reference } : null } });
  Notify.adminNewRegistration(user, payment ? { amount: feeAmount, reference } : null).catch((e) => console.error('[mail] admin notify failed:', e.message));

  return { id: user._id, status: user.status };
}

/** Admin action: grants access, assigns the next NEDU_#### library user number, emails the member. */
async function approve(adminUser, userId) {
  const user = await User.findById(userId);
  if (!user) throw Errors.notFound('That member was not found.');
  if (user.status === 'active') throw Errors.conflict('This member is already active.', 'ALREADY_ACTIVE');

  const seq = await nextSeq('libraryUserNumber');
  const libraryUserNumber = 'NEDU_' + String(seq).padStart(4, '0');

  const oldValue = { status: user.status };
  user.status = 'active';
  user.libraryUserNumber = libraryUserNumber;
  user.approvedBy = adminUser._id;
  user.approvedAt = new Date();
  user.rejectedReason = null;
  await user.save();

  await logAudit({ actor: adminUser, action: 'user.approved', entityType: 'user', entityId: user._id, oldValue, newValue: { status: 'active', libraryUserNumber } });
  Notify.userApproved(user).catch((e) => console.error('[mail] approval notify failed:', e.message));
  return user;
}

async function reject(adminUser, userId, reason) {
  const user = await User.findById(userId);
  if (!user) throw Errors.notFound('That member was not found.');
  if (user.status === 'active') throw Errors.conflict('An active member cannot be rejected — suspend them instead.', 'ALREADY_ACTIVE');

  const oldValue = { status: user.status };
  user.status = 'rejected';
  user.rejectedReason = reason || '';
  await user.save();

  await logAudit({ actor: adminUser, action: 'user.rejected', entityType: 'user', entityId: user._id, oldValue, newValue: { status: 'rejected', reason } });
  Notify.userRejected(user, reason).catch((e) => console.error('[mail] rejection notify failed:', e.message));
  return user;
}

async function login(mobileInput, password) {
  const mobile = normalizeMobile(mobileInput);
  if (!mobile) throw Errors.badRequest('Please enter a valid mobile number.');
  const user = await User.findOne({ mobile });
  if (!user) throw Errors.unauthorized('Incorrect mobile number or password.');

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    const mins = Math.ceil((user.lockedUntil - new Date()) / 60000);
    throw Errors.tooMany(`Too many failed attempts. Please try again in ${mins} minute(s).`);
  }

  const ok = await comparePassword(password, user.passwordHash);
  if (!ok) {
    user.failedLoginCount = (user.failedLoginCount || 0) + 1;
    if (user.failedLoginCount >= LOCKOUT_THRESHOLD) {
      user.lockedUntil = new Date(Date.now() + LOCKOUT_MINUTES * 60000);
      user.failedLoginCount = 0;
    }
    await user.save();
    throw Errors.unauthorized('Incorrect mobile number or password.');
  }

  if (user.failedLoginCount || user.lockedUntil) {
    user.failedLoginCount = 0;
    user.lockedUntil = null;
    await user.save();
  }

  if (user.status === 'pending') throw Errors.forbidden('Your account is still awaiting administrator approval. You will receive an email once it is granted.');
  if (user.status === 'suspended') throw Errors.forbidden('Your account has been suspended. Please contact an administrator.');
  if (user.status === 'rejected') throw Errors.forbidden('Your registration was not approved. Please contact an administrator.');
  if (user.status === 'deleted') throw Errors.forbidden('This account no longer exists. Please contact an administrator.');

  const accessToken = signAccessToken(user);
  const refreshToken = signRefreshToken(user, 'na');
  return { user, accessToken, refreshToken };
}

/** Secure password reset: a random token is hashed before storage (never stored in plain form, same
 *  principle as a password hash) and expires in 30 minutes. Deliberately does not reveal whether the
 *  mobile number exists — the response is identical either way. */
async function requestPasswordReset(mobileInput) {
  const mobile = normalizeMobile(mobileInput);
  if (!mobile) throw Errors.badRequest('Please enter a valid mobile number.');
  const user = await User.findOne({ mobile });
  if (user && user.status !== 'rejected' && user.status !== 'deleted') {
    const token = crypto.randomBytes(32).toString('hex');
    user.resetTokenHash = crypto.createHash('sha256').update(token).digest('hex');
    user.resetTokenExpires = new Date(Date.now() + 30 * 60 * 1000);
    await user.save();
    const resetUrl = `${config.publicAppUrl}/#/reset-password?token=${token}&m=${encodeURIComponent(mobile)}`;
    Notify.passwordReset(user, resetUrl).catch((e) => console.error('[mail] reset notify failed:', e.message));
  }
  return { ok: true };
}

async function resetPassword(mobileInput, token, password, confirmPassword) {
  const mobile = normalizeMobile(mobileInput);
  if (!mobile || !token) throw Errors.badRequest('This reset link is invalid.');
  if (password !== confirmPassword) throw Errors.badRequest('Passwords do not match.');
  const problems = passwordProblems(password);
  if (problems.length) throw Errors.badRequest(`Password must have ${problems.join(', ')}.`);

  const user = await User.findOne({ mobile });
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  if (!user || !user.resetTokenHash || user.resetTokenHash !== tokenHash || !user.resetTokenExpires || user.resetTokenExpires < new Date()) {
    throw Errors.badRequest('This reset link is invalid or has expired. Please request a new one.');
  }
  user.passwordHash = await hashPassword(password);
  user.resetTokenHash = null;
  user.resetTokenExpires = null;
  user.failedLoginCount = 0;
  user.lockedUntil = null;
  await user.save();
  await logAudit({ actor: user, action: 'user.password_reset', entityType: 'user', entityId: user._id });
  return { ok: true };
}

/** Web-based first-admin bootstrap (an alternative to running `npm run seed` from a terminal).
 *  Only ever works ONCE — the moment any admin exists, this always refuses, regardless of token. */
async function bootstrapFirstAdmin({ setupToken, fullName, mobile, email, password, confirmPassword }) {
  if (!config.setupToken) throw Errors.forbidden('Web-based setup is not enabled on this deployment. Set the SETUP_TOKEN environment variable first (see SETUP.md).');
  if (!setupToken || setupToken !== config.setupToken) throw Errors.forbidden('That setup key is incorrect.');
  const existingAdmin = await User.findOne({ role: 'admin' });
  if (existingAdmin) throw Errors.conflict('An administrator already exists — this one-time setup page is now disabled.', 'ALREADY_BOOTSTRAPPED');

  if (!fullName || fullName.trim().length < 2) throw Errors.badRequest('Please enter your full name.');
  const normMobile = normalizeMobile(mobile);
  if (!normMobile) throw Errors.badRequest('Please enter a valid mobile number.');
  if (!email || !validator.isEmail(email)) throw Errors.badRequest('Please enter a valid email address.');
  if (password !== confirmPassword) throw Errors.badRequest('Passwords do not match.');
  const problems = passwordProblems(password);
  if (problems.length) throw Errors.badRequest(`Password must have ${problems.join(', ')}.`);

  const existing = await User.findOne({ $or: [{ mobile: normMobile }, { email: email.trim().toLowerCase() }] });
  if (existing) throw Errors.conflict('An account with that mobile number or email already exists.', 'ALREADY_REGISTERED');

  const passwordHash = await hashPassword(password);
  const seq = await nextSeq('libraryUserNumber');
  const libraryUserNumber = 'NEDU_' + String(seq).padStart(4, '0');
  const admin = await User.create({
    fullName: fullName.trim(), mobile: normMobile, email: email.trim().toLowerCase(), passwordHash,
    role: 'admin', status: 'active', libraryUserNumber, consentAt: new Date(), approvedAt: new Date(),
  });
  await logAudit({ actor: admin, action: 'user.bootstrapped_as_admin', entityType: 'user', entityId: admin._id, newValue: { mobile: normMobile, libraryUserNumber } });
  return admin;
}

module.exports = { register, approve, reject, login, requestPasswordReset, resetPassword, bootstrapFirstAdmin };
