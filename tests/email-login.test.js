// Sign-up no longer asks for a username, and people sign in with their email + password.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, validUser } = require('./helpers');

let srv;
test.before(async () => { srv = await startServer(); });
test.after(() => srv && srv.stop());

function noUsername(over){ const u = validUser(over); delete u.username; return u; }
const login = (body) => srv.api('/auth/login', { method: 'POST', body });

test('sign up without a username, then sign in with email + password', async () => {
  const u = noUsername({ email: 'Rahul.K@Example.com' });
  const r = await srv.signUp(u);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.user.username, 'rahul.k', 'a username is made from the email');

  const ok = await login({ email: 'rahul.k@example.com', password: u.password });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.token);
  const upper = await login({ email: '  RAHUL.K@EXAMPLE.COM ', password: u.password });
  assert.equal(upper.status, 200, 'email is matched case-insensitively');

  const wrong = await login({ email: 'rahul.k@example.com', password: 'Wrong@1234' });
  assert.equal(wrong.status, 401);
  assert.match(wrong.data.error, /email or password/i);
  const unknown = await login({ email: 'nobody@example.com', password: u.password });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.data.error, wrong.data.error, 'same answer, so emails cannot be probed');
});

test('made-up usernames never clash and avoid reserved names', async () => {
  const a = await srv.signUp(noUsername({ email: 'priya@example.com' }));
  const b = await srv.signUp(noUsername({ email: 'priya@another.org' }));
  const c = await srv.signUp(noUsername({ email: 'admin@example.org' }));
  const d = await srv.signUp(noUsername({ email: 'a1@example.org' }));
  assert.equal(a.status, 201); assert.equal(b.status, 201); assert.equal(c.status, 201); assert.equal(d.status, 201);
  assert.equal(a.data.user.username, 'priya');
  assert.equal(b.data.user.username, 'priya2');
  assert.equal(c.data.user.username, 'admin2');
  assert.ok(d.data.user.username.length >= 3);
});

test('a username no longer signs anyone in, only the email does', async () => {
  const u = validUser();
  assert.equal((await srv.signUp(u)).status, 201);
  assert.equal((await login({ username: u.username, password: u.password })).status, 400);
  assert.equal((await login({ email: u.username, password: u.password })).status, 401);
  assert.equal((await login({ email: u.email, password: u.password })).status, 200);
});

test('missing email or password gives 400', async () => {
  assert.equal((await login({ email: '', password: 'x' })).status, 400);
  assert.equal((await login({ email: 'a@b.co' })).status, 400);
  assert.equal((await login({ email: 123, password: 'x' })).status, 400);
});

test('password reset no longer checks against a hidden username', async () => {
  const u = noUsername({ email: 'meera@example.com' });
  assert.equal((await srv.signUp(u)).status, 201);
  const f = await srv.api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  const r = await srv.api('/auth/reset-password', { method: 'POST', body: { resetToken: f.data.resetToken, code: f.data.devOtp, newPassword: 'Meera@2027' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await login({ email: u.email, password: 'Meera@2027' })).status, 200);
});
