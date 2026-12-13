'use strict';
const router = require('express').Router();
const { getRecommendationsForUser } = require('../services/recommendationsService');
const { requireAuth } = require('../middleware/auth');

/** "Recommended for you" — see src/services/recommendationsService.js for the full algorithm
 *  (content-based on author/category overlap with the member's own past loans, falling back to
 *  library-wide popularity and then newest-added for a member with little or no history yet). */
router.get('/mine', requireAuth, async (req, res, next) => {
  try { res.json({ recommendations: await getRecommendationsForUser(req.user._id) }); } catch (err) { next(err); }
});

module.exports = router;
