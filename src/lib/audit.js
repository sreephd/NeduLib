'use strict';
const AuditLog = require('../models/AuditLog');

async function logAudit({ actor, action, entityType, entityId, oldValue, newValue, ip }) {
  try {
    await AuditLog.create({
      actorId: actor ? actor._id : null,
      actorName: actor ? actor.fullName : 'system',
      action, entityType, entityId: entityId ? String(entityId) : null,
      oldValue: oldValue ?? null, newValue: newValue ?? null,
      ip: ip || null,
    });
  } catch (err) {
    console.error('[audit] failed to write audit log entry:', err.message);
  }
}

module.exports = { logAudit };
