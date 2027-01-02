const express = require('express');
const db = require('../db');
const { requireAuth, optionalAuth } = require('../auth');
const { createOrder, verifySignature, isConfigured } = require('../payments');
const cart = require('../cart');
const Audience = require('../audience');
const Settings = require('../settings');
const Access = require('../access');
const Plans = require('../plans');
const Fulfil = require('../fulfil');

const router = express.Router();

// Razorpay Checkout's reply: the three fields every verify endpoint needs.
function checkoutReply(body){
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = body || {};
  if(![orderId, paymentId, signature].every(v => typeof v === 'string' && v.length > 0 && v.length <= 200)) return null;
  return { orderId, paymentId, signature };
}

// ---- GET /api/payments/config  (public: does the frontend need to load Checkout.js?) ----
router.get('/config', async (req, res) => {
  res.json({ liveGateway: isConfigured() });
});

// ---- GET /api/payments/plans  (public; with a login, also the pass running now) ----
router.get('/plans', optionalAuth, async (req, res) => {
  const plans = (await Plans.all()).filter(p => p.active);
  const pass = await Access.activePass(req.userId);
  res.json({
    allFree: await Settings.allFree(),
    plans,
    pass: pass ? { plan: pass.plan_code, name: pass.name, until: pass.until } : null
  });
});

// ---- POST /api/payments/pass/checkout  (auth) — start buying a pass. Body: { plan } ----
router.post('/pass/checkout', requireAuth, async (req, res) => {
  const plan = await Plans.get((req.body || {}).plan);
  if(!plan || !plan.active || plan.kind !== 'pass') return res.status(404).json({ error: 'That plan is not on sale.' });
  if(await Settings.allFree()) return res.status(409).json({ error: 'Every certificate is free right now, so there is nothing to buy.' });

  try{
    const order = await createOrder(plan.pricePaise, `u${req.userId}_${plan.code}_${Date.now()}`);
    const info = await db.prepare(`INSERT INTO payments (user_id, plan_code, amount_paise, gateway_order_id, dev_mode)
      VALUES (?, ?, ?, ?, ?) RETURNING id`).run(req.userId, plan.code, plan.pricePaise, order.orderId, order.devMode ? 1 : 0);
    const out = { plan: plan.code, planName: plan.name, days: plan.days, amountPaise: plan.pricePaise, currency: 'INR', orderId: order.orderId, paymentId: info.lastInsertRowid };
    if(order.devMode){
      // No real gateway configured: complete straight away so the flow can be tested.
      const done = await Fulfil.fulfilOrder(order.orderId, { userId: req.userId });
      return res.json({ ...out, devMode: true, pass: { startsAt: done.startsAt, until: done.expiresAt } });
    }
    res.json({ ...out, devMode: false, keyId: order.keyId });
  }catch(err){
    console.error('[PAYMENTS] Pass order creation failed:', err.message);
    res.status(502).json({ error: 'Could not start payment. Please try again shortly.' });
  }
});

// ---- POST /api/payments/pass/verify  (auth) — confirm the Razorpay payment for a pass ----
router.post('/pass/verify', requireAuth, async (req, res) => {
  const r = checkoutReply(req.body);
  if(!r) return res.status(400).json({ error: 'Missing payment details.' });
  const row = await db.prepare('SELECT id, status FROM payments WHERE gateway_order_id = ? AND user_id = ?').get(r.orderId, req.userId);
  if(!row) return res.status(404).json({ error: 'Order not found.' });
  if(row.status !== 'paid' && !verifySignature(r.orderId, r.paymentId, r.signature)){
    await Fulfil.markFailed(r.orderId, req.userId);
    return res.status(400).json({ error: 'Payment verification failed.' });
  }
  await Fulfil.fulfilOrder(r.orderId, { userId: req.userId, paymentId: r.paymentId });
  const pass = await Access.activePass(req.userId);
  res.json({ ok: true, pass: pass ? { plan: pass.plan_code, name: pass.name, until: pass.until } : null });
});

// ---- POST /api/payments/enroll  (auth) — buy one exam on its own ----
router.post('/enroll', requireAuth, async (req, res) => {
  const { examSlug } = req.body || {};
  const exam = (await db.prepare('SELECT * FROM exams WHERE slug = ? AND active = 1').get(examSlug));
  if(!exam) return res.status(404).json({ error: 'Exam not found.' });
  if(!(await Audience.allowed(exam, req.userId))) return res.status(403).json({ error: Audience.deniedMessage(exam), audience: exam.audience });

  // Already open (bought and not run out, or covered by a pass)? Don't charge twice.
  if(await Access.activeEnrollment(req.userId, exam.id)) return res.json({ alreadyEnrolled: true });

  const price = await Settings.pricePaise(exam);
  if(price <= 0){
    // Free only because "Make all certificates free" is on: open it without a lasting enrollment,
    // so the exam goes back to being paid when the switch is turned off.
    if(exam.price_inr_paise > 0) return res.json({ free: true });
    const info = (await db.prepare(`
      INSERT INTO enrollments (user_id, exam_id, amount_paise, gateway_order_id, status, dev_mode, paid_at)
      VALUES (?, ?, 0, ?, 'paid', 1, now()) RETURNING id
    `).run(req.userId, exam.id, 'free_' + Date.now() + '_' + req.userId));
    return res.json({ free: true, enrollmentId: info.lastInsertRowid });
  }
  if(await Access.canOpen(exam, req.userId)) return res.json({ alreadyEnrolled: true, viaPass: true });

  try{
    const receipt = `u${req.userId}_e${exam.id}_${Date.now()}`;
    const order = await createOrder(price, receipt);
    const info = (await db.prepare(`
      INSERT INTO enrollments (user_id, exam_id, amount_paise, gateway_order_id, status, dev_mode)
      VALUES (?, ?, ?, ?, 'created', ?) RETURNING id
    `).run(req.userId, exam.id, price, order.orderId, order.devMode ? 1 : 0));

    if(order.devMode){
      // No real gateway configured: mark paid immediately so the flow is testable without Razorpay.
      await Fulfil.fulfilOrder(order.orderId, { userId: req.userId });
      return res.json({ devMode: true, enrollmentId: info.lastInsertRowid, orderId: order.orderId, amountPaise: price });
    }
    res.json({ devMode: false, enrollmentId: info.lastInsertRowid, orderId: order.orderId, amountPaise: price, currency: 'INR', keyId: order.keyId, examName: exam.name });
  }catch(err){
    console.error('[PAYMENTS] Order creation failed:', err.message);
    res.status(502).json({ error: 'Could not start payment. Please try again shortly.' });
  }
});

// ---- POST /api/payments/verify  (auth) — confirm a Razorpay payment for one exam ----
router.post('/verify', requireAuth, async (req, res) => {
  const r = checkoutReply(req.body);
  if(!r) return res.status(400).json({ error: 'Missing payment details.' });
  const enrollment = await db.prepare('SELECT id, status FROM enrollments WHERE gateway_order_id = ? AND user_id = ?').get(r.orderId, req.userId);
  if(!enrollment) return res.status(404).json({ error: 'Enrollment not found.' });
  if(enrollment.status === 'paid') return res.json({ enrolled: true });
  if(!verifySignature(r.orderId, r.paymentId, r.signature)){
    await Fulfil.markFailed(r.orderId, req.userId);
    return res.status(400).json({ error: 'Payment verification failed.' });
  }
  await Fulfil.fulfilOrder(r.orderId, { userId: req.userId, paymentId: r.paymentId });
  res.json({ enrolled: true });
});

// ---- POST /api/payments/cart/checkout  (auth) — pay for several certificates in one payment ----
// Body: { examSlugs: [...] }. Free exams in the cart are enrolled straight away; ones already open
// (bought, or covered by a pass) or no longer available are skipped and reported back.
router.post('/cart/checkout', requireAuth, async (req, res) => {
  const p = await cart.plan(req.userId, (req.body || {}).examSlugs);
  if(p.error) return res.status(400).json({ error: p.error });

  const freeSlugs = [];
  for(const exam of p.free){
    freeSlugs.push(exam.slug);
    if(exam.price_inr_paise > 0) continue;   // free only while "all certificates free" is on: no lasting enrollment
    (await db.prepare(`
      INSERT INTO enrollments (user_id, exam_id, amount_paise, gateway_order_id, status, dev_mode, paid_at)
      VALUES (?, ?, 0, ?, 'paid', 1, now())
    `).run(req.userId, exam.id, 'free_' + Date.now() + '_' + req.userId + '_' + exam.id));
  }
  const summary = {
    enrolledFree: freeSlugs,
    alreadyOwned: p.owned.map(e => e.slug),
    unavailable: p.unknown,
    items: p.toBuy.map(e => ({ slug: e.slug, name: e.name, pricePaise: e.price_paise })),
    amountPaise: p.totalPaise
  };
  if(!p.toBuy.length) return res.json({ ...summary, nothingToPay: true });

  try{
    const receipt = `u${req.userId}_cart_${Date.now()}`;
    const order = await createOrder(p.totalPaise, receipt);
    const id = await cart.createOrder(req.userId, order.orderId, p.toBuy, p.totalPaise, order.devMode);
    if(order.devMode){
      const done = await Fulfil.fulfilOrder(order.orderId, { userId: req.userId });
      return res.json({ ...summary, devMode: true, cartOrderId: id, orderId: order.orderId, enrolled: done.enrolled });
    }
    res.json({ ...summary, devMode: false, cartOrderId: id, orderId: order.orderId, currency: 'INR', keyId: order.keyId });
  }catch(err){
    console.error('[PAYMENTS] Cart order creation failed:', err.message);
    res.status(502).json({ error: 'Could not start payment. Please try again shortly.' });
  }
});

// ---- POST /api/payments/cart/verify  (auth) — confirm the Razorpay payment for a cart ----
router.post('/cart/verify', requireAuth, async (req, res) => {
  const r = checkoutReply(req.body);
  if(!r) return res.status(400).json({ error: 'Missing payment details.' });
  const order = await cart.findOrder(req.userId, r.orderId);
  if(!order) return res.status(404).json({ error: 'Order not found.' });
  if(order.status === 'paid') return res.json({ enrolled: [], alreadyPaid: true });
  if(!verifySignature(r.orderId, r.paymentId, r.signature)){
    await Fulfil.markFailed(r.orderId, req.userId);
    return res.status(400).json({ error: 'Payment verification failed.' });
  }
  const done = await Fulfil.fulfilOrder(r.orderId, { userId: req.userId, paymentId: r.paymentId });
  res.json({ enrolled: done.enrolled || [], alreadyPaid: !!done.alreadyPaid });
});

// ---- GET /api/payments/my-enrollments  (auth) ----
router.get('/my-enrollments', requireAuth, async (req, res) => {
  const bought = await Access.boughtExams(req.userId);
  res.json({ enrolledSlugs: Array.from(bought.keys()) });
});

module.exports = router;
