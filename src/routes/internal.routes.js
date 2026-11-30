'use strict';
const router = require('express').Router();
const Loan = require('../models/Loan');
const Item = require('../models/Item');
const User = require('../models/User');
const { getPolicy } = require('../models/Policy');
const { todayLocal, addDays } = require('../lib/time');
const { Notify } = require('../lib/mailer');
const { logAudit } = require('../lib/audit');
const config = require('../config');

/** Guards the one internal, non-user-facing route in the app: there's no session/cookie to check
 *  here (it's meant to be hit by a scheduler, e.g. a Render Cron Job, not a browser), so a shared
 *  secret header stands in for auth instead. Disabled entirely unless INTERNAL_CRON_SECRET is set. */
function requireInternalSecret(req, res, next) {
  if (!config.internalCronSecret) return res.status(503).json({ error: { code: 'DISABLED', message: 'Set INTERNAL_CRON_SECRET to enable this route. See SETUP.md.' } });
  const got = req.get('x-internal-secret') || '';
  if (got !== config.internalCronSecret) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Invalid or missing x-internal-secret header.' } });
  next();
}

/** Due-soon + overdue reminder sweep. Meant to be called once a day by an external scheduler
 *  (Render Cron Job hitting this route with the shared secret header — see SETUP.md §6). Each loan
 *  is only ever sent one "due soon" email (dueSoonNotified flag), and at most one "overdue" email
 *  per calendar day (lastOverdueNotifiedDate), so re-running this more than once a day is harmless. */
router.post('/internal/run-reminders', requireInternalSecret, async (req, res, next) => {
  try {
    const pol = await getPolicy();
    const today = todayLocal();
    const dueSoonCutoff = addDays(today, pol.reminderDaysBefore);

    const dueSoonLoans = await Loan.find({ status: 'active', dueSoonNotified: false, dueDate: { $gte: today, $lte: dueSoonCutoff } });
    let dueSoonSent = 0;
    for (const loan of dueSoonLoans) {
      const [item, user] = await Promise.all([Item.findById(loan.itemId).lean(), User.findById(loan.userId).lean()]);
      if (item && user) { await Notify.dueSoonReminder(user, { title: item.title, code: loan.copyId, dueDate: loan.dueDate }); dueSoonSent++; }
      loan.dueSoonNotified = true;
      await loan.save();
    }

    const overdueLoans = await Loan.find({ status: 'active', dueDate: { $lt: today }, lastOverdueNotifiedDate: { $ne: today } });
    let overdueSent = 0;
    for (const loan of overdueLoans) {
      const [item, user] = await Promise.all([Item.findById(loan.itemId).lean(), User.findById(loan.userId).lean()]);
      if (item && user) { await Notify.overdueNotice(user, { title: item.title, code: loan.copyId, dueDate: loan.dueDate }); overdueSent++; }
      loan.lastOverdueNotifiedDate = today;
      await loan.save();
    }

    await logAudit({ actor: null, action: 'reminders.run', entityType: 'system', entityId: null, newValue: { dueSoonSent, overdueSent, today } });
    res.json({ ok: true, today, dueSoonChecked: dueSoonLoans.length, dueSoonSent, overdueChecked: overdueLoans.length, overdueSent });
  } catch (err) { next(err); }
});

module.exports = router;
