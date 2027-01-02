// Home page "Registered learners" figure: the real account count, rounded down, hidden below 50.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let srv;
test.before(async () => { srv = await startServer(); });
test.after(() => srv && srv.stop());

const learners = async () => (await srv.api('/settings/public')).data.learners;
async function addUsers(from, n){
  for(let i = from; i < from + n; i++){
    await srv.sql('INSERT INTO users(name, email, mobile, username, password_hash) VALUES (?, ?, ?, ?, ?)',
      'L' + i, 'l' + i + '@example.test', '9000000000', 'learner' + i, 'x');
  }
}

test('learners: hidden while there are fewer than 50 accounts', async () => {
  await addUsers(0, 49);
  assert.equal(await learners(), null);
});

test('learners: real count rounded down, never up', async () => {
  await addUsers(49, 88);   // 137 accounts
  assert.equal(await learners(), 130);
});
