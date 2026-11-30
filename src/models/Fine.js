'use strict';
const { Schema, model } = require('mongoose');

const fineSchema = new Schema({
  loanId: { type: Schema.Types.ObjectId, ref: 'Loan', required: true, unique: true }, // one fine per loan, ever
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },

  daysOverdue: { type: Number, required: true, min: 1 },
  ratePerDay: { type: Number, required: true },
  amount: { type: Number, required: true }, // ALWAYS daysOverdue * ratePerDay — never hand-entered (enforced in service layer)

  status: { type: String, enum: ['unpaid', 'paid', 'waived'], default: 'unpaid' },
  paidAt: { type: Date, default: null },
  waivedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  waivedReason: { type: String, default: '' },
}, { timestamps: true });

fineSchema.index({ userId: 1, status: 1 });

module.exports = model('Fine', fineSchema);
