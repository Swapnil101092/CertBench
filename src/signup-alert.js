// Emails the site owner each time someone creates an account, so they hear about new
// students without having to open the admin panel. Switch and address live in
// Admin → Site settings → "New sign-up alerts". Never blocks or breaks the sign-up itself.
const db = require('./db');
const settings = require('./settings');
const { sendEmail } = require('./email');

function esc(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function istTime(d){
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST';
}

function accountLabel(t){
  if(t === 'student') return 'Student';
  if(t === 'professional') return 'IT Professional';
  return 'Not chosen yet';
}

function buildMessage(user, totalUsers, when){
  const rows = [
    ['Name', user.name], ['Username', '@' + user.username], ['Email', user.email],
    ['Mobile', user.mobile || '—'], ['Account type', accountLabel(user.account_type)],
    ['Signed up', istTime(when)], ['Total accounts now', String(totalUsers)]
  ];
  const subject = `New CertBench sign-up: ${user.name}`;
  const text = 'Someone just created a CertBench account.\n\n' + rows.map(r => `${r[0]}: ${r[1]}`).join('\n') +
    '\n\nTo stop these emails, switch off "New sign-up alerts" in Admin → Site settings.';
  const html = '<p>Someone just created a CertBench account.</p><table cellpadding="4" style="border-collapse:collapse">' +
    rows.map(r => `<tr><td style="color:#666">${esc(r[0])}</td><td><b>${esc(r[1])}</b></td></tr>`).join('') +
    '</table><p style="color:#888;font-size:12px">To stop these emails, switch off “New sign-up alerts” in Admin → Site settings.</p>';
  return { subject, text, html };
}

// Fire and forget: called right after the account row is created.
function notifyNewSignup(user){
  let to;
  try{ to = settings.signupAlertRecipients(); }catch(e){ console.error('[SIGNUP ALERT] could not read settings:', e.message); return Promise.resolve(); }
  if(!to.length) return Promise.resolve();
  const total = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const msg = buildMessage(user, total, new Date());
  return Promise.all(to.map(addr => sendEmail(addr, msg.subject, msg.text, msg.html)
    .catch(err => console.error(`[SIGNUP ALERT] email to ${addr} failed:`, err.message))));
}

module.exports = { notifyNewSignup, buildMessage };
