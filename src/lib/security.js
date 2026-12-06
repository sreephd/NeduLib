'use strict';
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const config = require('../config');

const hashPassword = (plain) => bcrypt.hash(plain, 12);
const comparePassword = (plain, hash) => bcrypt.compare(plain, hash);

function passwordProblems(pw) {
  const problems = [];
  if (!pw || pw.length < 8) problems.push('at least 8 characters');
  if (pw && pw.length > 128) problems.push('at most 128 characters');
  if (pw && !/[A-Za-z]/.test(pw)) problems.push('at least one letter');
  if (pw && !/[0-9]/.test(pw)) problems.push('at least one digit');
  return problems;
}

function signAccessToken(user) {
  return jwt.sign({ sub: String(user._id), role: user.role, status: user.status }, config.jwt.accessSecret, { expiresIn: config.jwt.accessTtl });
}
function signRefreshToken(user, tokenId) {
  return jwt.sign({ sub: String(user._id), jti: tokenId }, config.jwt.refreshSecret, { expiresIn: config.jwt.refreshTtl });
}
function verifyAccessToken(token) { return jwt.verify(token, config.jwt.accessSecret); }
function verifyRefreshToken(token) { return jwt.verify(token, config.jwt.refreshSecret); }

const newTokenId = () => crypto.randomBytes(24).toString('hex');

/** E.164-ish normalization, defaulting bare 10-digit Indian mobile numbers to +91 — same rule the
 *  Firebase build used, kept for continuity with any data family members already associate with their number. */
function normalizeMobile(input) {
  if (typeof input !== 'string') return null;
  let s = input.replace(/[\s\-().]/g, '');
  if (!/^\+?\d{7,15}$/.test(s)) return null;
  if (s.startsWith('+')) return s;
  if (s.startsWith('00')) return '+' + s.slice(2);
  if (/^[6-9]\d{9}$/.test(s)) return '+91' + s;
  if (/^0[6-9]\d{9}$/.test(s)) return '+91' + s.slice(1);
  if (/^91[6-9]\d{9}$/.test(s)) return '+' + s;
  return null;
}

function maskMobile(m) { return m ? m.slice(0, 3) + '•'.repeat(Math.max(0, m.length - 6)) + m.slice(-3) : ''; }

/** Real format validation for a member-submitted UPI payment reference, not just a digit count for
 *  its own sake: every UPI transfer settles with a bank-assigned UTR (also called an RRN —
 *  Retrieval Reference Number) which NPCI defines as exactly 12 numeric digits, the same number
 *  every UPI app (GPay/PhonePe/Paytm/BHIM/etc) shows the payer after a successful transfer. So this
 *  checks the submitted text against that actual standard — not an arbitrary length. It still can't
 *  confirm the money really moved (that needs a bank/gateway API integration, e.g. Razorpay webhooks),
 *  so an administrator still manually cross-checks the reference against their bank statement before
 *  confirming the payment; this just catches obviously-wrong or placeholder text (e.g. "paid", "123",
 *  a phone number) before it reaches that admin queue. */
function upiReferenceProblem(reference) {
  const cleaned = String(reference || '').replace(/[\s-]/g, '');
  if (!cleaned) return 'Please enter the UPI payment reference (UTR) number.';
  if (!/^\d{12}$/.test(cleaned)) return 'Please enter the 12-digit UPI reference/UTR number shown in your UPI app after payment (e.g. 123456789012) — not a different code.';
  return null;
}

module.exports = {
  hashPassword, comparePassword, passwordProblems,
  signAccessToken, signRefreshToken, verifyAccessToken, verifyRefreshToken, newTokenId,
  normalizeMobile, maskMobile, upiReferenceProblem,
};
