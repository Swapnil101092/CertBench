// Site visitor counter for the home page.
// Each browser keeps an anonymous random ID; it is counted at most once per day (India time).
// Only a salted hash of that ID is stored, and only for today and yesterday, so nothing
// personal is kept. Daily totals are kept forever so the all-time number can be shown.
const crypto = require('crypto');
const db = require('./db');
const settings = require('./settings');

// Tables: visit_daily and visit_seen (prisma/schema.prisma).

const SALT = process.env.JWT_SECRET || 'certbench-visits';
const ID_RE = /^[A-Za-z0-9-]{16,64}$/;

// Today's date in India (UTC+5:30), as YYYY-MM-DD.
function todayIST(now = Date.now()){
  return new Date(now + 330 * 60 * 1000).toISOString().slice(0, 10);
}

const insertSeen = db.prepare('INSERT INTO visit_seen (day, visitor_hash) VALUES (?, ?) ON CONFLICT DO NOTHING');
const bumpDay = db.prepare('INSERT INTO visit_daily (day, visitors) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET visitors = visit_daily.visitors + 1');
const pruneSeen = db.prepare('DELETE FROM visit_seen WHERE day < ?');
const getDay = db.prepare('SELECT visitors FROM visit_daily WHERE day = ?');
const getTotal = db.prepare('SELECT COALESCE(SUM(visitors), 0) AS n FROM visit_daily');

let lastPruned = '';
function validId(id){ return typeof id === 'string' && ID_RE.test(id); }

// Records one visit for this browser today (repeat visits the same day are ignored).
async function record(id){
  const day = todayIST();
  const hash = crypto.createHash('sha256').update(SALT + ':' + id).digest('hex');
  if((await insertSeen.run(day, hash)).changes > 0) await bumpDay.run(day);
  if(lastPruned !== day){   // once a day, forget visitor hashes older than yesterday
    await pruneSeen.run(todayIST(Date.now() - 2 * 86400000));
    lastPruned = day;
  }
}

// Whether the admin has the counter switched on (Admin panel > Site settings).
async function enabled(){ return (await settings.getPublic()).visitorCounter.enabled; }

// What the home page gets. Visits are still counted while the card is hidden, so the
// numbers are complete when it is switched back on; they just are not handed out.
async function counts(){
  if(!(await enabled())) return { enabled: false };
  const t = await getDay.get(todayIST());
  return { enabled: true, total: Number((await getTotal.get()).n), today: t ? Number(t.visitors) : 0 };
}

// Always the real numbers, for the admin panel.
async function adminCounts(){
  const t = await getDay.get(todayIST());
  return { enabled: await enabled(), total: Number((await getTotal.get()).n), today: t ? Number(t.visitors) : 0 };
}

module.exports = { record, counts, adminCounts, validId, todayIST };
