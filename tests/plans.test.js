// Plans: per-test purchases that run out, passes (quarterly / half-yearly / yearly), the Razorpay
// webhook, and the admin plan editor. Checkout runs in dev mode (no key id), but the key secret and
// webhook secret are set so signatures can be checked.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, validUser } = require('./helpers');

const KEY_SECRET = 'test-razorpay-secret';
const HOOK_SECRET = 'test-webhook-secret';
process.env.RAZORPAY_KEY_SECRET = KEY_SECRET;
process.env.RAZORPAY_WEBHOOK_SECRET = HOOK_SECRET;
const sign = (orderId, paymentId) => crypto.createHmac('sha256', KEY_SECRET).update(orderId + '|' + paymentId).digest('hex');
const DAY = 86400000;

let srv, admin, slugs;
test.before(async () => {
  srv = await startServer();
  const a = validUser();
  await srv.signUp(a);
  await srv.sql('UPDATE users SET is_admin = 1 WHERE email = ?', a.email);
  admin = await login(a);
  // Every exam paid, so plans matter.
  await srv.sql('UPDATE exams SET price_inr_paise = 49900');
  slugs = (await srv.api('/exams')).data.exams.map(e => e.slug);
});
test.after(() => srv && srv.stop());

async function login(u){ return (await srv.api('/auth/login', { method: 'POST', body: { email: u.email, password: u.password } })).data.token; }
async function newStudent(over){ const u = validUser(over); await srv.signUp(u); const token = await login(u); const id = (await srv.sql('SELECT id FROM users WHERE email = ?', u.email)).rows[0].id; return { token, id }; }
const exams = async (token) => (await srv.api('/exams', { token })).data;
const sets = (token, slug) => srv.api('/exams/' + slug + '/sets', { token });
const until = (s) => Date.parse(String(s).replace(' ', 'T') + 'Z');

function hook(event, { id = 'evt_' + crypto.randomBytes(6).toString('hex'), secret = HOOK_SECRET } = {}){
  const body = JSON.stringify(event);
  return fetch(srv.base + '/api/payments/webhook', { method: 'POST', body, headers: {
    'content-type': 'application/json', 'x-razorpay-event-id': id,
    'x-razorpay-signature': crypto.createHmac('sha256', secret).update(body).digest('hex') } })
    .then(async r => ({ status: r.status, data: await r.json() }));
}
const captured = (orderId, amount, type = 'payment.captured') => ({ event: type, payload: { payment: { entity: { id: 'pay_' + crypto.randomBytes(5).toString('hex'), order_id: orderId, amount, status: 'captured', method: 'upi' } } } });

test('plans: the four plans are listed with their prices', async () => {
  const r = await srv.api('/payments/plans');
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.data.plans.map(p => [p.code, p]));
  assert.deepEqual(Object.keys(by), ['single', 'quarterly', 'half_yearly', 'yearly']);
  assert.equal(by.single.pricePaise, 9900);
  assert.equal(by.single.comparePaise, 49900);
  assert.equal(by.single.days, 60);
  assert.deepEqual([by.quarterly.pricePaise, by.half_yearly.pricePaise, by.yearly.pricePaise], [19900, 39900, 59900]);
  assert.deepEqual([by.quarterly.days, by.half_yearly.days, by.yearly.days], [90, 180, 365]);
  assert.equal(r.data.pass, null);
});

test('plans: every paid exam sells at ₹99 with ₹499 struck through', async () => {
  const list = (await exams()).exams;
  assert.ok(list.every(e => e.price_inr_paise === 9900 && e.compare_paise === 49900));
});

test('per test: buying one certificate opens it for 60 days, then it locks and can be bought again', async () => {
  const s = await newStudent();
  assert.equal((await sets(s.token, slugs[0])).status, 402);
  const r = await srv.api('/payments/enroll', { method: 'POST', token: s.token, body: { examSlug: slugs[0] } });
  assert.equal(r.data.devMode, true);
  assert.equal(r.data.amountPaise, 9900);
  assert.equal((await sets(s.token, slugs[0])).status, 200);
  assert.equal((await sets(s.token, slugs[1])).status, 402, 'only the one bought');
  const e = (await exams(s.token)).exams.find(x => x.slug === slugs[0]);
  assert.equal(e.enrolled, true);
  assert.ok(Math.abs(until(e.access_until) - (Date.now() + 60 * DAY)) < 5 * 60000, '60 days from now');

  // Run it out.
  await srv.sql("UPDATE enrollments SET expires_at = now() - interval '1 minute' WHERE user_id = ?", s.id);
  assert.equal((await sets(s.token, slugs[0])).status, 402);
  assert.equal((await exams(s.token)).exams.find(x => x.slug === slugs[0]).enrolled, false);
  const again = await srv.api('/payments/cart/checkout', { method: 'POST', token: s.token, body: { examSlugs: [slugs[0]] } });
  assert.equal(again.data.amountPaise, 9900, 'charged again once it has run out');
  assert.equal((await sets(s.token, slugs[0])).status, 200);
});

test('per test: purchases from before plans (no end date) stay open for good', async () => {
  const s = await newStudent();
  const examId = (await srv.sql('SELECT id FROM exams WHERE slug = ?', slugs[2])).rows[0].id;
  await srv.sql("INSERT INTO enrollments (user_id, exam_id, amount_paise, gateway_order_id, status, paid_at) VALUES (?, ?, 49900, 'old_order_1', 'paid', now() - interval '400 days')", s.id, examId);
  assert.equal((await sets(s.token, slugs[2])).status, 200);
  const e = (await exams(s.token)).exams.find(x => x.slug === slugs[2]);
  assert.equal(e.enrolled, true);
  assert.equal(e.access_until, null);
});

test('pass: opens every certificate for the account type, and the cart then has nothing to pay', async () => {
  const s = await newStudent({ accountType: 'student' });
  await srv.sql("UPDATE users SET account_type = 'student' WHERE id = ?", s.id);
  const r = await srv.api('/payments/pass/checkout', { method: 'POST', token: s.token, body: { plan: 'quarterly' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.devMode, true);
  assert.equal(r.data.amountPaise, 19900);
  assert.ok(Math.abs(until(r.data.pass.until) - (Date.now() + 90 * DAY)) < 5 * 60000);

  const data = await exams(s.token);
  assert.equal(data.pass.plan, 'quarterly');
  assert.ok(data.exams.length > 0);
  assert.ok(data.exams.every(e => e.audience === 'student' && e.enrolled && e.via_pass));
  for(const e of data.exams) assert.equal((await sets(s.token, e.slug)).status, 200);
  const profSlug = (await srv.sql("SELECT slug FROM exams WHERE audience = 'professional' AND active = 1 LIMIT 1")).rows[0].slug;
  assert.equal((await sets(s.token, profSlug)).status, 403, 'a student pass does not open IT certificates');

  const c = await srv.api('/payments/cart/checkout', { method: 'POST', token: s.token, body: { examSlugs: data.exams.map(e => e.slug) } });
  assert.equal(c.data.nothingToPay, true);
  assert.equal(c.data.alreadyOwned.length, data.exams.length);
});

test('pass: a second pass bought early starts when the first ends', async () => {
  const s = await newStudent();
  const first = await srv.api('/payments/pass/checkout', { method: 'POST', token: s.token, body: { plan: 'quarterly' } });
  const second = await srv.api('/payments/pass/checkout', { method: 'POST', token: s.token, body: { plan: 'half_yearly' } });
  assert.ok(Math.abs(until(second.data.pass.startsAt) - until(first.data.pass.until)) < 1000);
  assert.ok(Math.abs(until(second.data.pass.until) - (Date.now() + 270 * DAY)) < 5 * 60000);
  assert.ok(Math.abs(until((await srv.api('/payments/plans', { token: s.token })).data.pass.until) - (Date.now() + 270 * DAY)) < 5 * 60000);

  // Once every pass has run out, paid exams lock again.
  await srv.sql("UPDATE passes SET starts_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE user_id = ?", s.id);
  assert.equal((await sets(s.token, slugs[0])).status, 402);
  assert.equal((await exams(s.token)).pass, null);
});

test('pass: refused for unknown plans, the per-test plan, plans off sale, signed-out users, and while all is free', async () => {
  const s = await newStudent();
  assert.equal((await srv.api('/payments/pass/checkout', { method: 'POST', body: { plan: 'yearly' } })).status, 401);
  for(const plan of ['nope', 'single', undefined, 7]) assert.equal((await srv.api('/payments/pass/checkout', { method: 'POST', token: s.token, body: { plan } })).status, 404);
  await srv.sql("UPDATE plans SET active = 0 WHERE code = 'yearly'");
  assert.equal((await srv.api('/payments/pass/checkout', { method: 'POST', token: s.token, body: { plan: 'yearly' } })).status, 404);
  assert.ok(!(await srv.api('/payments/plans')).data.plans.some(p => p.code === 'yearly'));
  await srv.sql("UPDATE plans SET active = 1 WHERE code = 'yearly'");
  await srv.sql("INSERT INTO settings (name, value) VALUES ('all_free', '1') ON CONFLICT (name) DO UPDATE SET value = '1'");
  assert.equal((await srv.api('/payments/pass/checkout', { method: 'POST', token: s.token, body: { plan: 'yearly' } })).status, 409);
  await srv.sql("UPDATE settings SET value = '0' WHERE name = 'all_free'");
});

test('pass verify: needs a valid signature and the buyer\'s own order; grants once', async () => {
  const s = await newStudent();
  const other = await newStudent();
  await srv.sql("INSERT INTO payments (user_id, plan_code, amount_paise, gateway_order_id) VALUES (?, 'yearly', 59900, 'order_verify1')", s.id);
  const body = (sig) => ({ razorpay_order_id: 'order_verify1', razorpay_payment_id: 'pay_v1', razorpay_signature: sig });
  assert.equal((await srv.api('/payments/pass/verify', { method: 'POST', token: s.token, body: {} })).status, 400);
  assert.equal((await srv.api('/payments/pass/verify', { method: 'POST', token: other.token, body: body(sign('order_verify1', 'pay_v1')) })).status, 404);
  assert.equal((await srv.api('/payments/pass/verify', { method: 'POST', token: s.token, body: body('forged') })).status, 400);
  const ok = await srv.api('/payments/pass/verify', { method: 'POST', token: s.token, body: body(sign('order_verify1', 'pay_v1')) });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.pass.plan, 'yearly');
  // The webhook for the same payment arrives afterwards: nothing more is granted.
  const h = await hook(captured('order_verify1', 59900));
  assert.match(h.data.result, /already paid/);
  assert.equal((await srv.sql('SELECT COUNT(*)::int AS n FROM passes WHERE user_id = ?', s.id)).rows[0].n, 1);
});

test('webhook: refuses bad signatures and non-events', async () => {
  assert.equal((await hook(captured('order_x', 100), { secret: 'wrong' })).status, 400);
  const raw = await fetch(srv.base + '/api/payments/webhook', { method: 'POST', body: 'hello', headers: { 'x-razorpay-signature': crypto.createHmac('sha256', HOOK_SECRET).update('hello').digest('hex') } });
  assert.equal(raw.status, 400);
  assert.equal((await hook(captured('order_not_ours', 100))).data.result, 'ignored: not our order');
});

test('webhook: grants a pass when the browser never reported back, once, even if delivered twice', async () => {
  const s = await newStudent();
  await srv.sql("INSERT INTO payments (user_id, plan_code, amount_paise, gateway_order_id) VALUES (?, 'quarterly', 19900, 'order_hook1')", s.id);
  const ev = captured('order_hook1', 19900);
  const first = await hook(ev, { id: 'evt_same' });
  assert.equal(first.status, 200);
  assert.equal(first.data.result, 'granted pass');
  assert.equal((await hook(ev, { id: 'evt_same' })).data.duplicate, true);
  assert.match((await hook(captured('order_hook1', 19900, 'order.paid'))).data.result, /already paid/);
  assert.equal((await srv.sql('SELECT COUNT(*)::int AS n FROM passes WHERE user_id = ?', s.id)).rows[0].n, 1);
  assert.equal((await exams(s.token)).pass.plan, 'quarterly');
  const pay = (await srv.sql("SELECT status, method, gateway_payment_id FROM payments WHERE gateway_order_id = 'order_hook1'")).rows[0];
  assert.equal(pay.status, 'paid');
  assert.equal(pay.method, 'upi');
  assert.equal(pay.gateway_payment_id, ev.payload.payment.entity.id);
});

test('webhook: a wrong amount grants nothing; a failed payment marks the order failed', async () => {
  const s = await newStudent();
  await srv.sql("INSERT INTO payments (user_id, plan_code, amount_paise, gateway_order_id) VALUES (?, 'yearly', 59900, 'order_hook2'), (?, 'yearly', 59900, 'order_hook3')", s.id, s.id);
  assert.match((await hook(captured('order_hook2', 100))).data.result, /amount does not match/);
  assert.equal((await srv.sql('SELECT COUNT(*)::int AS n FROM passes WHERE user_id = ?', s.id)).rows[0].n, 0);
  await hook({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_f', order_id: 'order_hook3', amount: 59900, status: 'failed' } } } });
  assert.equal((await srv.sql("SELECT status FROM payments WHERE gateway_order_id = 'order_hook3'")).rows[0].status, 'failed');
  // A later successful try on the same order still counts.
  assert.equal((await hook(captured('order_hook3', 59900))).data.result, 'granted pass');
});

test('webhook: pays a cart order and enrolls for 60 days', async () => {
  const s = await newStudent();
  const ids = (await srv.sql('SELECT id FROM exams WHERE slug = ANY(?::text[]) ORDER BY id', [slugs[0], slugs[1]])).rows.map(r => r.id);
  const order = await srv.sql("INSERT INTO cart_orders (user_id, gateway_order_id, amount_paise) VALUES (?, 'order_cart_hook', 19800) RETURNING id", s.id);
  await srv.sql('INSERT INTO cart_order_items (cart_order_id, exam_id, price_paise) VALUES (?, ?, 9900), (?, ?, 9900)', order.lastInsertRowid, ids[0], order.lastInsertRowid, ids[1]);
  assert.equal((await hook(captured('order_cart_hook', 19800))).data.result, 'granted cart');
  const rows = (await srv.sql('SELECT expires_at FROM enrollments WHERE user_id = ?', s.id)).rows;
  assert.equal(rows.length, 2);
  for(const r of rows) assert.ok(Math.abs(new Date(r.expires_at).getTime() - (Date.now() + 60 * DAY)) < 5 * 60000);
  assert.equal((await sets(s.token, slugs[1])).status, 200);
});

test('admin: plans can be edited (admins only) and the new price is what students pay', async () => {
  const s = await newStudent();
  assert.equal((await srv.api('/admin/plans', { token: s.token })).status, 403);
  assert.equal((await srv.api('/admin/plans', { token: admin })).data.plans.length, 4);
  const bad = await srv.api('/admin/plans/single', { method: 'PUT', token: admin, body: { price: 0, days: 0, comparePrice: 50 } });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.fields.price && bad.data.fields.days);
  assert.equal((await srv.api('/admin/plans/single', { method: 'PUT', token: admin, body: { price: 600, comparePrice: 499 } })).status, 400, 'struck-through price must be higher');
  assert.equal((await srv.api('/admin/plans/nope', { method: 'PUT', token: admin, body: { price: 1 } })).status, 404);
  const ok = await srv.api('/admin/plans/single', { method: 'PUT', token: admin, body: { price: 149, days: 30 } });
  assert.equal(ok.status, 200);
  assert.equal((await exams(s.token)).exams[0].price_inr_paise, 14900);
  // Switching the per-test plan off falls back to each exam's own saved price, with nothing struck through.
  await srv.api('/admin/plans/single', { method: 'PUT', token: admin, body: { active: false } });
  const e = (await exams(s.token)).exams[0];
  assert.equal(e.price_inr_paise, 49900);
  assert.equal(e.compare_paise, null);
  await srv.api('/admin/plans/single', { method: 'PUT', token: admin, body: { price: 99, days: 60, active: true } });
});

test('admin: payments list and overview include passes', async () => {
  const p = await srv.api('/admin/payments', { token: admin });
  assert.equal(p.status, 200);
  assert.ok(p.data.payments.some(x => x.kind === 'pass' && x.status === 'paid'));
  assert.ok(p.data.payments.some(x => x.kind === 'cart'));
  assert.equal(p.data.webhook.configured, true);
  assert.ok(p.data.webhook.last);
  const o = await srv.api('/admin/overview', { token: admin });
  assert.ok(o.data.counts.passesSold >= 3);
  assert.ok(o.data.counts.passesActive >= 2);
});
