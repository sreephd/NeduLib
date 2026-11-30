'use strict';
const { Schema, model } = require('mongoose');

const categorySchema = new Schema({
  name: { type: String, required: true, trim: true, unique: true },
  isActive: { type: Boolean, default: true },
}, { timestamps: true });

module.exports = model('Category', categorySchema);
