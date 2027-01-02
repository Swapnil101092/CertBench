// Starts a throw-away CertBench server on its own temporary PostgreSQL database and gives tests a tiny
// API client. Each server gets a fresh copy of the template database that tests/setup-db.js prepares
// (all migrations applied and the built-in exams loaded), so starting one takes well under a second.
const { spawn } = require('node:child_process');
const { Client, types } = require('pg');
// Counts (bigint) and averages (numeric) as plain numbers, as the app's own database layer returns them.
types.setTypeParser(20, v => Number(v));
types.setTypeParser(1700, v => Number(v));
const { adminUrl, dbUrl, TEMPLATE } = require('./db-urls');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function startServer(extraEnv = {}){
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'certbench-test-'));
  const port = 4100 + Math.floor(Math.random() * 800);
  const dbName = 'certbench_t_' + process.pid + '_' + Math.random().toString(36).slice(2, 10);
  await adminQuery(`CREATE DATABASE "${dbName}" TEMPLATE "${TEMPLATE}"`);
  const env = {
    ...process.env,
    PORT: String(port),
    DATABASE_URL: dbUrl(dbName),
    DB_POOL_SIZE: '3',
    JWT_SECRET: 'test-secret-' + Math.random(),
    // No email / SMS provider: the API hands back the codes so sign-up and password reset can be tested.
    EMAIL_USER: '', EMAIL_PASS: '', BREVO_API_KEY: '', ADMIN_EMAILS: '',
    ...extraEnv
  };
  let proc, log = '';
  const base = `http://127.0.0.1:${port}`;
  async function launch(){
    proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout.on('data', d => { log += d; });
    proc.stderr.on('data', d => { log += d; });
    let died = false; proc.once('exit', () => { died = true; });
    for(let i = 0; i < 100; i++){
      if(died) throw new Error('Server did not start:\n' + log);
      try{ const r = await fetch(base + '/api/health'); if(r.ok) break; }catch(e){}
      await new Promise(r => setTimeout(r, 100));
      if(i === 99) throw new Error('Server did not start:\n' + log);
    }
  }
  await launch();
  // Stop and start the server again on the same database (e.g. to test what happens on the next deploy).
  async function restart(){
    const exited = new Promise(r => proc.once('exit', r));
    proc.kill(); await exited;
    await launch();
  }
  let ip = 0;
  async function api(p, { method = 'GET', body, token, raw } = {}){
    const headers = { 'content-type': 'application/json', 'x-forwarded-for': `10.0.${Math.floor(++ip / 250)}.${ip % 250}` };
    if(token) headers.authorization = 'Bearer ' + token;
    const res = await fetch(base + '/api' + p, { method, headers, body: raw !== undefined ? raw : (body === undefined ? undefined : JSON.stringify(body)) });
    let data = null; try{ data = await res.json(); }catch(e){}
    return { status: res.status, data };
  }
  async function stop(){
    const exited = new Promise(r => proc.once('exit', r));
    proc.kill(); await exited;
    fs.rmSync(dir, { recursive: true, force: true });
    await adminQuery(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => {});
  }
  // Run a SQL statement directly against the test database (e.g. to create pre-existing "legacy" rows).
  // `?` placeholders work as in the app. Resolves to { changes, lastInsertRowid (with RETURNING id), rows }.
  async function sql(statement, ...params){
    const c = new Client({ connectionString: env.DATABASE_URL });
    await c.connect();
    try{
      let n = 0;
      const r = await c.query(statement.replace(/\?/g, () => '$' + (++n)), params);
      return { changes: r.rowCount, lastInsertRowid: r.rows[0] && r.rows[0].id, rows: r.rows };
    } finally { await c.end(); }
  }
  // The app's style for reading the test database: (await srv.db().prepare(sql).get(...params)).
  function db(){
    return { prepare: (statement) => ({
      get: async (...p) => (await query(statement, ...p))[0],
      all: (...p) => query(statement, ...p),
      run: (...p) => sql(statement, ...p)
    }) };
  }
  // Rows of a query, e.g. (await srv.query('SELECT id FROM exams WHERE slug = ?', 'aws'))[0].id
  async function query(statement, ...params){ return (await sql(statement, ...params)).rows; }
  // Sign up the way the website does: send the details, then confirm the email + mobile codes
  // (with no email / SMS provider configured, the server hands the codes back for testing).
  async function signUp(body){
    const r = await api('/auth/register', { method: 'POST', body });
    if(r.status !== 201) return r;
    return api('/auth/register/verify', { method: 'POST', body: { registrationId: r.data.registrationId, emailCode: r.data.devEmailOtp, mobileCode: r.data.devMobileOtp } });
  }
  return { api, signUp, stop, restart, base, sql, query, db, databaseUrl: env.DATABASE_URL, jwtSecret: env.JWT_SECRET, log: () => log };
}

async function adminQuery(statement){
  const c = new Client({ connectionString: adminUrl() });
  await c.connect();
  try{ return await c.query(statement); } finally { await c.end(); }
}

let n = 0;
// A valid registration payload; every call gets a unique username / email / mobile.
function validUser(over = {}){
  n++;
  const tag = 'abcdefghijklmnopqrstuvwxyz'[n % 26] + 'abcdefghijklmnopqrstuvwxyz'[Math.floor(n / 26) % 26];
  return {
    name: 'Test User',
    email: `tester.${tag}${Date.now() % 100000}@example.com`,
    mobile: '9' + String(800000000 + n * 7919 + Math.floor(Math.random() * 1000)).slice(0, 9),
    username: 'tester_' + tag,
    password: 'Secret@123',
    ...over
  };
}

module.exports = { startServer, validUser };
