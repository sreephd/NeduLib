'use strict';
const { Schema, model } = require('mongoose');

const auditLogSchema = new Schema({
  actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  actorName: { type: String, default: 'system' },
  action: { type: String, required: true }, // e.g. 'user.approved', 'loan.issued', 'fine.waived'
  entityType: { type: String, required: true },
  entityId: { type: String, default: null },
  oldValue: { type: Schema.Types.Mixed, default: null },
  newValue: { type: Schema.Types.Mixed, default: null },
  ip: { type: String, default: null },
}, { timestamps: { createdAt: true, updatedAt: false } });

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ entityType: 1, entityId: 1 });

// Append-only at the application layer: no route ever updates or deletes an AuditLog document.
module.exports = model('AuditLog', auditLogSchema);
