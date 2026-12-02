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

  // A small data: URI (JPEG, resized/compressed client-side before upload — see items.routes.js's
  // size guard) rather than a file path: this deployment's disk is ephemeral, so anything saved to
  // the filesystem would vanish on the next redeploy/restart. Storing the photo inline in the
  // document avoids needing any separate file/object storage for a family-scale catalogue.
  photoUrl: { type: String, default: '' },

  isActive: { type: Boolean, default: true }, // false = archived (never hard-deleted once catalogued)
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true });

itemSchema.index({ title: 'text', author: 'text', keywords: 'text', isbn: 'text' });
itemSchema.index({ itemType: 1 });
itemSchema.index({ categoryId: 1 });

module.exports = model('Item', itemSchema);
