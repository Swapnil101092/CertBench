// Admins can open every practice set of a certificate, so Set 1 doesn't have to be passed first.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, validUser } = require('./helpers');

let srv;
test.before(async () => { srv = await startServer(); });
test.after(() => srv.stop());

async function admin(){
  const u = validUser();
  await srv.signUp(u);
  srv.sql('UPDATE users SET is_admin = 1 WHERE username = ?', u.username);
  return (await srv.api('/auth/login', { method: 'POST', body: { username: u.username, password: u.password } })).data.token;
}
// The certificate as the admin form would send it back, with one change.
async function saveExam(token, exam, change){
  const body = { name: exam.name, description: exam.description, shortLabel: exam.shortLabel, color: exam.color,
    durationMinutes: exam.durationMinutes, passPct: exam.passPct, priceInr: exam.priceInr, sections: exam.sections,
    audience: exam.audience, ...change };
  return srv.api(`/admin/exams/${exam.id}`, { method: 'PUT', token, body });
}

const siteSwitch = (token, on) => srv.api('/admin/settings', { method: 'PUT', token, body: { allSetsOpen: on } });

test('all sets of every exam are open by default (site-wide switch)', async () => {
  const adminToken = await admin();
  const user = (await srv.signUp(validUser({ accountType: 'professional' }))).data.token;
  const list = (await srv.api('/admin/exams', { token: adminToken })).data;
  assert.equal(list.allSetsOpen, true);
  assert.equal((await srv.api('/settings/public')).data.allSetsOpen, true);
  const exam = list.exams.find(e => e.priceInr === 0 && e.audience === 'professional' && !e.setsUnlocked);
  const sets = (await srv.api(`/exams/${exam.slug}/sets`, { token: user })).data.sets;
  assert.deepEqual(sets.map(s => s.locked), [false, false, false, false, false]);
  assert.equal((await srv.api(`/exams/${exam.slug}/start`, { method: 'POST', token: user, body: { setNumber: 4 } })).status, 200);

  // Only admins can change it, and it must be on or off.
  assert.equal((await siteSwitch(user, false)).status, 403);
  assert.equal((await siteSwitch(adminToken, 'no')).status, 400);
});

test('with the site switch off, sets lock in order and the per-exam switch opens them', async () => {
  const adminToken = await admin();
  const off = await siteSwitch(adminToken, false);
  assert.equal(off.status, 200);
  assert.equal(off.data.settings.allSetsOpen, false);
  const user = (await srv.signUp(validUser({ accountType: 'professional' }))).data.token;
  const exams = (await srv.api('/admin/exams', { token: adminToken })).data.exams;
  const exam = exams.find(e => e.priceInr === 0 && e.audience === 'professional');
  assert.equal(exam.setsUnlocked, false);

  const locked = (await srv.api(`/exams/${exam.slug}/sets`, { token: user })).data.sets;
  assert.deepEqual(locked.map(s => s.locked), [false, true, true, true, true]);
  assert.equal((await srv.api(`/exams/${exam.slug}/start`, { method: 'POST', token: user, body: { setNumber: 3 } })).status, 423);

  const saved = await saveExam(adminToken, exam, { setsUnlocked: true });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.exam.setsUnlocked, true);
  const open = (await srv.api(`/exams/${exam.slug}/sets`, { token: user })).data.sets;
  assert.deepEqual(open.map(s => s.locked), [false, false, false, false, false]);
  assert.equal((await srv.api(`/exams/${exam.slug}/start`, { method: 'POST', token: user, body: { setNumber: 3 } })).status, 200);

  // Saving the form without the field leaves it as it was; switching it off locks again.
  assert.equal((await saveExam(adminToken, exam, {})).data.exam.setsUnlocked, true);
  assert.equal((await saveExam(adminToken, exam, { setsUnlocked: 'yes' })).status, 400);
  assert.equal((await saveExam(adminToken, exam, { setsUnlocked: false })).data.exam.setsUnlocked, false);
  assert.equal((await srv.api(`/exams/${exam.slug}/start`, { method: 'POST', token: user, body: { setNumber: 3 } })).status, 423);
});

test('turning the site switch back on reopens every set', async () => {
  const adminToken = await admin();
  await siteSwitch(adminToken, false);
  const user = (await srv.signUp(validUser({ accountType: 'professional' }))).data.token;
  const exam = (await srv.api('/admin/exams', { token: adminToken })).data.exams.find(e => e.priceInr === 0 && e.audience === 'professional' && !e.setsUnlocked);
  assert.equal((await srv.api(`/exams/${exam.slug}/start`, { method: 'POST', token: user, body: { setNumber: 2 } })).status, 423);
  assert.equal((await siteSwitch(adminToken, true)).data.settings.allSetsOpen, true);
  assert.equal((await srv.api(`/exams/${exam.slug}/start`, { method: 'POST', token: user, body: { setNumber: 2 } })).status, 200);
});
