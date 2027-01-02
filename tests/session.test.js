// Logins last 7 days and renew themselves while the site is in use; an ended login says so.
const test = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');
const { startServer, validUser } = require('./helpers');

test('a login lasts 7 days, renews once a day old, and an ended one answers session_expired', async () => {
  const srv = await startServer();
  try{
    const token = (await srv.signUp(validUser({ accountType: 'professional' }))).data.token;
    const p = jwt.decode(token);
    assert.equal(p.exp - p.iat, 7 * 24 * 60 * 60);

    // A fresh login is not renewed.
    let r = await fetch(srv.base + '/api/auth/me', { headers: { authorization: 'Bearer ' + token } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-session-token'), null);

    // A day-and-a-bit old login still works and comes back renewed for another 7 days.
    const now = Math.floor(Date.now() / 1000);
    const old = jwt.sign({ sub: p.sub, username: p.username, purpose: 'session', tv: 0, iat: now - 25 * 3600 }, srv.jwtSecret, { expiresIn: 7 * 24 * 3600 });
    r = await fetch(srv.base + '/api/exams', { headers: { authorization: 'Bearer ' + old } });
    assert.equal(r.status, 200);
    const fresh = r.headers.get('x-session-token');
    assert.ok(fresh, 'renewed token sent back');
    const fp = jwt.decode(fresh);
    assert.equal(fp.sub, p.sub);
    assert.ok(fp.exp >= now + 7 * 24 * 3600 - 5);
    assert.equal((await srv.api('/auth/me', { token: fresh })).status, 200);

    // Expired after a week without a visit.
    const expired = jwt.sign({ sub: p.sub, username: p.username, purpose: 'session', tv: 0, iat: now - 8 * 24 * 3600, exp: now - 24 * 3600 }, srv.jwtSecret);
    r = await srv.api('/auth/me', { token: expired });
    assert.equal(r.status, 401);
    assert.equal(r.data.code, 'session_expired');

    // Ended by a password change / admin sign-out: same answer, and no renewal for it.
    await srv.sql('UPDATE users SET token_version = token_version + 1 WHERE id = ?', p.sub);
    r = await fetch(srv.base + '/api/auth/me', { headers: { authorization: 'Bearer ' + old } });
    assert.equal(r.status, 401);
    assert.equal(r.headers.get('x-session-token'), null);
  } finally { await srv.stop(); }
});
