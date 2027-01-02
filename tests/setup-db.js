// Prepares the template database every test server is copied from: a fresh database, all Prisma
// migrations applied, then one start of the real server so the built-in exams and explanations load.
// `npm test` runs this first.
const { execFileSync, spawn } = require('node:child_process');
const path = require('node:path');
const { Client } = require('pg');
const { adminUrl, dbUrl, TEMPLATE } = require('./db-urls');

const root = path.join(__dirname, '..');

async function admin(sql){
  const c = new Client({ connectionString: adminUrl() });
  await c.connect();
  try{ return await c.query(sql); } finally { await c.end(); }
}

(async () => {
  // Leftovers from runs that were stopped half-way.
  const old = await admin("SELECT datname FROM pg_database WHERE datname LIKE 'certbench_t\\_%'");
  for(const r of old.rows) await admin(`DROP DATABASE IF EXISTS "${r.datname}" WITH (FORCE)`);
  await admin(`DROP DATABASE IF EXISTS "${TEMPLATE}" WITH (FORCE)`);
  await admin(`CREATE DATABASE "${TEMPLATE}"`);

  const env = { ...process.env, DATABASE_URL: dbUrl(TEMPLATE) };
  execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'] });

  const port = String(4900 + Math.floor(Math.random() * 90));
  const proc = spawn(process.execPath, ['server.js'], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, PORT: port, JWT_SECRET: 'template-setup', EMAIL_USER: '', EMAIL_PASS: '', BREVO_API_KEY: '', ADMIN_EMAILS: '' }
  });
  let log = '';
  proc.stdout.on('data', d => { log += d; }); proc.stderr.on('data', d => { log += d; });
  let died = false; proc.once('exit', () => { died = true; });
  for(let i = 0; ; i++){
    try{ const r = await fetch(`http://127.0.0.1:${port}/api/health`); if(r.ok) break; }catch(e){}
    if(died || i > 600) throw new Error('Server did not start:\n' + log);
    await new Promise(r => setTimeout(r, 100));
  }
  const exited = new Promise(r => proc.once('exit', r));
  proc.kill(); await exited;
  console.log('[test setup] template database ready');
})().catch(err => { console.error(err); process.exit(1); });
