'use strict';
const router = require('express').Router();
const reports = require('../services/reportsService');
const { requireAuth, requireStaff } = require('../middleware/auth');
const { Errors } = require('../lib/errors');
const { todayLocal, addDays } = require('../lib/time');

const HANDLERS = {
  issues: (q) => reports.issuesReport(q),
  returns: (q) => reports.returnsReport(q),
  fine_defaulters: (q) => reports.fineDefaultersReport(q),
  home_inventory: (q) => reports.homeInventoryReport(q),
  home_circulation: (q) => reports.homeCirculationReport(q),
  inventory: (q) => reports.inventoryReport(q),
};

router.get('/:type', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const handler = HANDLERS[req.params.type];
    if (!handler) throw Errors.notFound('Unknown report type.');
    const today = todayLocal();
    const from = req.query.from || addDays(today, -30);
    const to = req.query.to || today;
    // A sub-admin's reports are always locked to their own home — this overrides anything the
    // client sends, the same way every other scoped list in the app does.
    const homeId = req.scopeHomeId || req.query.homeId;
    res.json(await handler({ from, to, homeId }));
  } catch (err) { next(err); }
});

module.exports = router;
