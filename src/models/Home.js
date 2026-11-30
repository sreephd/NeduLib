'use strict';
const { Schema, model } = require('mongoose');

const homeSchema = new Schema({
  shortCode: { type: String, required: true, unique: true, uppercase: true, trim: true, maxlength: 4 },
  name: { type: String, required: true, trim: true },
  address: { type: String, trim: true, default: '' },
  contact: { type: String, trim: true, default: '' },
  description: { type: String, trim: true, default: '' },
  isActive: { type: Boolean, default: true },
  nextSeq: { type: Number, default: 1 }, // informational mirror of the Counter value, for display only
}, { timestamps: true });

module.exports = model('Home', homeSchema);
