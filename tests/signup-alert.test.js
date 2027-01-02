// New sign-up alerts: each new account emails the admin(s); the admin can redirect or switch it off.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, validUser } = require('./helpers');

let srv, token, admin;
test.before(async () => {
  srv = await startServer();
  admin = validUser({ username: 'alert_admin' });
  await srv.signUp(admin);
  await srv.sql('UPDATE users SET is_admin = 1 WHERE username = ?', admin.username);
  token = (await srv.api('/auth/login', { method: 'POST', body: { email: admin.email, password: admin.password } })).data.token;
});
test.after(() => srv && srv.stop());

const put = (body) => srv.api('/admin/settings', { method: 'PUT', token, body });
const alerts = () => srv.log().split('\n').filter(l => l.includes('New CertBench sign-up'));
const wait = () => new Promise(r => setTimeout(r, 300));

test('signup alert: on by default and sent to the admin account email', async () => {
  const s = (await srv.api('/admin/settings', { token })).data.settings;
  assert.equal(s.signupAlertEnabled, true);
  assert.equal(s.signupAlertEmail, '');
  const u = validUser({ name: 'Priya Sharma', accountType: 'student' });
  const r = await srv.signUp(u);
  assert.equal(r.status, 201);
  await wait();
  const line = alerts().find(l => l.includes('Priya Sharma'));
  assert.ok(line, 'an alert was sent:\n' + srv.log());
  assert.ok(line.includes(admin.email), 'to the admin email');
  const body = srv.log().slice(srv.log().indexOf(line));
  assert.ok(body.includes('Email: ' + u.email) && body.includes('Username: @' + u.username) && body.includes('Account type: Student'));
});

test('signup alert: custom address, then switched off', async () => {
  assert.equal((await put({ signupAlertEmail: 'not-an-email' })).status, 400);
  assert.equal((await put({ signupAlertEmail: 'owner@example.com' })).status, 200);
  await srv.signUp(validUser({ name: 'Rahul Custom' }));
  await wait();
  const line = alerts().find(l => l.includes('Rahul Custom'));
  assert.ok(line && line.includes('owner@example.com') && !line.includes(admin.email));

  assert.equal((await put({ signupAlertEnabled: false })).status, 200);
  const r = await srv.signUp(validUser({ name: 'Quiet Person' }));
  assert.equal(r.status, 201);
  await wait();
  assert.equal(alerts().filter(l => l.includes('Quiet Person')).length, 0);
});

test('signup alert: message escapes HTML and shows the account type', () => {
  const { buildMessage } = require('../src/signup-alert');
  const m = buildMessage({ name: '<b>x</b>', username: 'u', email: 'e@x.com', mobile: '9', account_type: 'professional' }, 5, new Date('2026-12-27T10:00:00Z'));
  assert.ok(!m.html.includes('<b>x</b>') && m.html.includes('&lt;b&gt;'));
  assert.match(m.text, /IT Professional/);
  assert.match(m.text, /Total accounts now: 5/);
  assert.match(m.text, /IST/);
});

test('signup alert: goes to ADMIN_EMAILS and every admin account, once each', async () => {
  const s2 = await startServer({ ADMIN_EMAILS: 'Owner@Example.com' });
  try{
    const other = validUser({ username: 'other_admin' });
    await s2.signUp(other);
    s2.sql('UPDATE users SET is_admin = 1 WHERE username = ?', other.username);
    await s2.signUp(validUser({ name: 'Owner Check' }));
    await wait();
    const sent = s2.log().split('\n').filter(l => l.includes('New CertBench sign-up: Owner Check'));
    assert.equal(sent.length, 2, s2.log());
    assert.ok(sent.some(l => l.includes('Owner@Example.com') || l.includes('owner@example.com')));
    assert.ok(sent.some(l => l.includes(other.email)));
  } finally { await s2.stop(); }
});
