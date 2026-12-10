'use strict';
const { Schema, model } = require('mongoose');
const config = require('../config');

const policySchema = new Schema({
  _id: { type: String, default: 'library' },
  loanDays: { type: Number, default: config.policy.loanDays },
  maxActiveLoans: { type: Number, default: config.policy.maxActiveLoans },
  finePerDay: { type: Number, default: config.policy.finePerDay },
  renewalDays: { type: Number, default: config.policy.renewalDays },
  reminderDaysBefore: { type: Number, default: config.policy.reminderDaysBefore },
  libraryName: { type: String, default: config.policy.libraryName },
  upiVpa: { type: String, default: '' },        // e.g. "nedulib@okhdfcbank" — leave blank to hide the UPI payment option
  upiPayeeName: { type: String, default: 'NeduLib' },
  // One-time registration fee collected via UPI QR at sign-up (see Views.register). Set to 0 to
  // stop requiring it — the registration form then skips the fee section entirely.
  registrationFeeAmount: { type: Number, default: 49 },
  // Reservations/waiting-list (see Reservation.js, reservationsService.js): how many active
  // (waiting + ready) reservations one member may hold at once, and how long a returned copy is held
  // just for the next person in line before the hold lapses and cascades to whoever is next.
  maxActiveReservations: { type: Number, default: config.policy.maxActiveReservations },
  reservationHoldHours: { type: Number, default: config.policy.reservationHoldHours },
  rulesText: {
    type: String,
    default: 'Borrow responsibly: up to 3 items at a time for 30 days, one renewal of 5 days (requested on or before the due date), and ₹5 per day for late returns.',
  },
}, { timestamps: true, _id: false });

const Policy = model('Policy', policySchema);

async function getPolicy() {
  let p = await Policy.findById('library');
  if (!p) p = await Policy.create({ _id: 'library' });
  return p;
}

module.exports = { Policy, getPolicy };
