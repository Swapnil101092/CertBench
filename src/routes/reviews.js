const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('../auth');
const reviews = require('../reviews');

const router = express.Router();

// Public: the top approved reviews for the home page. No login needed.
router.get('/top', async (req, res) => {
  res.json(await reviews.topPublic());
});

// Signed-in users: read / write / remove their own review.
router.get('/mine', requireAuth, async (req, res) => {
  res.json({ review: await reviews.mine(req.userId), canReview: await reviews.hasCompletedExam(req.userId) });
});

const writeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });

router.put('/mine', writeLimiter, requireAuth, async (req, res) => {
  if(!(await reviews.hasCompletedExam(req.userId))) return res.status(403).json({ error: 'Finish a practice set first, then you can rate CertBench.' });
  const { errors, value } = reviews.validate(req.body);
  if(Object.keys(errors).length) return res.status(400).json({ error: 'Please fix the highlighted fields.', fields: errors });
  res.json({ review: await reviews.saveMine(req.userId, value) });
});

router.delete('/mine', writeLimiter, requireAuth, async (req, res) => {
  res.json({ deleted: await reviews.deleteMine(req.userId) });
});

module.exports = router;
