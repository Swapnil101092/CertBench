// Who may open a paid certificate. Someone can open it when any of these is true:
//   - it costs nothing right now (a free exam, or "Make all certificates free" is on)
//   - they bought it and the purchase has not run out (enrollments.expires_at; NULL = never, which is
//     every purchase made before plans existed)
//   - they hold a pass (quarterly, half-yearly, yearly) that is running now; a pass covers every
//     certificate for their account type, which Audience.allowed checks separately
const db = require('./db');
const Settings = require('./settings');

// SQL for "this enrollment still gives access", for use inside other queries on `enrollments`.
const ACTIVE_ENROLLMENT = "status = 'paid' AND (expires_at IS NULL OR expires_at > now())";

async function activeEnrollment(userId, examId){
  if(!userId) return null;
  return (await db.prepare(`SELECT id, expires_at FROM enrollments WHERE user_id = ? AND exam_id = ? AND ${ACTIVE_ENROLLMENT}
    ORDER BY expires_at DESC NULLS FIRST LIMIT 1`).get(userId, examId)) || null;
}

// The pass running now, if any: { id, plan_code, name, starts_at, expires_at }. When passes are
// stacked (one bought before the last ran out), expires_at is when the last of them ends.
async function activePass(userId){
  if(!userId) return null;
  const now = await db.prepare(`SELECT p.id, p.plan_code, pl.name, p.starts_at, p.expires_at FROM passes p JOIN plans pl ON pl.code = p.plan_code
    WHERE p.user_id = ? AND p.status = 'active' AND p.starts_at <= now() AND p.expires_at > now()
    ORDER BY p.expires_at DESC LIMIT 1`).get(userId);
  if(!now) return null;
  const last = await db.prepare("SELECT MAX(expires_at) AS until FROM passes WHERE user_id = ? AND status = 'active' AND expires_at > now()").get(userId);
  return { ...now, until: last && last.until ? last.until : now.expires_at };
}

// Slugs of exams bought and still open to this user, with when each runs out (null = never).
async function boughtExams(userId){
  if(!userId) return new Map();
  const rows = await db.prepare(`
    SELECT e.slug, CASE WHEN bool_or(en.expires_at IS NULL) THEN NULL ELSE MAX(en.expires_at) END AS until
    FROM enrollments en JOIN exams e ON e.id = en.exam_id
    WHERE en.user_id = ? AND en.status = 'paid' AND (en.expires_at IS NULL OR en.expires_at > now())
    GROUP BY e.slug`).all(userId);
  return new Map(rows.map(r => [r.slug, r.until]));
}

// May this user open this exam's sets and start it? (Account type is checked by Audience.allowed.)
async function canOpen(exam, userId){
  if(!((await Settings.pricePaise(exam)) > 0)) return true;
  if(!userId) return false;
  if(await activeEnrollment(userId, exam.id)) return true;
  return !!(await activePass(userId));
}

module.exports = { ACTIVE_ENROLLMENT, activeEnrollment, activePass, boughtExams, canOpen };
