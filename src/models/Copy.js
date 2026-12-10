'use strict';
const { Schema, model } = require('mongoose');

const copySchema = new Schema({
  // The QR code itself IS the document id (e.g. "KPM00001") — Mongo natively rejects a second
  // insert with the same _id, which is exactly how global uniqueness of copy codes is guaranteed.
  _id: { type: String, required: true },
  itemId: { type: Schema.Types.ObjectId, ref: 'Item', required: true },
  homeId: { type: Schema.Types.ObjectId, ref: 'Home', required: true },

  // 'reserved': this specific copy was just returned and is being held for the next member in a
  // reservation queue (see Reservation.js / reservationsService.js) — not available for walk-in
  // checkout by anyone else, but not "issued" either. Cascades back to 'available' (or to the next
  // reservee) once the hold is fulfilled, cancelled, or expires.
  status: { type: String, enum: ['available', 'issued', 'reserved', 'lost', 'damaged', 'maintenance', 'archived'], default: 'available' },
  condition: { type: String, trim: true, default: 'Good' },
  acquisitionDate: { type: String, default: null }, // YYYY-MM-DD
  priceValue: { type: Number, default: null },
  shelfLocation: { type: String, trim: true, default: '' },
  remarks: { type: String, trim: true, default: '' },

  labelPrintedAt: { type: Date, default: null },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true, _id: false });

copySchema.index({ itemId: 1 });
copySchema.index({ homeId: 1 });
copySchema.index({ status: 1 });

module.exports = model('Copy', copySchema);
