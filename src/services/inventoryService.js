'use strict';
const Home = require('../models/Home');
const Category = require('../models/Category');
const Item = require('../models/Item');
const Copy = require('../models/Copy');
const { nextSeq } = require('../models/Counter');
const { Errors } = require('../lib/errors');
const config = require('../config');
const { logAudit } = require('../lib/audit');

/** Reserves `count` consecutive, globally-unique copy codes for a home, e.g. KPM00001, KPM00002.
 *  Format: shortCode + zero-padded sequence, never longer than config.codeMaxLen characters total. */
async function reserveCodes(home, count) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    const seq = await nextSeq(`homeSeq:${home.shortCode}`);
    const padLen = Math.max(1, config.codeMaxLen - home.shortCode.length);
    const code = home.shortCode + String(seq).padStart(padLen, '0');
    if (code.length > config.codeMaxLen) {
      throw Errors.conflict(`Ran out of room in the ${config.codeMaxLen}-character code format for home "${home.shortCode}". Contact the developer to extend it.`, 'CODE_SPACE_EXHAUSTED');
    }
    codes.push(code);
  }
  return codes;
}

function qrPayload(code) {
  return `${config.publicAppUrl}/#/c/${code}`;
}

async function createItem(adminUser, data) {
  const item = await Item.create({ ...data, createdBy: adminUser._id });
  await logAudit({ actor: adminUser, action: 'item.created', entityType: 'item', entityId: item._id, newValue: data });
  return item;
}

async function updateItem(adminUser, itemId, patch) {
  const before = await Item.findById(itemId);
  if (!before) throw Errors.notFound('That title was not found.');
  const oldValue = before.toObject();
  Object.assign(before, patch);
  await before.save();
  await logAudit({ actor: adminUser, action: 'item.updated', entityType: 'item', entityId: before._id, oldValue, newValue: patch });
  return before;
}

async function addCopies(adminUser, itemId, { homeId, count, condition, acquisitionDate, priceValue, shelfLocation, remarks }) {
  const item = await Item.findById(itemId);
  if (!item) throw Errors.notFound('That title was not found.');
  const home = await Home.findById(homeId);
  if (!home || !home.isActive) throw Errors.badRequest('Please choose a valid, active home/library location.');
  const n = Math.max(1, Math.min(100, Number(count) || 1));
  const codes = await reserveCodes(home, n);
  const docs = codes.map((code) => ({
    _id: code, itemId: item._id, homeId: home._id, status: 'available',
    condition: condition || 'Good', acquisitionDate: acquisitionDate || null, priceValue: priceValue ?? null,
    shelfLocation: shelfLocation || '', remarks: remarks || '', createdBy: adminUser._id,
  }));
  const created = await Copy.insertMany(docs);
  await logAudit({ actor: adminUser, action: 'copy.created', entityType: 'item', entityId: item._id, newValue: { codes } });
  return created;
}

async function updateCopy(adminUser, code, patch) {
  const before = await Copy.findById(code);
  if (!before) throw Errors.notFound('That copy was not found.');
  if (patch.status && before.status === 'issued' && patch.status !== 'issued' && patch.status !== 'available') {
    // allow marking lost/damaged even while issued (the loan stays open and is closed via the return flow)
  }
  const oldValue = before.toObject();
  Object.assign(before, patch);
  await before.save();
  await logAudit({ actor: adminUser, action: 'copy.updated', entityType: 'copy', entityId: before._id, oldValue, newValue: patch });
  return before;
}

async function markLabelsPrinted(codes) {
  await Copy.updateMany({ _id: { $in: codes } }, { $set: { labelPrintedAt: new Date() } });
}

async function createHome(adminUser, data) {
  const home = await Home.create({ ...data, shortCode: String(data.shortCode).toUpperCase() });
  await logAudit({ actor: adminUser, action: 'home.created', entityType: 'home', entityId: home._id, newValue: data });
  return home;
}

async function updateHome(adminUser, homeId, patch) {
  const before = await Home.findById(homeId);
  if (!before) throw Errors.notFound('That home was not found.');
  if (patch.shortCode && patch.shortCode.toUpperCase() !== before.shortCode) {
    const seq = await require('../models/Counter').Counter.findById(`homeSeq:${before.shortCode}`);
    if (seq && seq.seq > 0) throw Errors.conflict('This home\'s short code cannot change once copies have been issued from it.', 'CODE_LOCKED');
  }
  const oldValue = before.toObject();
  Object.assign(before, patch);
  await before.save();
  await logAudit({ actor: adminUser, action: 'home.updated', entityType: 'home', entityId: before._id, oldValue, newValue: patch });
  return before;
}

async function createCategory(adminUser, name) {
  const cat = await Category.create({ name });
  await logAudit({ actor: adminUser, action: 'category.created', entityType: 'category', entityId: cat._id, newValue: { name } });
  return cat;
}

module.exports = {
  reserveCodes, qrPayload, createItem, updateItem, addCopies, updateCopy, markLabelsPrinted,
  createHome, updateHome, createCategory,
};
