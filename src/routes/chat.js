const express = require('express');
const rateLimit = require('express-rate-limit');
const chat = require('../chat');
const settings = require('../settings');

const router = express.Router();

// A burst limit on top of the daily AI allowance in src/chat.js (which only counts AI answers).
const burstLimiter = rateLimit({ windowMs: 60 * 1000, limit: 12, standardHeaders: true, legacyHeaders: false,
  message: { error: 'You are sending messages very fast. Please wait a minute and try again.' } });

// Public: one chat message in, one answer out. No login needed.
router.post('/', burstLimiter, async (req, res, next) => {
  try{
    res.set('Cache-Control', 'no-store');
    if(!(await settings.chatEnabled())) return res.status(403).json({ error: 'The chat helper is switched off.' });
    const out = await chat.answer(req.body || {}, { ip: req.ip });
    if(out.error) return res.status(400).json({ error: out.error });
    res.json(out);
  }catch(err){ next(err); }
});

module.exports = router;
