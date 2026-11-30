'use strict';
const { Schema, model } = require('mongoose');

const userSchema = new Schema({
  fullName: { type: String, required: true, trim: true },
  mobile: { type: String, required: true, unique: true, trim: true }, // E.164, e.g. +919876543210
  email: { type: String, required: true, trim: true, lowercase: true },
  passwordHash: { type: String, required: true },

  role: { type: String, enum: ['user', 'admin'], default: 'user' },
  // pending  -> registered, awaiting admin approval (cannot log in)
  // active   -> approved, normal use
  // suspended-> admin-disabled, cannot log in or borrow
  // rejected -> admin declined the registration
  status: { type: String, enum: ['pending', 'active', 'suspended', 'rejected'], default: 'pending' },

  // Assigned only at approval time, e.g. "NEDU_0001". Null while pending/rejected.
  libraryUserNumber: { type: String, default: null, unique: true, sparse: true },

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
