'use strict';
const { Schema, model } = require('mongoose');

const notificationSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  type: { type: String, required: true }, // e.g. 'checkout_confirmation', 'due_soon', 'overdue', ...
  subject: { type: String, required: true },
  body: { type: String, required: true },
  read: { type: Boolean, default: false },
  dedupeKey: { type: String, default: null }, // e.g. `due_soon:${loanId}` so reminders never double-send
}, { timestamps: true });

notificationSchema.index({ userId: 1, read: 1, createdAt: -1 });
notificationSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });

module.exports = model('Notification', notificationSchema);
