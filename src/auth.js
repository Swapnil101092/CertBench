const jwt = require('jsonwebtoken');
const db = require('./db');

const JWT_SECRET = process.env.JWT_SECRET;
if(!JWT_SECRET){
  throw new Error('JWT_SECRET is not set. Copy .env.example to .env and set a strong random value.');
}

// A login lasts 7 days. While someone keeps using the site it renews itself: once a login is a day
// old, the next signed-in request gets a fresh 7-day one back in the X-Session-Token header. So only
// a week without any visit signs a student out.
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const SESSION_RENEW_AFTER_SECONDS = 24 * 60 * 60;
function signSessionToken(user){
  return jwt.sign(
    { sub: user.id, username: user.username, purpose: 'session', tv: user.token_version || 0 },
    JWT_SECRET,
    { expiresIn: SESSION_TTL_SECONDS }
  );
}
function renewSessionIfOld(payload, u, res){
  const age = Math.floor(Date.now() / 1000) - (payload.iat || 0);
  if(age < SESSION_RENEW_AFTER_SECONDS) return;
  res.set('X-Session-Token', signSessionToken(u));
}

function signResetToken(user){
  // Its own purpose, so this short-lived token only works on the reset-password endpoint.
  return jwt.sign(
    { sub: user.id, purpose: 'password-reset-pending' },
    JWT_SECRET,
    { expiresIn: '10m' }
  );
}

function verifyToken(token){
  try{
    return jwt.verify(token, JWT_SECRET);
  }catch(e){
    return null;
  }
}

// A login is only valid while the account still exists and its session version hasn't changed.
// Logins issued before session versions existed carry no "tv" and count as version 0, so an
// upgrade doesn't sign anyone out.
async function sessionUser(payload){
  if(!payload || payload.purpose !== 'session') return null;
  const u = (await db.prepare('SELECT id, username, token_version FROM users WHERE id = ?').get(payload.sub));
  if(!u) return null;
  if((payload.tv || 0) !== (u.token_version || 0)) return null;
  await touchLastSeen(u.id);
  return u;
}

// Records that a signed-in user is using the site. Written at most once a minute per user, so busy
// pages don't turn every request into a database write.
const ACTIVE_WINDOW_MINUTES = 15;
async function touchLastSeen(userId){
  (await db.prepare("UPDATE users SET last_seen_at = now() WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < now() - interval '60 seconds')").run(userId));
}
// Signed-in users who made a request in the last ACTIVE_WINDOW_MINUTES.
async function countActiveUsers(){
  return (await db.prepare("SELECT COUNT(*) AS n FROM users WHERE last_seen_at >= now() - make_interval(mins => ?)").get(ACTIVE_WINDOW_MINUTES)).n;
}

async function requireAuth(req, res, next){
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const payload = token ? verifyToken(token) : null;
  const u = await sessionUser(payload);
  if(!u){
    // "session_expired" tells the site to go straight to the sign-in screen.
    return res.status(401).json({ error: 'Your session has ended. Please sign in again.', code: 'session_expired' });
  }
  renewSessionIfOld(payload, u, res);
  req.userId = u.id;
  next();
}
async function optionalAuth(req, res, next){
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const payload = token ? verifyToken(token) : null;
  const u = await sessionUser(payload);
  if(u){ req.userId = u.id; renewSessionIfOld(payload, u, res); }          // an ended or deleted login is simply treated as "not signed in"
  next();
}

// ---- Who is an admin ----
// Two ways to be one:
//   1. `npm run make-admin -- <username>` sets a flag in the database (needs a shell on the server).
//   2. The ADMIN_EMAILS environment variable (comma-separated), set in your host's dashboard. This is
//      for hosts where you can't run commands on the server. It is ONLY honoured when a real email
//      service is configured AND the account verified that email with a code sent to it at sign-up
//      (or a password reset), so nobody else can claim the address. (Without email, the site shows
//      sign-up codes on screen, so anyone could register that address.)
function adminEmailList(){
  return String(process.env.ADMIN_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
}
function adminEmailsActive(){
  return adminEmailList().length > 0 && require('./email').isConfigured();
}
function isAdminUser(u){
  if(!u) return false;
  if(u.is_admin) return true;
  // ADMIN_EMAILS only counts for an account that has proved it owns that email (by a code sent to it).
  if(u.email_verified === 0) return false;
  return adminEmailsActive() && adminEmailList().includes(String(u.email || '').trim().toLowerCase());
}

// Admin-only routes. Checked against the database (and ADMIN_EMAILS) on EVERY request, not stored in
// the login token, so removing someone's access takes effect immediately.
async function requireAdmin(req, res, next){
  let signedIn = false;
  await requireAuth(req, res, () => { signedIn = true; });
  if(!signedIn) return;                 // requireAuth has already answered (401)
  const u = await db.prepare('SELECT id, username, email, email_verified, is_admin FROM users WHERE id = ?').get(req.userId);
  if(!isAdminUser(u)){
    return res.status(403).json({ error: 'Admin access required.' });
  }
  req.adminUser = { id: u.id, username: u.username };
  next();
}

module.exports = { SESSION_TTL_SECONDS, SESSION_RENEW_AFTER_SECONDS, ACTIVE_WINDOW_MINUTES, countActiveUsers, signSessionToken, signResetToken, verifyToken, requireAuth, requireAdmin, optionalAuth, isAdminUser, adminEmailList, adminEmailsActive };
