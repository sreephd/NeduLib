'use strict';
const { Schema, model } = require('mongoose');

const userSchema = new Schema({
  fullName: { type: String, required: true, trim: true },
  mobile: { type: String, required: true, unique: true, trim: true }, // E.164, e.g. +919876543210
  email: { type: String, required: true, trim: true, lowercase: true },
  passwordHash: { type: String, required: true },

  // 'subadmin' is a home-scoped administrator: same admin UI as a full admin except Audit Logs and
  // global System settings (Library Policies, Homes/Locations), and every list/action they touch is
  // filtered down to copies/loans/users/fines belonging to `manageHomeId` — see src/lib/scope.js.
  role: { type: String, enum: ['user', 'admin', 'subadmin'], default: 'user' },
  // Only meaningful when role:'subadmin' — which home this person administers. Deliberately a
  // separate field from `homeId` below (their own personal family/home association from
  // registration): the two usually coincide but aren't required to, and keeping them separate
  // avoids ever silently repurposing a member's own home association as an admin permission.
  manageHomeId: { type: Schema.Types.ObjectId, ref: 'Home', default: null },
  // pending  -> registered, awaiting admin approval (cannot log in)
  // active   -> approved, normal use
  // suspended-> admin-disabled, cannot log in or borrow
  // rejected -> admin declined the registration
  // deleted  -> soft-deleted by an admin (see users.routes.js DELETE /:id); cannot log in; loan/
  //             fine/payment history is left untouched and still reports correctly, member is just
  //             hidden from the Pending/Active/Suspended lists and from new circulation
  status: { type: String, enum: ['pending', 'active', 'suspended', 'rejected', 'deleted'], default: 'pending' },
  deletedAt: { type: Date, default: null },
  deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },

  // Assigned only at approval time, e.g. "NEDU_0001". Left entirely UNSET (not null) while
  // pending/rejected/suspended-without-approval — this is deliberate, not an oversight. A sparse
  // unique index only excludes documents where the field is *missing*; it still enforces
  // uniqueness across documents where the field is explicitly `null`. A `default: null` here would
  // make every new registration write an explicit null into this field, so the second pending user
  // ever created would collide with the first on this very index — exactly the
  // "that library user number is already in use" error that this comment is here to prevent anyone
  // from reintroducing. Do not add a `default` to this field.
  libraryUserNumber: { type: String, unique: true, sparse: true },

  address: { type: String, trim: true, default: '' },
  homeId: { type: Schema.Types.ObjectId, ref: 'Home', default: null },
  consentAt: { type: Date, default: null },

  activeLoanCount: { type: Number, default: 0 },

  approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  approvedAt: { type: Date, default: null },
  rejectedReason: { type: String, default: null },

  // --- brute-force protection ---
  failedLoginCount: { type: Number, default: 0 },
  lockedUntil: { type: Date, default: null },

  // --- password reset ---
  resetTokenHash: { type: String, default: null },
  resetTokenExpires: { type: Date, default: null },
}, { timestamps: true });

userSchema.index({ status: 1 });
userSchema.index({ role: 1 });

module.exports = model('User', userSchema);
