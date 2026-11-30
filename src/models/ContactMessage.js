'use strict';
const { Schema, model } = require('mongoose');

const contactMessageSchema = new Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, trim: true },
  message: { type: String, required: true, trim: true },
  status: { type: String, enum: ['new', 'read'], default: 'new' },
}, { timestamps: true });

module.exports = model('ContactMessage', contactMessageSchema);
