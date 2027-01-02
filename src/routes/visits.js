const express = require('express');
const rateLimit = require('express-rate-limit');
const visits = require('../visits');
const { requireAdmin } = require('../auth');

const router = express.Router();

// Stops one machine from inflating the numbers by sending many made-up IDs.
const recordLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });

// Public: the visitor numbers shown on the home page.
router.get('/', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await visits.counts());
});

// Public: count this browser's visit for today, then return the numbers.
router.post('/', recordLimiter, async (req, res) => {
  const id = (req.body || {}).id;
  if(!visits.validId(id)) return res.status(400).json({ error: 'Invalid visitor id.' });
  await visits.record(id);
  res.set('Cache-Control', 'no-store');
  res.json(await visits.counts());
});

// Admin only: the real numbers and whether the card is shown (for Admin panel > Site settings).
router.get('/admin', requireAdmin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await visits.adminCounts());
});

module.exports = router;
