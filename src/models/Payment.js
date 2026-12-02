'use strict';
const { Schema, model } = require('mongoose');

/** Payment abstraction: `method` says how the member says they paid; `provider`/`providerRef` hold
 *  whatever a real gateway adapter would attach later (Razorpay order/payment IDs, a UPI UTR, etc).
 *  No card data is ever stored — only references to outside systems.
 *  `purpose` distinguishes what the payment is for: an overdue `fine` (the original use of this
 *  model — `fineId` is set) or the one-time `registration` fee collected at sign-up (`fineId` is
 *  null). Both share the same admin confirm/reject flow under Fines & Payments → Payments. */
const paymentSchema = new Schema({
  fineId: { type: Schema.Types.ObjectId, ref: 'Fine', default: null },
  purpose: { type: String, enum: ['fine', 'registration'], default: 'fine' },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  amount: { type: Number, required: true },

  method: { type: String, enum: ['upi', 'razorpay', 'cash', 'other'], default: 'upi' },
  status: { type: String, enum: ['pending', 'awaiting_confirmation', 'paid', 'rejected', 'cancelled'], default: 'pending' },

  reference: { type: String, trim: true, default: '' }, // UTR / transaction id the member typed in
  provider: { type: String, trim: true, default: '' },
  providerRef: { type: String, trim: true, default: '' },

  receiptNo: { type: String, default: null },
  confirmedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  confirmedAt: { type: Date, default: null },
}, { timestamps: true });

paymentSchema.index({ userId: 1 });
paymentSchema.index({ status: 1 });

module.exports = model('Payment', paymentSchema);
