'use strict';
const { Schema, model } = require('mongoose');

const itemSchema = new Schema({
  itemType: { type: String, enum: ['book', 'cd', 'dvd', 'cassette', 'other'], required: true },
  title: { type: String, required: true, trim: true },
  author: { type: String, trim: true, default: '' },
  isbn: { type: String, trim: true, default: '' },
  publisher: { type: String, trim: true, default: '' },
  publicationYear: { type: Number, default: null },
  edition: { type: String, trim: true, default: '' },
  language: { type: String, trim: true, default: 'English' },
  categoryId: { type: Schema.Types.ObjectId, ref: 'Category', default: null },
  description: { type: String, trim: true, default: '' },
  keywords: [{ type: String, trim: true }],

  isActive: { type: Boolean, default: true }, // false = archived (never hard-deleted once catalogued)
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true });

itemSchema.index({ title: 'text', author: 'text', keywords: 'text', isbn: 'text' });
itemSchema.index({ itemType: 1 });
itemSchema.index({ categoryId: 1 });

module.exports = model('Item', itemSchema);
