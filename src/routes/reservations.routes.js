'use strict';
const router = require('express').Router();
const reservationsService = require('../services/reservationsService');
const { requireAuth, requireStaff } = require('../middleware/auth');
const { Errors } = require('../lib/errors');

/** Reserve a title that currently has zero available copies (see reservationsService.reserve — it
 *  refuses the request if a copy is actually available right now, since the member should just borrow
 *  it directly instead). */
router.post('/', requireAuth, async (req, res, next) => {
  try {
    const itemId = req.body?.itemId;
    if (!itemId) throw Errors.badRequest('Please choose a title to reserve.');
    const { reservation, position } = await reservationsService.reserve(req.user, itemId);
    res.status(201).json({ reservation, position });
  } catch (err) { next(err); }
});

router.get('/mine', requireAuth, async (req, res, next) => {
  try { res.json({ reservations: await reservationsService.listMine(req.user._id) }); } catch (err) { next(err); }
});

/** Cancel one reservation. A plain member may only cancel their own (enforced in the service layer);
 *  an admin/sub-admin reaching this same route from the admin Reservations screen may cancel anyone's. */
router.delete('/:id', requireAuth, async (req, res, next) => {
  try {
    const isAdmin = req.user.role === 'admin' || req.user.role === 'subadmin';
    res.json(await reservationsService.cancelReservation(req.user, req.params.id, { isAdmin }));
  } catch (err) { next(err); }
});

/** Admin/sub-admin queue view — see reservationsService.listAll for why this is intentionally not
 *  home-scoped (a title isn't tied to a single home the way a copy or loan is). */
router.get('/', requireAuth, requireStaff, async (req, res, next) => {
  try { res.json({ reservations: await reservationsService.listAll({ status: req.query.status }) }); } catch (err) { next(err); }
});

module.exports = router;
