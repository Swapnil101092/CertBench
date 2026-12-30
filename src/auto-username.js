// Accounts still have a `username` column (the admin panel, scripts and audit log use it), but
// people no longer choose one: they sign in with their email. This makes a unique one from the
// email address, e.g. "rahul.k@gmail.com" -> "rahul.k", then "rahul.k2", "rahul.k3"... if taken.
const db = require('./db');
const { RESERVED_USERNAMES } = require('./validation');

function base(email){
  const local = String(email || '').split('@')[0].toLowerCase();
  let b = local.replace(/[^a-z0-9._]/g, '').replace(/[._]{2,}/g, '.').replace(/^[._]+|[._]+$/g, '').slice(0, 20);
  if(b.length < 3) b = 'user' + b;
  return b.replace(/[._]+$/, '');
}

function autoUsername(email){
  const b = base(email);
  const taken = (u) => RESERVED_USERNAMES.has(u) || !!db.prepare('SELECT 1 FROM users WHERE username = ?').get(u);
  if(!taken(b)) return b;
  for(let i = 2; i < 100000; i++){ if(!taken(b + i)) return b + i; }
  return b + Date.now();
}

module.exports = { autoUsername };
