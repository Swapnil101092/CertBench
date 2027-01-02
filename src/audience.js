// Who a certificate is for. Accounts are either Students or IT Professionals, and each sees only the
// certificates meant for them. Admins, signed-out visitors and accounts that haven't chosen yet see all.
// An exam someone has bought stays open to them (until the purchase runs out), even after they switch type.
// A pass only covers the certificates for their current type.
const db = require('./db');
const { isAdminUser } = require('./auth');

const AUDIENCES = ['student', 'professional'];
const LABELS = { student: 'Students', professional: 'IT Professionals' };

function isAudience(v){ return AUDIENCES.includes(v); }

// null = sees everything.
async function viewerAudience(userId){
  if(!userId) return null;
  const u = await db.prepare('SELECT id, email, email_verified, is_admin, account_type FROM users WHERE id = ?').get(userId);
  if(!u || isAdminUser(u)) return null;
  return isAudience(u.account_type) ? u.account_type : null;
}

async function hasPaid(userId, examId){
  return !!await db.prepare("SELECT 1 FROM enrollments WHERE user_id = ? AND exam_id = ? AND status = 'paid' AND (expires_at IS NULL OR expires_at > now())").get(userId, examId);
}

// Can this user open / buy this exam?
// Pass `viewer` (from viewerAudience) when checking many exams, to look the account up only once.
async function allowed(exam, userId, viewer){
  if(viewer === undefined) viewer = await viewerAudience(userId);
  if(!viewer || exam.audience === viewer) return true;
  return !!userId && (await hasPaid(userId, exam.id));
}

function deniedMessage(exam){
  return `This certificate is for ${LABELS[exam.audience] || 'other accounts'}. You can switch your account type from the menu under your name.`;
}

module.exports = { AUDIENCES, LABELS, isAudience, viewerAudience, allowed, deniedMessage };
