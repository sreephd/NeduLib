'use strict';
const { Schema, model } = require('mongoose');

/** A short, public suggestion submitted from the site-wide feedback form (linked from the footer on
 *  every page, or reached by scanning the QR code next to it). Deliberately minimal — name, which
 *  family home the person is connected to, and one suggestion — and open to anyone, signed in or not. */
const siteFeedbackSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  homeId: { type: Schema.Types.ObjectId, ref: 'Home', default: null },
  homeLabel: { type: String, trim: true, default: '' }, // snapshot of the home's name at submission time
  suggestion: { type: String, required: true, trim: true, maxlength: 4000 },
}, { timestamps: true });

siteFeedbackSchema.index({ createdAt: -1 });

module.exports = model('SiteFeedback', siteFeedbackSchema);
