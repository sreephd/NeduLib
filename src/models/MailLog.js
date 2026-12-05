'use strict';
const { Schema, model } = require('mongoose');

/** One row per outbound email attempt. Exists purely for reliability: nodemailer's `sendMail` was
 *  previously fire-and-forget with no record kept of a failure anywhere but the server's console log
 *  (which nobody can see once Render rotates it) — so a failed send before this model existed is
 *  simply gone, with no way to know it happened or to retry it. From here on, every attempt is
 *  recorded, `status:'failed'` rows are retried automatically every few minutes (see mailer.js's
 *  `retryFailedMail`), and an admin can also manually trigger a resend for one member
 *  (POST /api/users/:id/resend-notification) regardless of why the original attempt failed. */
const mailLogSchema = new Schema({
  to: { type: String, required: true },
  subject: { type: String, required: true },
  html: { type: String, required: true },
  status: { type: String, enum: ['sent', 'failed'], default: 'failed' },
  attempts: { type: Number, default: 0 },
  lastError: { type: String, default: '' },
  sentAt: { type: Date, default: null },
}, { timestamps: true });

mailLogSchema.index({ status: 1, attempts: 1, updatedAt: 1 });

module.exports = model('MailLog', mailLogSchema);
