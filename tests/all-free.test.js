// "Make all certificates free": one admin switch makes every exam free without changing saved prices.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, validUser } = require('./helpers');

let srv, admin, student, slug;
test.before(async () => {
  srv = await startServer();
  const a = validUser({ username: 'free_admin' });
  await srv.signUp(a);
  await srv.sql('UPDATE users SET is_admin = 1 WHERE username = ?', a.username);
  admin = (await srv.api('/auth/login', { method: 'POST', body: { email: a.email, password: a.password } })).data.token;
  const u = validUser({ username: 'free_student' });
  await srv.signUp(u);
  student = (await srv.api('/auth/login', { method: 'POST', body: { email: u.email, password: u.password } })).data.token;
  slug = (await srv.api('/exams', { token: student })).data.exams[0].slug;
  await srv.sql('UPDATE exams SET price_inr_paise = 49900 WHERE slug = ?', slug);
});
test.after(() => srv && srv.stop());

const setFree = (on) => srv.api('/admin/settings', { method: 'PUT', token: admin, body: { allFree: on } });
const exam = async () => (await srv.api('/exams', { token: student })).data.exams.find(e => e.slug === slug);
const sets = () => srv.api('/exams/' + slug + '/sets', { token: student });

test('all free: off by default, paid exam is locked', async () => {
  assert.equal((await srv.api('/admin/exams', { token: admin })).data.allFree, false);
  assert.equal((await exam()).price_inr_paise, 9900, "per-test plan price");
  assert.equal((await sets()).status, 402);
});

test('all free: only admins can switch it, and it must be true/false', async () => {
  assert.equal((await srv.api('/admin/settings', { method: 'PUT', token: student, body: { allFree: true } })).status, 403);
  assert.equal((await setFree('yes')).status, 400);
});

test('all free: on makes every exam free and open, without a lasting enrollment', async () => {
  const r = await setFree(true);
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.allFree, true);
  const list = (await srv.api('/exams', { token: student })).data.exams;
  assert.ok(list.every(e => e.price_inr_paise === 0));
  assert.equal((await sets()).status, 200);
  const c = await srv.api('/payments/cart/checkout', { method: 'POST', token: student, body: { examSlugs: [slug] } });
  assert.equal(c.data.nothingToPay, true);
  assert.deepEqual(c.data.enrolledFree, [slug]);
  const e = await srv.api('/payments/enroll', { method: 'POST', token: student, body: { examSlug: slug } });
  assert.equal(e.data.free, true);
  const ex = (await srv.api('/admin/exams', { token: admin })).data.exams.find(x => x.slug === slug);
  assert.equal(ex.priceInr, 499, 'saved price is kept');
});

test('all free: off brings the saved price back and locks the exam again', async () => {
  await setFree(false);
  assert.equal((await exam()).price_inr_paise, 9900, "per-test plan price");
  assert.equal((await exam()).enrolled, false);
  assert.equal((await sets()).status, 402);
});
