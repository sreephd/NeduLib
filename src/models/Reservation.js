'use strict';
const { Schema, model } = require('mongoose');

/** A member's place in line for a TITLE (Item), not a specific physical copy — any copy of the title
 *  can fulfill it once one comes back, so reservations are only allowed while zero copies of the
 *  title are currently available (see reservationsService.reserve — a title with an available copy
 *  should just be borrowed directly instead).
 *
 *  Lifecycle: 'waiting' (in the FIFO queue, ordered by createdAt) → 'ready' (a specific returned copy
 *  is now held just for this member, for Policy.reservationHoldHours) → either 'fulfilled' (they
 *  scanned that held copy and checked it out) or 'expired' (the hold lapsed, cascading to the next
 *  'waiting' reservation for the same item — see reservationsService.promoteNextInQueue). A member (or
 *  an admin) can also 'cancel' a 'waiting' or 'ready' reservation at any time. */
const reservationSchema = new Schema({
  itemId: { type: Schema.Types.ObjectId, ref: 'Item', required: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  status: { type: String, enum: ['waiting', 'ready', 'fulfilled', 'cancelled', 'expired'], default: 'waiting' },

  // Set only once status becomes 'ready': the one specific copy held for this reservation, and the
  // deadline by which the member must scan/check it out before the hold cascades to the next in line.
  heldCopyId: { type: String, ref: 'Copy', default: null },
  readyAt: { type: Date, default: null },
  expiresAt: { type: Date, default: null },

  fulfilledLoanId: { type: Schema.Types.ObjectId, ref: 'Loan', default: null },
  cancelledBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

// One active (waiting/ready) reservation per member per title — a partial unique index, the same
// pattern Loan already uses for "one active loan per copy" (see Loan.js).
reservationSchema.index(
  { itemId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['waiting', 'ready'] } } }
);
reservationSchema.index({ itemId: 1, status: 1, createdAt: 1 }); // FIFO queue lookups/promotion
reservationSchema.index({ userId: 1, status: 1 });
reservationSchema.index({ status: 1, expiresAt: 1 }); // hold-expiry sweep

module.exports = model('Reservation', reservationSchema);
