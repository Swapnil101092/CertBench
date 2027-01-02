// Turning a confirmed payment into access. Three kinds of Razorpay order exist:
//   payments     a pass (quarterly / half-yearly / yearly)
//   cart_orders  one or more certificates bought through the cart
//   enrollments  one certificate bought on its own (older /enroll flow)
// Both the browser (after Checkout, with the signature) and Razorpay's webhook call fulfilOrder.
// Whichever comes first does the work; the other finds the order already paid and changes nothing.
// Each order row is locked (FOR UPDATE) for the whole step, so the two can never both grant access.
const db = require('./db');
const Plans = require('./plans');

// expires_at for a certificate bought now: the per-test plan's length, or never if that plan is off.
async function enrollmentDays(){
  const single = await Plans.single();
  return single ? single.days : null;
}
const EXPIRES_SQL = "CASE WHEN ?::int IS NULL THEN NULL ELSE now() + make_interval(days => ?::int) END";

// Grants the pass for a paid `payments` row (already locked). A pass bought while another one is
// still running starts when that one ends, so nobody loses days by renewing early.
async function grantPass(payment, gatewayPaymentId, method){
  const plan = await Plans.get(payment.plan_code);
  const last = await db.prepare("SELECT MAX(expires_at) AS until FROM passes WHERE user_id = ? AND status = 'active' AND expires_at > now()").get(payment.user_id);
  const runningUntil = last && last.until ? db.parseTime(last.until) : 0;
  const from = new Date(Math.max(runningUntil, Date.now()));
  const to = new Date(from.getTime() + plan.days * 86400000);
  await db.prepare("UPDATE payments SET status = 'paid', gateway_payment_id = COALESCE(?, gateway_payment_id), method = COALESCE(?, method), paid_at = now() WHERE id = ?")
    .run(gatewayPaymentId || null, method || null, payment.id);
  const info = await db.prepare('INSERT INTO passes (user_id, plan_code, payment_id, starts_at, expires_at) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .run(payment.user_id, payment.plan_code, payment.id, from.toISOString(), to.toISOString());
  return { passId: info.lastInsertRowid, startsAt: db.formatTime(from), expiresAt: db.formatTime(to) };
}

// Marks a cart order paid and enrolls the buyer in every certificate it covered that they don't
// already have open. Returns the slugs covered.
async function payCart(order, gatewayPaymentId){
  const days = await enrollmentDays();
  await db.prepare("UPDATE cart_orders SET status = 'paid', gateway_payment_id = COALESCE(?, gateway_payment_id), paid_at = now() WHERE id = ?")
    .run(gatewayPaymentId || null, order.id);
  const items = await db.prepare('SELECT i.exam_id, i.price_paise, e.slug FROM cart_order_items i JOIN exams e ON e.id = i.exam_id WHERE i.cart_order_id = ?').all(order.id);
  const owned = db.prepare("SELECT 1 FROM enrollments WHERE user_id = ? AND exam_id = ? AND status = 'paid' AND (expires_at IS NULL OR expires_at > now())");
  const enroll = db.prepare(`INSERT INTO enrollments (user_id, exam_id, amount_paise, gateway_order_id, gateway_payment_id, status, dev_mode, paid_at, expires_at)
    VALUES (?, ?, ?, ?, ?, 'paid', ?, now(), ${EXPIRES_SQL})`);
  for(const it of items){
    if(await owned.get(order.user_id, it.exam_id)) continue;
    await enroll.run(order.user_id, it.exam_id, it.price_paise, `${order.gateway_order_id}#${it.exam_id}`, gatewayPaymentId || null, order.dev_mode, days, days);
  }
  return items.map(it => it.slug);
}

async function payEnrollment(row, gatewayPaymentId){
  const days = await enrollmentDays();
  await db.prepare(`UPDATE enrollments SET status = 'paid', gateway_payment_id = COALESCE(?, gateway_payment_id), paid_at = now(), expires_at = ${EXPIRES_SQL} WHERE id = ?`)
    .run(gatewayPaymentId || null, days, days, row.id);
}

// Finds the order by its Razorpay id and grants what it paid for, once.
//   userId      only match this user's orders (browser verify); null = any (webhook)
//   amountPaise what Razorpay says was paid (webhook); must equal the order's amount, or nothing is granted
// Returns { found:false } | { kind, alreadyPaid, amountMismatch?, userId, ...details }.
async function fulfilOrder(orderId, { paymentId = null, userId = null, amountPaise = null, method = null } = {}){
  if(typeof orderId !== 'string' || !orderId || orderId.length > 100) return { found: false };
  return db.transaction(async () => {
    const mine = userId ? ' AND user_id = ?' : '';
    const args = userId ? [orderId, userId] : [orderId];
    const checks = (row, amount) => {
      if(row.status === 'paid') return { alreadyPaid: true };
      if(amountPaise !== null && amountPaise !== amount) return { amountMismatch: true };
      return null;
    };

    const pay = await db.prepare(`SELECT * FROM payments WHERE gateway_order_id = ?${mine} FOR UPDATE`).get(...args);
    if(pay){
      const stop = checks(pay, pay.amount_paise);
      if(stop) return { found: true, kind: 'pass', userId: pay.user_id, plan: pay.plan_code, ...stop };
      return { found: true, kind: 'pass', userId: pay.user_id, plan: pay.plan_code, ...(await grantPass(pay, paymentId, method)) };
    }
    const cart = await db.prepare(`SELECT * FROM cart_orders WHERE gateway_order_id = ?${mine} FOR UPDATE`).get(...args);
    if(cart){
      const stop = checks(cart, cart.amount_paise);
      if(stop) return { found: true, kind: 'cart', userId: cart.user_id, enrolled: [], ...stop };
      return { found: true, kind: 'cart', userId: cart.user_id, enrolled: await payCart(cart, paymentId) };
    }
    const en = await db.prepare(`SELECT * FROM enrollments WHERE gateway_order_id = ?${mine} FOR UPDATE`).get(...args);
    if(en){
      const stop = checks(en, en.amount_paise);
      if(stop) return { found: true, kind: 'exam', userId: en.user_id, ...stop };
      await payEnrollment(en, paymentId);
      return { found: true, kind: 'exam', userId: en.user_id };
    }
    return { found: false };
  })();
}

// A payment that did not go through: an order still waiting is marked failed (a later successful
// payment on the same order still counts, since fulfilOrder accepts failed orders).
async function markFailed(orderId, userId = null){
  const mine = userId ? ' AND user_id = ?' : '';
  const args = userId ? [orderId, userId] : [orderId];
  for(const t of ['payments', 'cart_orders', 'enrollments']){
    await db.prepare(`UPDATE ${t} SET status = 'failed' WHERE gateway_order_id = ?${mine} AND status = 'created'`).run(...args);
  }
}

module.exports = { fulfilOrder, markFailed, enrollmentDays, EXPIRES_SQL };
