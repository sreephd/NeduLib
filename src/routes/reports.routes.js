'use strict';
const router = require('express').Router();
const reports = require('../services/reportsService');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { Errors } = require('../lib/errors');
const { todayLocal, addDays } = require('../lib/time');

const HANDLERS = {
  issues: (q) => reports.issuesReport(q),
  returns: (q) => reports.returnsReport(q),
  fine_defaulters: (q) => reports.fineDefaultersReport(q),
  home_inventory: () => reports.homeInventoryReport(),
  home_circulation: (q) => reports.homeCirculationReport(q),
  inventory: () => reports.inventoryReport(),
};

router.get('/:type', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const handler = HANDLERS[req.params.type];
    if (!handler) throw Errors.notFound('Unknown report type.');
    const today = todayLocal();
    const from = req.query.from || addDays(today, -30);
    const to = req.query.to || today;
    res.json(await handler({ from, to, homeId: req.query.homeId }));
  } catch (err) { next(err); }
});

module.exports = router;
