'use strict';
const { Schema, model } = require('mongoose');

/** One short note from a member about a specific material, collected after an administrator has
 *  confirmed that item's return. Shown on the item's detail page so other family members browsing
 *  the collection can see what people thought of it — part discoverability, part "why we're doing
 *  this" per the family's own words. */
const feedbackSchema = new Schema({
  loanId: { type: Schema.Types.ObjectId, ref: 'Loan', required: true, unique: true }, // one note per loan
  itemId: { type: Schema.Types.ObjectId, ref: 'Item', required: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  comment: { type: String, required: true, trim: true, maxlength: 2000 },
}, { timestamps: true });

feedbackSchema.index({ itemId: 1, createdAt: -1 });

module.exports = model('Feedback', feedbackSchema);
