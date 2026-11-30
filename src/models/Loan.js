'use strict';
const { Schema, model } = require('mongoose');

const loanSchema = new Schema({
  copyId: { type: String, ref: 'Copy', required: true },
  itemId: { type: Schema.Types.ObjectId, ref: 'Item', required: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },

  status: { type: String, enum: ['active', 'returned', 'lost'], default: 'active' },

  issuedDate: { type: String, required: true },       // YYYY-MM-DD
  issuedAt: { type: Date, default: null },            // exact issue timestamp, for emails/receipts
  loanPeriodDays: { type: Number, required: true },
  originalDueDate: { type: String, required: true },   // YYYY-MM-DD, fixed at checkout
  dueDate: { type: String, required: true },           // YYYY-MM-DD, moves on renewal
  issuedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },

  renewalCount: { type: Number, default: 0 },          // 0 or 1, never more
  renewedAt: { type: Date, default: null },
  previousDueDate: { type: String, default: null },

  returnedDate: { type: String, default: null },
  returnedAt: { type: Date, default: null },
  returnedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  returnNote: { type: String, default: '' },

  // --- member feedback, collected after a return is processed by an administrator ---
  feedbackGiven: { type: Boolean, default: false },
  feedbackRequestedAt: { type: Date, default: null },

  // --- reminder-job bookkeeping, so the daily cron doesn't re-notify the same loan repeatedly ---
  dueSoonNotified: { type: Boolean, default: false },
  lastOverdueNotifiedDate: { type: String, default: null }, // YYYY-MM-DD of the last overdue email sent
}, { timestamps: true });

// The real "no two active loans on one copy" guarantee: MongoDB itself refuses a second document
// with status:'active' for a copyId already holding one. Equivalent to the Firestore lock-document
// pattern used in the previous build, but enforced natively by the database.
loanSchema.index({ copyId: 1 }, { unique: true, partialFilterExpression: { status: 'active' } });
loanSchema.index({ userId: 1, status: 1 });
loanSchema.index({ status: 1, dueDate: 1 });

module.exports = model('Loan', loanSchema);
