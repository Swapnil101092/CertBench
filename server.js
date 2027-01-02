require('dotenv').config();
require('./src/async-errors');   // async route handlers: failures reach the error handler below
const path = require('path');
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');

const authRoutes = require('./src/routes/auth');
const examRoutes = require('./src/routes/exams');
const paymentRoutes = require('./src/routes/payments');
const adminRoutes = require('./src/routes/admin');
const settingsRoutes = require('./src/routes/settings');
const reviewRoutes = require('./src/routes/reviews');
const visitRoutes = require('./src/routes/visits');
const chatRoutes = require('./src/routes/chat');
const Share = require('./src/share');
const { canonicalRedirect } = require('./src/canonical');

const app = express();
app.set('trust proxy', 1);

app.disable('x-powered-by');
app.use(canonicalRedirect());

// Security headers on every response.
// The CSP allows only this site's own files, plus Razorpay Checkout (its script and payment window).
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://*.razorpay.com",
  "frame-src https://*.razorpay.com",
  "connect-src 'self' https://*.razorpay.com",
  "img-src 'self' data: blob: https:",       // blob: = admin image uploads, previewed and resized in the browser
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Frame-Options': 'DENY',                  // older browsers: never show the site inside another site's frame
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
  });
  if(req.secure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

// The site and its API share one origin, so browsers need no CORS. Other origins are allowed only
// when listed in CORS_ORIGINS (comma-separated), e.g. for a separate frontend.
const corsOrigins = String(process.env.CORS_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
if(corsOrigins.length) app.use(cors({ origin: corsOrigins }));
// Admin requests may carry a CSV of questions or an About Us photo, so they get a larger limit. This must come BEFORE
// the general parser (which then skips bodies that are already parsed).
app.use('/api/admin', express.json({ limit: '3mb' }));
// Razorpay's webhook is signed over the exact bytes sent, so it gets the raw body (never parsed).
app.post('/api/payments/webhook', express.raw({ type: () => true, limit: '1mb' }), require('./src/routes/webhook').webhook);
app.use(express.json({ limit: '100kb' }));

// Basic abuse protection on auth endpoints (login/OTP brute force, spam registration).
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  // Only the state-changing / credential endpoints (register, login, OTP, password
  // reset) are limited. The session check (GET /api/auth/me) runs on every page load
  // for logged-in users and needs a valid token, so it must not count toward the limit
  // -- otherwise many people refreshing from one shared IP could lock each other out.
  skip: (req) => req.method === 'GET'
});
app.use('/api/auth', authLimiter);

app.use('/api/auth', authRoutes);
app.use('/api/exams', examRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/visits', visitRoutes);
app.use('/api/chat', chatRoutes);

app.get('/api/health', (req, res) => res.json({ ok: true }));

// Serve the frontend. The home page and shared exam links (/exam/<slug>) are sent with link-preview
// tags filled in, so WhatsApp, LinkedIn and X show a proper card.
function sendIndex(req, res, exam){
  res.type('html').set('Cache-Control', 'no-cache').send(Share.renderIndex(req, exam));
}
app.get(['/', '/index.html'], (req, res) => sendIndex(req, res, null));
app.get('/exam/:slug', async (req, res) => {
  const exam = await Share.findExam(req.params.slug);
  if(!exam) return res.redirect(302, '/');
  sendIndex(req, res, exam);
});
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
// The admin panel is its own page (public/admin.html). The page itself is just a shell:
// everything it shows comes from /api/admin, which requires an admin login.
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('*', (req, res, next) => {
  if(req.path.startsWith('/api/')) return next();
  sendIndex(req, res, null);
});

// Central error handler — avoid leaking stack traces to clients.
app.use((err, req, res, next) => {
  if(err && err.status && err.status >= 400 && err.status < 500){
    // Client mistakes (bad JSON, upload too large): say so plainly instead of a vague 500.
    const message = err.type === 'entity.too.large' ? 'That request is too large.' : 'That request could not be understood.';
    return res.status(err.status).json({ error: message });
  }
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

// First start on an empty database (e.g. a fresh deploy on Railway/Render): load the built-in exams
// automatically, so hosts without a shell still get questions. Each built-in exam is offered only
// ONCE per database: the slugs already offered are saved, so if you later delete a certificate in
// the admin panel it stays deleted, while built-in exams added in a later release still appear on
// the next start.
// Cutover from SQLite: with SQLITE_IMPORT_PATH set, the first start on an empty Postgres database copies
// every row of the old SQLite file across and checks the copy is exact, before anything else runs.
// The SQLite file is never changed. Once Postgres has data this does nothing (it runs only once).
async function importFromSqlite(){
  const source = process.env.SQLITE_IMPORT_PATH;
  if(!source) return;
  const { importSqlite, targetIsEmpty } = require('./src/sqlite-import');
  if(!(await targetIsEmpty(process.env.DATABASE_URL))){
    console.log('[IMPORT] Postgres already has data, so the SQLite import is skipped (it runs once). SQLITE_IMPORT_PATH can be removed.');
    return;
  }
  console.log(`[IMPORT] Copying ${source} into Postgres...`);
  const report = await importSqlite({ sqlitePath: source, databaseUrl: process.env.DATABASE_URL });
  console.log('[IMPORT] ' + JSON.stringify({ ok: report.ok, tables: report.tables.map(t => `${t.table}:${t.postgresRows}${t.identical ? '' : ' MISMATCH'}`).join(' '), summary: report.summary }));
  if(!report.ok){
    // Refuse to start rather than run on a partial or wrong copy. The SQLite file is untouched.
    throw new Error('SQLite import failed: ' + report.problems.join(' | '));
  }
  console.log('[IMPORT] Done: every table matches the SQLite file exactly.');
}

async function seedBuiltInExams(){
  const db = require('./src/db');
  const { seed, BANKS, ORIGINAL_SLUGS } = require('./src/seed');
  const getSetting = (name) => db.prepare('SELECT value FROM settings WHERE name = ?').get(name);
  const allSlugs = BANKS.map(b => b.slug);
  let offered;
  if(!(await getSetting('initial_seed_done'))){
    const examCount = (await db.prepare('SELECT COUNT(*) AS n FROM exams').get()).n;
    if(examCount === 0){
      console.log('[SETUP] Empty database: loading the built-in exams (first start only)...');
      await seed();
    }
    offered = allSlugs;
  } else {
    // Databases seeded before this list existed were offered the original six exams only.
    const saved = await getSetting('builtin_exams_offered');
    offered = saved ? JSON.parse(saved.value) : ORIGINAL_SLUGS;
    const fresh = allSlugs.filter(slug => !offered.includes(slug));
    if(fresh.length){
      console.log(`[SETUP] Loading ${fresh.length} new built-in exam(s)...`);
      await seed({ only: fresh });
      offered = offered.concat(fresh);
    }
  }
  await db.prepare('INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value')
    .run('builtin_exams_offered', JSON.stringify(offered));
  await db.prepare("INSERT INTO settings (name, value) VALUES ('initial_seed_done', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) ON CONFLICT DO NOTHING").run();
}

// Built-in answer explanations reach questions seeded before they existed.
async function fillExplanations(){
  const n = await require('./src/explanations').backfill();
  if(n) console.log(`[SETUP] Added built-in explanations to ${n} question(s).`);
}

const PORT = process.env.PORT || 3000;
async function start(){
  await importFromSqlite();
  await seedBuiltInExams();
  await fillExplanations();
  app.listen(PORT, () => {
    console.log(`CertBench server listening on port ${PORT}`);
    // Say plainly whether ADMIN_EMAILS is doing anything, so a missing email setup is easy to spot in the host's logs.
    const { adminEmailList, adminEmailsActive } = require('./src/auth');
    const admins = adminEmailList();
    if(admins.length && adminEmailsActive()){
      console.log(`[ADMIN] Admin panel access via ADMIN_EMAILS is ON for: ${admins.join(', ')}`);
    } else if(admins.length){
      console.warn('[ADMIN] ADMIN_EMAILS is set but IGNORED: email sending is not configured (BREVO_API_KEY + EMAIL_FROM_ADDRESS, or EMAIL_USER / EMAIL_PASS).');
      console.warn('[ADMIN] Without real email, sign-up codes are shown on screen, so anyone could register with that address.');
      console.warn('[ADMIN] Configure email, or use `npm run make-admin -- <username>` from a shell on the server.');
    }
    const payments = require('./src/payments');
    if(payments.isConfigured() && !process.env.RAZORPAY_WEBHOOK_SECRET) console.warn('[PAYMENTS] RAZORPAY_WEBHOOK_SECRET is not set: payments are only confirmed when the browser reports back. Set up the Razorpay webhook (see README).');
    if(!payments.isConfigured()){
      if(payments.devPaymentsAllowed()) console.warn('[PAYMENTS] Razorpay keys are not set: paid exams unlock for free (dev checkout). Never run a live site like this.');
      else console.error('[PAYMENTS] Razorpay keys are not set: paid exams cannot be bought until RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are added.');
    }
    if(require('./src/chat').aiConfigured()) console.log('[CHAT] Chat helper answers with AI (' + require('./src/chat').MODEL + ').');
    else console.log('[CHAT] ANTHROPIC_API_KEY is not set: the chat helper answers from the free FAQ only.');
    // Mobile numbers are verified by SMS at sign-up only when SMS is set up.
    if(require('./src/sms').isConfigured()) console.log('[SMS] Mobile verification at sign-up is ON (Brevo SMS, sender ' + process.env.SMS_SENDER + ').');
    else console.warn('[SMS] SMS_SENDER is not set: sign-up verifies the email only, not the mobile number.');
  });
}

start().catch(err => {
  console.error('[SETUP] Could not start:', err);
  process.exit(1);
});
