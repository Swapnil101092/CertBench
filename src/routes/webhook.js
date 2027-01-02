// POST /api/payments/webhook — Razorpay tells the server about payments directly, so access is
// granted even when the student closes the tab before the browser reports back.
//
// Set up in the Razorpay Dashboard → Accounts & Settings → Webhooks:
//   URL      https://<site>/api/payments/webhook
//   Secret   any long random string; put the same value in RAZORPAY_WEBHOOK_SECRET
//   Events   payment.captured, order.paid, payment.failed
//
// Every delivery is checked against X-Razorpay-Signature (HMAC-SHA256 of the raw body with the
// secret) and stored once in payment_events by its X-Razorpay-Event-Id, so a repeat delivery does
// nothing. Access is only granted when the amount paid equals the order's amount.
// Replies: 200 handled (or nothing to do), 400 bad signature or body, 503 no secret set, 500 our error
// (Razorpay then retries later).
const crypto = require('crypto');
const db = require('../db');
const Fulfil = require('../fulfil');

function signatureOk(raw, signature){
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if(!secret || typeof signature !== 'string') return false;
  const expected = Buffer.from(crypto.createHmac('sha256', secret).update(raw).digest('hex'));
  const got = Buffer.from(signature);
  return expected.length === got.length && crypto.timingSafeEqual(expected, got);
}

async function handle(event){
  const payment = event.payload && event.payload.payment && event.payload.payment.entity;
  const order = event.payload && event.payload.order && event.payload.order.entity;
  const orderId = (payment && payment.order_id) || (order && order.id) || null;
  if(!orderId) return { orderId, result: 'ignored: no order id' };

  if(event.event === 'payment.captured' || event.event === 'order.paid'){
    if(!payment || payment.status !== 'captured') return { orderId, result: 'ignored: payment not captured' };
    const done = await Fulfil.fulfilOrder(orderId, { paymentId: payment.id, amountPaise: Number(payment.amount), method: payment.method || null });
    if(!done.found) return { orderId, result: 'ignored: not our order' };
    if(done.amountMismatch){
      console.error(`[PAYMENTS] Webhook amount ${payment.amount} does not match order ${orderId}; nothing granted.`);
      return { orderId, result: 'refused: amount does not match the order' };
    }
    if(done.alreadyPaid) return { orderId, result: `already paid (${done.kind})` };
    console.log(`[PAYMENTS] Webhook granted ${done.kind}${done.plan ? ' ' + done.plan : ''} for user ${done.userId} (order ${orderId}).`);
    return { orderId, result: `granted ${done.kind}` };
  }
  if(event.event === 'payment.failed'){
    await Fulfil.markFailed(orderId);
    return { orderId, result: 'marked failed' };
  }
  return { orderId, result: 'ignored: event ' + event.event };
}

async function webhook(req, res){
  if(!process.env.RAZORPAY_WEBHOOK_SECRET) return res.status(503).json({ error: 'Webhook secret is not set.' });
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if(!signatureOk(raw, req.get('x-razorpay-signature'))){
    console.warn('[PAYMENTS] Webhook with a bad signature refused.');
    return res.status(400).json({ error: 'Bad signature.' });
  }
  let event;
  try{ event = JSON.parse(raw.toString('utf8')); }catch{ return res.status(400).json({ error: 'Body is not JSON.' }); }
  if(!event || typeof event.event !== 'string') return res.status(400).json({ error: 'Not a Razorpay event.' });

  // Razorpay sends the same id on every retry of one event.
  const eventId = String(req.get('x-razorpay-event-id') || crypto.createHash('sha256').update(raw).digest('hex')).slice(0, 100);
  const stored = await db.prepare(`INSERT INTO payment_events (event_id, type, payload) VALUES (?, ?, ?::jsonb)
    ON CONFLICT (event_id) DO NOTHING RETURNING event_id`).run(eventId, event.event.slice(0, 60), raw.toString('utf8'));
  if(!stored.changes){
    const prev = await db.prepare('SELECT processed_at FROM payment_events WHERE event_id = ?').get(eventId);
    if(prev && prev.processed_at) return res.json({ ok: true, duplicate: true });
    // Stored by an earlier delivery that failed part-way: handle it again (fulfilOrder grants once).
  }
  try{
    const out = await handle(event);
    await db.prepare('UPDATE payment_events SET processed_at = now(), order_id = ?, result = ? WHERE event_id = ?').run(out.orderId, out.result, eventId);
    res.json({ ok: true, result: out.result });
  }catch(err){
    console.error('[PAYMENTS] Webhook handling failed:', err.message);
    await db.prepare('UPDATE payment_events SET result = ? WHERE event_id = ?').run('error: ' + String(err.message).slice(0, 300), eventId).catch(() => {});
    res.status(500).json({ error: 'Could not handle the event.' });
  }
}

module.exports = { webhook, signatureOk };
