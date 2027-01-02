// The one-time move from SQLite: every row is copied with the same ids, the copy is checked column by
// column, the SQLite file is never changed, and the import refuses to write into a database with data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { Client } = require('pg');
const bcrypt = require('bcryptjs');
const { adminUrl, dbUrl } = require('./db-urls');
const { importSqlite, targetIsEmpty } = require('../src/sqlite-import');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'certbench-import-test-'));
const sqlitePath = path.join(dir, 'old.db');
const dbName = 'certbench_t_import_' + process.pid;
const url = dbUrl(dbName);
const hash = bcrypt.hashSync('Old@Pass1', 4);
const image = crypto.randomBytes(3000);

async function admin(sql){ const c = new Client({ connectionString: adminUrl() }); await c.connect(); try{ return await c.query(sql); } finally { await c.end(); } }
async function q(sql, params){ const c = new Client({ connectionString: url }); await c.connect(); try{ return (await c.query(sql, params)).rows; } finally { await c.end(); } }
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

test.before(async () => {
  const d = new DatabaseSync(sqlitePath);
  d.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'sqlite-schema.sql'), 'utf8'));
  d.prepare("INSERT INTO users (id, name, email, mobile, username, password_hash, created_at, is_admin, last_seen_at, account_type) VALUES (7, 'Rāhul O''Brien नमस्ते', 'r@example.com', '9876543210', 'rahul', ?, '2026-10-02 12:46:58', 1, '2026-12-30 08:00:01', 'student')").run(hash);
  d.prepare("INSERT INTO users (id, name, email, mobile, username, password_hash) VALUES (9, 'Second', 's@example.com', '9876543211', 'second', 'x')").run();
  d.prepare("INSERT INTO exams (id, slug, name, description, duration_minutes, pass_pct, price_inr_paise, sections, marking) VALUES (3, 'viteee', 'VITEEE', 'd', 120, 50, 49900, '[]', '{\"correct\":4,\"wrong\":-1,\"unanswered\":0}')").run();
  d.prepare("INSERT INTO questions (id, exam_id, set_number, seq, text, option_a, option_b, option_c, option_d, correct_index, image_mime, image_data, explanation) VALUES (40, 3, 1, 1, 'Q?', 'a', 'b', 'c', 'd', 2, 'image/png', ?, NULL)").run(image);
  d.prepare("INSERT INTO attempts (id, user_id, exam_id, set_number, started_at, finished_at, correct_count, total_count, score_pct, passed, marks, max_marks) VALUES (11, 7, 3, 1, '2026-12-01 10:00:00', '2026-12-01 11:00:00', 1, 1, 100, 1, 4, 4)").run();
  d.prepare('INSERT INTO attempt_questions (attempt_id, question_id) VALUES (11, 40)').run();
  d.prepare('INSERT INTO attempt_answers (attempt_id, question_id, selected_index, is_correct) VALUES (11, 40, 2, 1)').run();
  d.prepare("INSERT INTO otps (user_id, purpose, code_hash, expires_at) VALUES (7, 'password_reset', 'h', '2026-12-01T10:10:00.000Z')").run();
  d.prepare("INSERT INTO pending_registrations (id, name, email, mobile, username, password_hash, email_code_hash, last_email_sent_at, last_mobile_sent_at, expires_at) VALUES ('p'||hex(randomblob(12)), 'n', 'e', 'm', 'u', 'h', 'c', 1798900000000, 1798900000000, 1798900600000)").run();
  d.prepare("INSERT INTO settings (name, value) VALUES ('all_free', '1'), ('initial_seed_done', '2026-10-02 12:00:00')").run();
  d.close();
  await admin(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin(`CREATE DATABASE "${dbName}"`);
  execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], { cwd: path.join(__dirname, '..'), env: { ...process.env, DATABASE_URL: url }, stdio: 'ignore' });
});
test.after(async () => {
  await admin(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('import: every row copied with the same ids and values, and the SQLite file is unchanged', async () => {
  const before = sha(sqlitePath);
  assert.equal(await targetIsEmpty(url), true);
  const report = await importSqlite({ sqlitePath, databaseUrl: url });
  assert.deepEqual(report.problems, []);
  assert.equal(report.ok, true);
  assert.ok(report.tables.every(t => t.identical));
  assert.equal(sha(sqlitePath), before, 'the SQLite file was not changed');

  const [u] = await q('SELECT * FROM users WHERE id = 7');
  assert.equal(u.name, 'Rāhul O\'Brien नमस्ते');
  assert.ok(bcrypt.compareSync('Old@Pass1', u.password_hash), 'the old password still works');
  assert.equal(u.created_at.toISOString(), '2026-10-02T12:46:58.000Z');
  const [qq] = await q('SELECT image_data FROM questions WHERE id = 40');
  assert.ok(Buffer.from(qq.image_data).equals(image));
  const [a] = await q('SELECT * FROM attempts WHERE id = 11');
  assert.equal(a.score_pct, 100);
  assert.equal(a.finished_at.toISOString(), '2026-12-01T11:00:00.000Z');
  const [o] = await q('SELECT expires_at FROM otps');
  assert.equal(o.expires_at.toISOString(), '2026-12-01T10:10:00.000Z');
  // New rows continue after the copied ids.
  const [n] = await q("INSERT INTO users (name, email, mobile, username, password_hash) VALUES ('n', 'n@example.com', '1', 'n', 'x') RETURNING id");
  assert.equal(n.id, 10);
});

test('import: refuses to copy into a database that already has data', async () => {
  const report = await importSqlite({ sqlitePath, databaseUrl: url });
  assert.equal(report.ok, false);
  assert.ok(report.problems.some(p => /already has/.test(p)));
});

test('verify-only: a changed value is reported', async () => {
  await q("DELETE FROM users WHERE username = 'n'");
  assert.equal((await importSqlite({ sqlitePath, databaseUrl: url, verifyOnly: true })).ok, true);
  await q("UPDATE attempts SET score_pct = 99 WHERE id = 11");
  const report = await importSqlite({ sqlitePath, databaseUrl: url, verifyOnly: true });
  assert.equal(report.ok, false);
  const t = report.tables.find(x => x.table === 'attempts');
  assert.equal(t.identical, false);
  assert.deepEqual(t.firstDifference.key, [11]);
});
