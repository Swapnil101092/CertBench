const express = require('express');
const db = require('../db');
const { requireAuth } = require('../auth');
const { createOrder, verifySignature, isConfigured } = require('../payments');
const cart = require('../cart');
const Audience = require('../audience');
const Settings = require('../settings');

const router = express.Router();

// ---- GET /api/payments/config  (public: does the frontend need to load Checkout.js?) ----
router.get('/config', async (req, res) => {
  res.json({ liveGateway: isConfigured() });
});

// ---- POST /api/payments/enroll  (auth) — start enrollment for an exam ----
router.post('/enroll', requireAuth, async (req, res) => {
  const { examSlug } = req.body || {};
  const exam = (await db.prepare('SELECT * FROM exams WHERE slug = ? AND active = 1').get(examSlug));
  if(!exam) return res.status(404).json({ error: 'Exam not found.' });
  if(!(await Audience.allowed(exam, req.userId))) return res.status(403).json({ error: Audience.deniedMessage(exam), audience: exam.audience });

  // Already enrolled (paid)? Don't charge twice.
  const existing = (await db.prepare(`
    SELECT * FROM enrollments WHERE user_id = ? AND exam_id = ? AND status = 'paid'
  `).get(req.userId, exam.id));
  if(existing){
    return res.json({ alreadyEnrolled: true });
  }

  if((await Settings.pricePaise(exam)) <= 0){
    // Free only because "Make all certificates free" is on: open it without a lasting enrollment,
    // so the exam goes back to being paid when the switch is turned off.
    if(exam.price_inr_paise > 0) return res.json({ free: true });
    // Free exam — enroll instantly, no gateway involved.
    const info = (await db.prepare(`
      INSERT INTO enrollments (user_id, exam_id, amount_paise, gateway_order_id, status, dev_mode, paid_at)
      VALUES (?, ?, 0, ?, 'paid', 1, now()) RETURNING id
    `).run(req.userId, exam.id, 'free_' + Date.now() + '_' + req.userId));
    return res.json({ free: true, enrollmentId: info.lastInsertRowid });
  }

  try{
    const receipt = `u${req.userId}_e${exam.id}_${Date.now()}`;
    const order = await createOrder(exam.price_inr_paise, receipt);

    const info = (await db.prepare(`
      INSERT INTO enrollments (user_id, exam_id, amount_paise, gateway_order_id, status, dev_mode)
      VALUES (?, ?, ?, ?, 'created', ?) RETURNING id
    `).run(req.userId, exam.id, exam.price_inr_paise, order.orderId, order.devMode ? 1 : 0));

    if(order.devMode){
      // No real gateway configured — mark paid immediately so the flow is
      // fully testable without a Razorpay account.
      (await db.prepare(`UPDATE enrollments SET status = 'paid', paid_at = now() WHERE id = ?`)
        .run(info.lastInsertRowid));
      return res.json({
        devMode: true,
        enrollmentId: info.lastInsertRowid,
        orderId: order.orderId,
        amountPaise: exam.price_inr_paise
      });
    }

    res.json({
      devMode: false,
      enrollmentId: info.lastInsertRowid,
      orderId: order.orderId,
      amountPaise: exam.price_inr_paise,
      currency: 'INR',
      keyId: order.keyId,
      examName: exam.name
    });
  }catch(err){
    console.error('Order creation failed:', err.message);
    res.status(502).json({ error: 'Could not start payment. Please try again shortly.' });
  }
});

// ---- POST /api/payments/verify  (auth) — confirm a real Razorpay Checkout payment ----
router.post('/verify', requireAuth, async (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  if(!razorpay_order_id || !razorpay_payment_id || !razorpay_signature){
    return res.status(400).json({ error: 'Missing payment details.' });
  }

  const enrollment = (await db.prepare(`
    SELECT * FROM enrollments WHERE gateway_order_id = ? AND user_id = ?
  `).get(razorpay_order_id, req.userId));
  if(!enrollment) return res.status(404).json({ error: 'Enrollment not found.' });
  if(enrollment.status === 'paid') return res.json({ enrolled: true });

  const valid = verifySignature(razorpay_order_id, razorpay_payment_id, razorpay_signature);
  if(!valid){
    (await db.prepare(`UPDATE enrollments SET status = 'failed' WHERE id = ?`).run(enrollment.id));
    return res.status(400).json({ error: 'Payment verification failed.' });
  }

  (await db.prepare(`
    UPDATE enrollments SET status = 'paid', gateway_payment_id = ?, paid_at = now() WHERE id = ?
  `).run(razorpay_payment_id, enrollment.id));

  res.json({ enrolled: true });
});

// ---- POST /api/payments/cart/checkout  (auth) — pay for several certificates in one payment ----
// Body: { examSlugs: [...] }. Free exams in the cart are enrolled straight away; ones already owned
// or no longer available are skipped and reported back, so the cart can be tidied up.
router.post('/cart/checkout', requireAuth, async (req, res) => {
  const p = await cart.plan(req.userId, (req.body || {}).examSlugs);
  if(p.error) return res.status(400).json({ error: p.error });

  // Free exams: enroll now, no payment.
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
    items: p.toBuy.map(e => ({ slug: e.slug, name: e.name, pricePaise: e.price_inr_paise })),
    amountPaise: p.totalPaise
  };
  if(!p.toBuy.length) return res.json({ ...summary, nothingToPay: true });

  try{
    const receipt = `u${req.userId}_cart_${Date.now()}`;
    const order = await createOrder(p.totalPaise, receipt);
    const id = await cart.createOrder(req.userId, order.orderId, p.toBuy, p.totalPaise, order.devMode);
    if(order.devMode){
      // No real gateway configured: complete straight away so the flow can be tested.
      const enrolled = await cart.markPaid(await cart.findOrder(req.userId, order.orderId), null);
      return res.json({ ...summary, devMode: true, cartOrderId: id, orderId: order.orderId, enrolled });
    }
    res.json({ ...summary, devMode: false, cartOrderId: id, orderId: order.orderId, currency: 'INR', keyId: order.keyId });
  }catch(err){
    console.error('Cart order creation failed:', err.message);
    res.status(502).json({ error: 'Could not start payment. Please try again shortly.' });
  }
});

// ---- POST /api/payments/cart/verify  (auth) — confirm the Razorpay payment for a cart ----
router.post('/cart/verify', requireAuth, async (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  if(!razorpay_order_id || !razorpay_payment_id || !razorpay_signature){
    return res.status(400).json({ error: 'Missing payment details.' });
  }
  const order = await cart.findOrder(req.userId, razorpay_order_id);
  if(!order) return res.status(404).json({ error: 'Order not found.' });
  if(order.status === 'paid') return res.json({ enrolled: [], alreadyPaid: true });

  if(!verifySignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)){
    await cart.markFailed(order);
    return res.status(400).json({ error: 'Payment verification failed.' });
  }
  res.json({ enrolled: await cart.markPaid(order, razorpay_payment_id) });
});

// ---- GET /api/payments/my-enrollments  (auth) ----
router.get('/my-enrollments', requireAuth, async (req, res) => {
  const rows = (await db.prepare(`
    SELECT e.slug FROM enrollments en JOIN exams e ON e.id = en.exam_id
    WHERE en.user_id = ? AND en.status = 'paid'
  `).all(req.userId));
  res.json({ enrolledSlugs: rows.map(r => r.slug) });
});

module.exports = router;
