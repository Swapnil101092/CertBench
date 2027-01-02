// Site settings editable from the admin panel. Anything not saved yet falls back to the
// defaults below, so a fresh install looks exactly as it always has.
const db = require('./db');
const photos = require('./photos');

const DEFAULT_ABOUT = [
  'CertBench is a practice platform for people preparing for IT certification exams. Every question is an original practice question written for CertBench, not a copy of real exam content, so you are practicing the concepts rather than memorizing real exam questions.',
  'CertBench is an independent project and is not affiliated with or endorsed by Microsoft, AWS, Google, or the Cloud Native Computing Foundation.'
].join('\n\n');

const DEFAULTS = {
  promo_enabled: '1',
  promo_text: '',                    // blank = the site writes its own line from the live exam list
  visitor_counter_enabled: '1',      // home page "Total / Today's visitors" card
  about_text: DEFAULT_ABOUT,         // blank = this default
  contact_enabled: '1',              // home page "Contact us" panel (and its menu links)
  contact_show_address: '1',         // each detail can be hidden on its own
  contact_show_phone: '1',
  contact_show_email: '1',
  contact_title: 'Contact us',
  contact_intro: 'Questions about an exam, a payment or your account? Reach out and we will get back to you.',
  contact_address: 'F 710, Ayaan Society, Wagholi, Pune',
  contact_phone: '+91 8421603458',
  contact_email: 'swapneeljain@gmail.com',
  all_free: '0',                     // 1 = every certificate is free; each exam keeps its saved price
  all_sets_open: '1',                // 1 = every practice set of every exam is open from the start
  signup_alert_enabled: '1',         // 1 = email the admin(s) each time someone creates an account
  signup_alert_email: '',            // blank = every admin: ADMIN_EMAILS + admin accounts
  chat_enabled: '1',                 // 1 = "Ask CertBench" chat bubble on the home page and dashboard
  chat_daily_limit: '20'             // AI answers per visitor per day (after that: free FAQ answers)
};

const EMAIL_RE = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const PHONE_RE = /^\+?[0-9][0-9 ()-]{5,18}[0-9]$/;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;   // everything except tab / newline / carriage return

async function getRaw(){
  const out = { ...DEFAULTS };
  for(const row of await db.prepare('SELECT name, value FROM settings').all()){
    if(row.name in DEFAULTS) out[row.name] = row.value;
  }
  return out;
}

// What the admin form edits (blank fields shown as blank so they can see what is custom).
async function getForAdmin(){
  const r = await getRaw();
  return {
    promoEnabled: r.promo_enabled === '1',
    promoText: r.promo_text,
    visitorCounterEnabled: r.visitor_counter_enabled === '1',
    aboutText: r.about_text,
    contactEnabled: r.contact_enabled === '1',
    contactShowAddress: r.contact_show_address === '1',
    contactShowPhone: r.contact_show_phone === '1',
    contactShowEmail: r.contact_show_email === '1',
    contactTitle: r.contact_title,
    contactIntro: r.contact_intro,
    contactAddress: r.contact_address,
    contactPhone: r.contact_phone,
    contactEmail: r.contact_email,
    allFree: r.all_free === '1',
    allSetsOpen: r.all_sets_open === '1',
    signupAlertEnabled: r.signup_alert_enabled === '1',
    signupAlertEmail: r.signup_alert_email,
    chatEnabled: r.chat_enabled === '1',
    chatDailyLimit: Number(r.chat_daily_limit) || 20,
    chatAi: require('./chat').aiConfigured(),
    chatAiAnswersToday: await require('./chat').aiAnswersToday(),
    defaults: { aboutText: DEFAULT_ABOUT }
  };
}

// What the public website reads (no login needed).
// Home page "Learners" figure: the real number of accounts, rounded DOWN to a round figure
// (so "120+" always means at least 120). Below 50 it is left out rather than showing a tiny number.
async function learnersShown(){
  const n = (await db.prepare('SELECT COUNT(*) AS n FROM users').get()).n;
  if(n < 50) return null;
  const step = n >= 10000 ? 1000 : n >= 1000 ? 100 : 10;
  return Math.floor(n / step) * step;
}

async function getPublic(){
  const r = await getRaw();
  const aboutSource = r.about_text.trim() ? r.about_text : DEFAULT_ABOUT;
  return {
    promo: { enabled: r.promo_enabled === '1', text: r.promo_text.trim() },
    visitorCounter: { enabled: r.visitor_counter_enabled === '1' },
    allSetsOpen: r.all_sets_open === '1',
    learners: await learnersShown(),
    chat: { enabled: r.chat_enabled === '1', ai: r.chat_enabled === '1' && require('./chat').aiConfigured() },
    about: aboutSource.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean),
    aboutPhotos: (await photos.list()).map(p => ({ id: p.id, caption: p.caption, url: p.url })),
    // Hidden details are left out entirely, not just hidden by the page.
    contact: r.contact_enabled === '1' ? {
      enabled: true,
      title: r.contact_title.trim() || DEFAULTS.contact_title, intro: r.contact_intro.trim(),
      address: r.contact_show_address === '1' ? r.contact_address : null,
      phone: r.contact_show_phone === '1' ? r.contact_phone : null,
      email: r.contact_show_email === '1' ? r.contact_email : null
    } : { enabled: false }
  };
}

function validate(input){
  const errors = {};
  const clean = {};
  const str = (v) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim() : null);

  if('promoEnabled' in input){
    if(typeof input.promoEnabled !== 'boolean') errors.promoEnabled = 'Must be on or off.';
    else clean.promo_enabled = input.promoEnabled ? '1' : '0';
  }
  if('allFree' in input){
    if(typeof input.allFree !== 'boolean') errors.allFree = 'Must be on or off.';
    else clean.all_free = input.allFree ? '1' : '0';
  }
  if('allSetsOpen' in input){
    if(typeof input.allSetsOpen !== 'boolean') errors.allSetsOpen = 'Must be on or off.';
    else clean.all_sets_open = input.allSetsOpen ? '1' : '0';
  }
  if('signupAlertEnabled' in input){
    if(typeof input.signupAlertEnabled !== 'boolean') errors.signupAlertEnabled = 'Must be on or off.';
    else clean.signup_alert_enabled = input.signupAlertEnabled ? '1' : '0';
  }
  if('signupAlertEmail' in input){
    const v = str(input.signupAlertEmail);
    if(v === null) errors.signupAlertEmail = 'Must be text.';
    else if(v && (v.length > 254 || !EMAIL_RE.test(v))) errors.signupAlertEmail = 'Enter a valid email address, or leave it blank to use the admin accounts.';
    else clean.signup_alert_email = v;
  }
  if('chatEnabled' in input){
    if(typeof input.chatEnabled !== 'boolean') errors.chatEnabled = 'Must be on or off.';
    else clean.chat_enabled = input.chatEnabled ? '1' : '0';
  }
  if('chatDailyLimit' in input){
    const n = Number(input.chatDailyLimit);
    if(!Number.isInteger(n) || n < 1 || n > 200) errors.chatDailyLimit = 'Enter a whole number from 1 to 200.';
    else clean.chat_daily_limit = String(n);
  }
  if('visitorCounterEnabled' in input){
    if(typeof input.visitorCounterEnabled !== 'boolean') errors.visitorCounterEnabled = 'Must be on or off.';
    else clean.visitor_counter_enabled = input.visitorCounterEnabled ? '1' : '0';
  }
  for(const [key, name] of [['contactEnabled', 'contact_enabled'], ['contactShowAddress', 'contact_show_address'], ['contactShowPhone', 'contact_show_phone'], ['contactShowEmail', 'contact_show_email']]){
    if(!(key in input)) continue;
    if(typeof input[key] !== 'boolean') errors[key] = 'Must be on or off.';
    else clean[name] = input[key] ? '1' : '0';
  }
  if('promoText' in input){
    const v = str(input.promoText);
    if(v === null) errors.promoText = 'Must be text.';
    else if(v.length > 200) errors.promoText = 'Keep the banner message under 200 characters.';
    else if(CONTROL_RE.test(v) || v.includes('\n')) errors.promoText = 'Use a single line of plain text.';
    else clean.promo_text = v;
  }
  if('aboutText' in input){
    const v = str(input.aboutText);
    if(v === null) errors.aboutText = 'Must be text.';
    else if(v.length > 2000) errors.aboutText = 'Keep the About Us text under 2000 characters.';
    else if(CONTROL_RE.test(v)) errors.aboutText = 'Contains characters that are not allowed.';
    else clean.about_text = v;
  }
  if('contactTitle' in input){
    const v = str(input.contactTitle);
    if(v === null || v.length > 60 || CONTROL_RE.test(v) || v.includes('\n')) errors.contactTitle = 'Use a single line under 60 characters (blank = "Contact us").';
    else clean.contact_title = v;
  }
  if('contactIntro' in input){
    const v = str(input.contactIntro);
    if(v === null || v.length > 300 || CONTROL_RE.test(v) || v.includes('\n')) errors.contactIntro = 'Use a single line under 300 characters, or leave it blank.';
    else clean.contact_intro = v;
  }
  if('contactAddress' in input){
    const v = str(input.contactAddress);
    if(!v || v.length < 5 || v.length > 200 || CONTROL_RE.test(v) || v.includes('\n')) errors.contactAddress = 'Enter the address on one line (5-200 characters).';
    else clean.contact_address = v;
  }
  if('contactPhone' in input){
    const v = str(input.contactPhone);
    if(!v || !PHONE_RE.test(v)) errors.contactPhone = 'Enter a valid phone number, e.g. +91 98765 43210.';
    else clean.contact_phone = v;
  }
  if('contactEmail' in input){
    const v = str(input.contactEmail);
    if(!v || v.length > 254 || !EMAIL_RE.test(v)) errors.contactEmail = 'Enter a valid email address.';
    else clean.contact_email = v;
  }
  return { errors, clean };
}

async function save(clean){
  const up = db.prepare('INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value');
  await db.transaction(async () => { for(const [k, v] of Object.entries(clean)) await up.run(k, v); })();
}

// "Make all certificates free": while on, every exam costs 0 without touching its saved price,
// so switching it off brings the prices back.
async function allFree(){
  const row = await db.prepare("SELECT value FROM settings WHERE name = 'all_free'").get();
  return !!row && row.value === '1';
}
// The price a student pays right now for one certificate, in paise. An exam with a saved price of 0 is
// free; any other exam costs the per-test plan's price (Admin → Plans), or its own saved price if
// that plan is switched off.
async function pricePaise(exam){
  if((await allFree()) || !(exam.price_inr_paise > 0)) return 0;
  const single = await require('./plans').single();
  return single ? single.pricePaise : exam.price_inr_paise;
}

// "Open all practice sets for every exam": while on (the default), nobody has to pass Set N to
// start Set N+1 on any exam. Off: each exam's own "Open all practice sets" box decides.
async function allSetsOpen(){
  const row = await db.prepare("SELECT value FROM settings WHERE name = 'all_sets_open'").get();
  return row ? row.value === '1' : DEFAULTS.all_sets_open === '1';
}
async function setsOpen(exam){
  return !!exam.sets_unlocked || (await allSetsOpen());
}

async function chatEnabled(){ return (await getRaw()).chat_enabled === '1'; }
async function chatDailyLimit(){ return Number((await getRaw()).chat_daily_limit) || 20; }

// Where "new sign-up" alerts go: [] when switched off.
async function signupAlertRecipients(){
  const r = await getRaw();
  if(r.signup_alert_enabled !== '1') return [];
  if(r.signup_alert_email.trim()) return [r.signup_alert_email.trim()];
  // Every admin: the ADMIN_EMAILS host setting plus each account marked admin in the database.
  const all = [...require('./auth').adminEmailList(),
    ...(await db.prepare("SELECT email FROM users WHERE is_admin = 1 AND email IS NOT NULL AND email <> ''").all()).map(u => u.email)];
  const seen = new Set();
  return all.filter(e => { const k = e.trim().toLowerCase(); if(seen.has(k)) return false; seen.add(k); return true; });
}

module.exports = { chatEnabled, chatDailyLimit, signupAlertRecipients, allFree, pricePaise, allSetsOpen, setsOpen, getForAdmin, getPublic, validate, save, DEFAULTS };
