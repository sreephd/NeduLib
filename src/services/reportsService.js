'use strict';
const Loan = require('../models/Loan');
const Copy = require('../models/Copy');
const Item = require('../models/Item');
const Home = require('../models/Home');
const User = require('../models/User');
const Fine = require('../models/Fine');

async function hydrate(loans) {
  const itemIds = [...new Set(loans.map((l) => String(l.itemId)))];
  const userIds = [...new Set(loans.map((l) => String(l.userId)))];
  const copyIds = [...new Set(loans.map((l) => l.copyId))];
  const [items, users, copies] = await Promise.all([
    Item.find({ _id: { $in: itemIds } }).lean(),
    User.find({ _id: { $in: userIds } }).lean(),
    Copy.find({ _id: { $in: copyIds } }).lean(),
  ]);
  const homeIds = [...new Set(copies.map((c) => String(c.homeId)))];
  const homes = await Home.find({ _id: { $in: homeIds } }).lean();
  const itemMap = Object.fromEntries(items.map((i) => [String(i._id), i]));
  const userMap = Object.fromEntries(users.map((u) => [String(u._id), u]));
  const copyMap = Object.fromEntries(copies.map((c) => [c._id, c]));
  const homeMap = Object.fromEntries(homes.map((h) => [String(h._id), h]));
  return { itemMap, userMap, copyMap, homeMap };
}

async function issuesReport({ from, to, homeId }) {
  const q = { issuedDate: { $gte: from, $lte: to } };
  const loans = await Loan.find(q).sort({ issuedDate: 1 }).lean();
  const { itemMap, userMap, copyMap, homeMap } = await hydrate(loans);
  let rows = loans.map((l) => ({
    date: l.issuedDate, code: l.copyId, title: itemMap[l.itemId]?.title || '—',
    user: userMap[l.userId]?.fullName || '—', libraryUserNumber: userMap[l.userId]?.libraryUserNumber || '—',
    home: homeMap[copyMap[l.copyId]?.homeId]?.name || '—', dueDate: l.dueDate, status: l.status,
  }));
  if (homeId) rows = rows.filter((r) => String(copyMap[r.code]?.homeId) === String(homeId));
  return { title: 'Issue report', columns: issueCols, rows, range: { from, to } };
}
const issueCols = [
  { key: 'date', label: 'Issue date' }, { key: 'code', label: 'Copy code' }, { key: 'title', label: 'Title' },
  { key: 'user', label: 'Member' }, { key: 'libraryUserNumber', label: 'Library #' }, { key: 'home', label: 'Home' },
  { key: 'dueDate', label: 'Due date' }, { key: 'status', label: 'Status' },
];

async function returnsReport({ from, to, homeId }) {
  const q = { status: 'returned', returnedDate: { $gte: from, $lte: to } };
  const loans = await Loan.find(q).sort({ returnedDate: 1 }).lean();
  const { itemMap, userMap, copyMap, homeMap } = await hydrate(loans);
  const fines = await Fine.find({ loanId: { $in: loans.map((l) => l._id) } }).lean();
  const fineByLoan = Object.fromEntries(fines.map((f) => [String(f.loanId), f]));
  let rows = loans.map((l) => ({
    date: l.returnedDate, code: l.copyId, title: itemMap[l.itemId]?.title || '—',
    user: userMap[l.userId]?.fullName || '—', home: homeMap[copyMap[l.copyId]?.homeId]?.name || '—',
    dueDate: l.dueDate, fine: fineByLoan[String(l._id)]?.amount || 0,
  }));
  if (homeId) rows = rows.filter((r) => String(copyMap[r.code]?.homeId) === String(homeId));
  return { title: 'Return report', columns: returnCols, rows, range: { from, to } };
}
const returnCols = [
  { key: 'date', label: 'Return date' }, { key: 'code', label: 'Copy code' }, { key: 'title', label: 'Title' },
  { key: 'user', label: 'Member' }, { key: 'home', label: 'Home' }, { key: 'dueDate', label: 'Due date' },
  { key: 'fine', label: 'Fine (₹)', type: 'money' },
];

async function fineDefaultersReport({ from, to, homeId }) {
  const fines = await Fine.find({ status: { $ne: 'waived' }, createdAt: { $gte: new Date(from), $lte: new Date(to + 'T23:59:59') } }).sort({ createdAt: -1 }).lean();
  const loans = await Loan.find({ _id: { $in: fines.map((f) => f.loanId) } }).lean();
  const loanMap = Object.fromEntries(loans.map((l) => [String(l._id), l]));
  const { itemMap, userMap, copyMap } = await hydrate(loans);
  let rows = fines.map((f) => {
    const loan = loanMap[String(f.loanId)];
    return {
      user: userMap[f.userId]?.fullName || '—', libraryUserNumber: userMap[f.userId]?.libraryUserNumber || '—',
      title: loan ? itemMap[loan.itemId]?.title : '—', dueDate: loan?.dueDate, returnDate: loan?.returnedDate || '—',
      daysOverdue: f.daysOverdue, fine: f.amount, status: f.status,
      _copyId: loan?.copyId || null,
    };
  });
  if (homeId) rows = rows.filter((r) => String(copyMap[r._copyId]?.homeId) === String(homeId));
  rows = rows.map(({ _copyId, ...r }) => r);
  return { title: 'Fine defaulters', columns: defaulterCols, rows, range: { from, to } };
}
const defaulterCols = [
  { key: 'user', label: 'Member' }, { key: 'libraryUserNumber', label: 'Library #' }, { key: 'title', label: 'Title' },
  { key: 'dueDate', label: 'Due date' }, { key: 'returnDate', label: 'Return date' },
  { key: 'daysOverdue', label: 'Days overdue', type: 'int' }, { key: 'fine', label: 'Fine (₹)', type: 'money' }, { key: 'status', label: 'Payment status' },
];

async function homeInventoryReport({ homeId } = {}) {
  const homes = await (homeId ? Home.find({ _id: homeId }) : Home.find()).sort({ name: 1 }).lean();
  const rows = [];
  for (const h of homes) {
    const copies = await Copy.find({ homeId: h._id }).lean();
    const items = new Set(copies.map((c) => String(c.itemId)));
    rows.push({
      home: h.name, items: items.size, copies: copies.length,
      available: copies.filter((c) => c.status === 'available').length,
      issued: copies.filter((c) => c.status === 'issued').length,
      lost: copies.filter((c) => c.status === 'lost').length,
    });
  }
  return { title: 'Home-wise inventory', columns: homeInvCols, rows, range: { from: '—', to: '—' } };
}
const homeInvCols = [
  { key: 'home', label: 'Home' }, { key: 'items', label: 'Titles', type: 'int' }, { key: 'copies', label: 'Copies', type: 'int' },
  { key: 'available', label: 'Available', type: 'int' }, { key: 'issued', label: 'Issued', type: 'int' }, { key: 'lost', label: 'Lost', type: 'int' },
];

async function homeCirculationReport({ from, to, homeId }) {
  const homes = await (homeId ? Home.find({ _id: homeId }) : Home.find()).sort({ name: 1 }).lean();
  const rows = [];
  for (const h of homes) {
    const copies = await Copy.find({ homeId: h._id }).lean();
    const codes = copies.map((c) => c._id);
    const issues = await Loan.countDocuments({ copyId: { $in: codes }, issuedDate: { $gte: from, $lte: to } });
    const returns = await Loan.countDocuments({ copyId: { $in: codes }, status: 'returned', returnedDate: { $gte: from, $lte: to } });
    const active = await Loan.countDocuments({ copyId: { $in: codes }, status: 'active' });
    const overdue = await Loan.countDocuments({ copyId: { $in: codes }, status: 'active', dueDate: { $lt: require('../lib/time').todayLocal() } });
    rows.push({ home: h.name, issues, returns, activeLoans: active, overdue });
  }
  return { title: 'Home-wise circulation', columns: homeCircCols, rows, range: { from, to } };
}
const homeCircCols = [
  { key: 'home', label: 'Home' }, { key: 'issues', label: 'Issues', type: 'int' }, { key: 'returns', label: 'Returns', type: 'int' },
  { key: 'activeLoans', label: 'Active loans', type: 'int' }, { key: 'overdue', label: 'Overdue', type: 'int' },
];

async function userHistoryReport(userId) {
  const loans = await Loan.find({ userId }).sort({ issuedDate: -1 }).lean();
  const { itemMap, copyMap, homeMap } = await hydrate(loans);
  const rows = loans.map((l) => ({
    date: l.issuedDate, code: l.copyId, title: itemMap[l.itemId]?.title || '—',
    home: homeMap[copyMap[l.copyId]?.homeId]?.name || '—', dueDate: l.dueDate,
    returnedDate: l.returnedDate || '—', status: l.status, renewed: l.renewalCount > 0 ? 'Yes' : 'No',
  }));
  return { title: 'Borrowing history', columns: userHistCols, rows, range: { from: '—', to: '—' } };
}
const userHistCols = [
  { key: 'date', label: 'Issue date' }, { key: 'code', label: 'Copy' }, { key: 'title', label: 'Title' }, { key: 'home', label: 'Home' },
  { key: 'dueDate', label: 'Due date' }, { key: 'returnedDate', label: 'Returned' }, { key: 'status', label: 'Status' }, { key: 'renewed', label: 'Renewed' },
];

async function inventoryReport({ homeId } = {}) {
  const items = await Item.find().lean();
  const copies = await (homeId ? Copy.find({ homeId }) : Copy.find()).lean();
  const byItem = {};
  for (const c of copies) (byItem[String(c.itemId)] ||= []).push(c);
  let rows = items.map((i) => {
    const cs = byItem[String(i._id)] || [];
    return {
      title: i.title, author: i.author || '—', type: i.itemType, copies: cs.length,
      available: cs.filter((c) => c.status === 'available').length, isActive: i.isActive ? 'Active' : 'Archived',
    };
  });
  // When scoped to one home, a title with zero copies there is noise, not inventory — drop it.
  if (homeId) rows = rows.filter((r) => r.copies > 0);
  return { title: 'Inventory', columns: invCols, rows, range: { from: '—', to: '—' } };
}
const invCols = [
  { key: 'title', label: 'Title' }, { key: 'author', label: 'Author' }, { key: 'type', label: 'Type' },
  { key: 'copies', label: 'Copies', type: 'int' }, { key: 'available', label: 'Available', type: 'int' }, { key: 'isActive', label: 'Status' },
];

module.exports = { issuesReport, returnsReport, fineDefaultersReport, homeInventoryReport, homeCirculationReport, userHistoryReport, inventoryReport };
