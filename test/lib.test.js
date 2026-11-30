'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { addDays, diffDays, isOnOrBefore } = require('../src/lib/time');
const { passwordProblems, normalizeMobile, maskMobile } = require('../src/lib/security');

test('addDays: 30-day loan period matches the spec example (10 Sep -> 10 Oct)', () => {
  assert.equal(addDays('2026-09-10', 30), '2026-10-10');
});

test('addDays: 5-day renewal matches the spec example (10 Oct -> 15 Oct)', () => {
  assert.equal(addDays('2026-10-10', 5), '2026-10-15');
});

test('diffDays: fine calculation example (due 10 Oct, returned 13 Oct -> 3 days overdue -> ₹15)', () => {
  const daysOverdue = diffDays('2026-10-10', '2026-10-13');
  assert.equal(daysOverdue, 3);
  assert.equal(daysOverdue * 5, 15);
});

test('diffDays: on-time return is zero, never negative-fine territory', () => {
  assert.equal(Math.max(0, diffDays('2026-10-10', '2026-10-08')), 0);
});

test('isOnOrBefore: renewal allowed exactly on the due date, not after', () => {
  assert.equal(isOnOrBefore('2026-10-10', '2026-10-10'), true);
  assert.equal(isOnOrBefore('2026-10-11', '2026-10-10'), false);
});

test('normalizeMobile: bare 10-digit Indian number gets +91', () => {
  assert.equal(normalizeMobile('9876543210'), '+919876543210');
});
test('normalizeMobile: leading-zero form', () => {
  assert.equal(normalizeMobile('09876543210'), '+919876543210');
});
test('normalizeMobile: already E.164', () => {
  assert.equal(normalizeMobile('+919876543210'), '+919876543210');
});
test('normalizeMobile: garbage input rejected', () => {
  assert.equal(normalizeMobile('abc123'), null);
  assert.equal(normalizeMobile('123'), null);
});

test('passwordProblems: weak passwords are rejected with specific reasons', () => {
  assert.deepEqual(passwordProblems('short1'), ['at least 8 characters']);
  assert.deepEqual(passwordProblems('alllettersnodigits'), ['at least one digit']);
  assert.deepEqual(passwordProblems('12345678'), ['at least one letter']);
  assert.deepEqual(passwordProblems('GoodPass123'), []);
});

test('maskMobile: hides the middle digits', () => {
  assert.equal(maskMobile('+919876543210'), '+91•••••••210');
});

test('QR code format: home prefix + padded sequence never exceeds 8 chars (KPM00001 example from spec)', () => {
  const codeMaxLen = 8;
  function formatCode(shortCode, seq) {
    const padLen = Math.max(1, codeMaxLen - shortCode.length);
    return shortCode + String(seq).padStart(padLen, '0');
  }
  assert.equal(formatCode('KPM', 1), 'KPM00001');
  assert.equal(formatCode('VNLY', 1), 'VNLY0001');
  assert.equal(formatCode('SKP', 1), 'SKP00001');
  assert.equal(formatCode('DLHY', 1), 'DLHY0001');
  assert.ok(formatCode('KPM', 1).length <= codeMaxLen);
  assert.ok(formatCode('DLHY', 9999).length <= codeMaxLen);
});

test('library user number format: NEDU_0001 style, per spec', () => {
  const format = (seq) => 'NEDU_' + String(seq).padStart(4, '0');
  assert.equal(format(1), 'NEDU_0001');
  assert.equal(format(23), 'NEDU_0023');
  assert.equal(format(10000), 'NEDU_10000'); // grows past 4 digits gracefully instead of truncating
});
