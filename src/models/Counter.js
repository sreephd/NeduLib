'use strict';
const { Schema, model } = require('mongoose');

/** Generic atomic sequence counter, used for library user numbers (NEDU_0001, NEDU_0002, ...) and
 *  for per-home QR code sequences (KPM00001, KPM00002, ...). One document per counter key. */
const counterSchema = new Schema({
  _id: { type: String, required: true }, // e.g. "libraryUserNumber" or "homeSeq:KPM"
  seq: { type: Number, default: 0 },
});

const Counter = model('Counter', counterSchema);

/** Atomically increments and returns the NEW value — safe under concurrent requests. */
async function nextSeq(key, session) {
  const doc = await Counter.findByIdAndUpdate(
    key,
    { $inc: { seq: 1 } },
    { upsert: true, new: true, session }
  );
  return doc.seq;
}

module.exports = { Counter, nextSeq };
