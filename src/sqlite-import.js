// Copies every row of the old SQLite database into PostgreSQL, then proves the copy is exact.
//
// Used two ways:
//   1. On the cutover deploy: with SQLITE_IMPORT_PATH set (e.g. /app/data/certbench.db on Railway), the
//      server runs this once at start-up, BEFORE anything else touches the database, but only while the
//      Postgres database is still empty. If the copy doesn't match exactly, the server refuses to start.
//   2. By hand: node scripts/migrate-sqlite-to-postgres.js (see that file).
//
// - The SQLite file is never changed. It (and its -wal / -shm files, if any) is copied to a temporary
//   folder first and only the copy is opened, so even a file the old server left mid-write is read safely.
// - The Postgres database must already have the migrations applied and be EMPTY: the import refuses to
//   copy into a database that has any rows.
// - Ids are kept exactly as they are, so links, results and audit entries still match. Id counters are
//   moved past the highest copied id afterwards.
// - Everything is copied in one transaction: if anything fails, Postgres is left empty.
// - Then every table is compared row by row, every column (times, numbers, text, password hashes,
//   images). report.ok is true only if everything is identical.
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('pg');

// bigint -> number (ids, counts and ms timestamps all fit), for this connection only.
const PG_TYPES = { getTypeParser: (oid, format) => (oid === 20 ? (v => Number(v)) : require('pg').types.getTypeParser(oid, format)) };

// Parents before children, so foreign keys are satisfied as rows arrive.
const TABLES = [
  ['users', ['id']],
  ['exams', ['id']],
  ['questions', ['id']],
  ['otps', ['id']],
  ['pending_registrations', ['id']],
  ['attempts', ['id']],
  ['attempt_questions', ['attempt_id', 'question_id']],
  ['attempt_answers', ['id']],
  ['enrollments', ['id']],
  ['cart_orders', ['id']],
  ['cart_order_items', ['cart_order_id', 'exam_id']],
  ['settings', ['name']],
  ['admin_audit', ['id']],
  ['reviews', ['id']],
  ['about_photos', ['id']],
  ['visit_daily', ['day']],
  ['visit_seen', ['day', 'visitor_hash']],
  ['chat_usage', ['day', 'who']]
];
const BATCH = 500;


// SQLite stored times as text: 'YYYY-MM-DD HH:MM:SS' (UTC, from datetime('now')) or ISO ('...T...Z').
function parseSqliteTime(v, where){
  if(v === null || v === undefined) return null;
  const s = String(v).trim();
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z';
  const ms = Date.parse(iso);
  if(Number.isNaN(ms)) throw new Error(`${where}: "${s}" is not a time`);
  return new Date(ms);
}

// One value in a form both databases can be compared on.
function canon(v, type){
  if(v === null || v === undefined) return null;
  if(type === 'timestamp with time zone') return (v instanceof Date ? v : parseSqliteTime(v, 'compare')).getTime();
  if(type === 'bytea') return 'sha256:' + crypto.createHash('sha256').update(Buffer.from(v)).digest('hex') + ':' + Buffer.from(v).length;
  if(type === 'integer' || type === 'bigint' || type === 'double precision') return Number(v);
  return String(v);
}

function tableDigest(rows, cols){
  const h = crypto.createHash('sha256');
  for(const r of rows) h.update(JSON.stringify(cols.map(c => canon(r[c.name], c.type))) + '\n');
  return h.digest('hex');
}

function sortRows(rows, pk){
  const key = (r) => pk.map(k => r[k]);
  return rows.slice().sort((a, b) => {
    const ka = key(a), kb = key(b);
    for(let i = 0; i < ka.length; i++){
      if(ka[i] < kb[i]) return -1;
      if(ka[i] > kb[i]) return 1;
    }
    return 0;
  });
}

// A private copy of the SQLite database (plus its -wal / -shm files), so the original is never opened.
function privateCopy(sqlitePath){
  if(!fs.existsSync(sqlitePath)) throw new Error(`SQLite file not found: ${sqlitePath}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'certbench-import-'));
  const copy = path.join(dir, 'source.db');
  fs.copyFileSync(sqlitePath, copy);
  for(const ext of ['-wal', '-shm']) if(fs.existsSync(sqlitePath + ext)) fs.copyFileSync(sqlitePath + ext, copy + ext);
  return { copy, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// Is the Postgres database still empty (nothing copied or created yet)?
async function targetIsEmpty(databaseUrl){
  const pg = new Client({ connectionString: databaseUrl, types: PG_TYPES });
  await pg.connect();
  try{
    for(const [table] of TABLES){
      const r = await pg.query(`SELECT EXISTS (SELECT 1 FROM "${table}") AS any`);
      if(r.rows[0].any) return false;
    }
    return true;
  } finally { await pg.end(); }
}

async function importSqlite({ sqlitePath, databaseUrl, verifyOnly = false }){
  const { copy, cleanup } = privateCopy(sqlitePath);
  const lite = new DatabaseSync(copy);
  const pg = new Client({ connectionString: databaseUrl, types: PG_TYPES });
  await pg.connect();
  const report = { source: sqlitePath, verifyOnly, startedAt: new Date().toISOString(), tables: [], problems: [] };
  try{ return await run(report, lite, pg, verifyOnly); }
  finally{
    report.finishedAt = new Date().toISOString();
    report.ok = report.problems.length === 0;
    lite.close();
    await pg.end();
    cleanup();
  }
}

async function run(report, lite, pg, verifyOnly){

  const liteTables = new Set(lite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name));
  const columnsOf = async (table) => (await pg.query(
    'SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position', [table])).rows;

  // 1. Sanity checks before touching anything.
  const targetCols = {};
  for(const [table] of TABLES){
    targetCols[table] = await columnsOf(table);
    if(!targetCols[table].length) report.problems.push(`Postgres has no "${table}" table. Run: npx prisma migrate deploy`);
    if(!liteTables.has(table)) continue;
    const srcCols = lite.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name);
    const known = new Set(targetCols[table].map(c => c.name));
    const unknown = srcCols.filter(c => !known.has(c));
    if(unknown.length) report.problems.push(`${table}: SQLite has columns Postgres doesn't: ${unknown.join(', ')} (their data would be lost)`);
  }
  for(const t of liteTables){
    if(t !== 'sqlite_sequence' && !TABLES.some(([n]) => n === t)) report.problems.push(`SQLite table "${t}" is not part of the copy`);
  }
  const orphans = lite.prepare('PRAGMA foreign_key_check').all();
  if(orphans.length){
    const byTable = {};
    for(const o of orphans) byTable[o.table] = (byTable[o.table] || 0) + 1;
    report.problems.push('Rows pointing at rows that no longer exist (Postgres would refuse them): ' + JSON.stringify(byTable));
  }
  if(!verifyOnly){
    for(const [table] of TABLES){
      if(!targetCols[table].length) continue;
      const n = (await pg.query(`SELECT COUNT(*) AS n FROM "${table}"`)).rows[0].n;
      if(n > 0) report.problems.push(`Postgres table "${table}" already has ${n} row(s). Copy only into an empty, freshly migrated database.`);
    }
  }
  if(report.problems.length) return report;

  // 2. Copy, in one transaction.
  if(!verifyOnly){
    await pg.query('BEGIN');
    try{
      for(const [table] of TABLES){
        if(!liteTables.has(table)) continue;
        const srcCols = new Set(lite.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name));
        const cols = targetCols[table].filter(c => srcCols.has(c.name));
        const rows = lite.prepare(`SELECT * FROM "${table}"`).all();
        for(let i = 0; i < rows.length; i += BATCH){
          const chunk = rows.slice(i, i + BATCH);
          const params = [];
          const tuples = chunk.map(r => '(' + cols.map(c => {
            let v = r[c.name];
            if(v !== null && v !== undefined){
              if(c.type === 'timestamp with time zone') v = parseSqliteTime(v, `${table}.${c.name}`);
              else if(c.type === 'bytea') v = Buffer.from(v);
              else if(c.type === 'integer' || c.type === 'bigint') v = Number(v);
            }
            params.push(v === undefined ? null : v);
            return '$' + params.length;
          }).join(', ') + ')');
          await pg.query(`INSERT INTO "${table}" (${cols.map(c => `"${c.name}"`).join(', ')}) VALUES ${tuples.join(', ')}`, params);
        }
        // Move the id counter past the copied ids (tables with a numeric id only).
        if(cols.some(c => c.name === 'id') && (cols.find(c => c.name === 'id').type === 'integer')){
          await pg.query(`SELECT setval(pg_get_serial_sequence('"${table}"', 'id'), COALESCE((SELECT MAX(id) FROM "${table}"), 0) + 1, false)`);
        }
      }
      await pg.query('COMMIT');
    }catch(err){
      await pg.query('ROLLBACK');
      report.problems.push('Copy failed, nothing was written: ' + err.message);
      return report;
    }
  }

  // 3. Compare every table, row by row and column by column.
  for(const [table, pk] of TABLES){
    const cols = targetCols[table];
    const srcRows = liteTables.has(table) ? lite.prepare(`SELECT * FROM "${table}"`).all() : [];
    const dstRows = (await pg.query(`SELECT * FROM "${table}"`)).rows;
    const srcCols = liteTables.has(table) ? new Set(lite.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name)) : new Set();
    const compared = cols.filter(c => srcCols.has(c.name));
    const a = tableDigest(sortRows(srcRows, pk), compared);
    const b = tableDigest(sortRows(dstRows, pk), compared);
    const entry = { table, sqliteRows: srcRows.length, postgresRows: dstRows.length, identical: a === b && srcRows.length === dstRows.length };
    if(!entry.identical){
      // Point at the first row that differs, to make fixing it easy.
      const s = sortRows(srcRows, pk), d = sortRows(dstRows, pk);
      for(let i = 0; i < Math.max(s.length, d.length); i++){
        const x = s[i] && JSON.stringify(compared.map(c => canon(s[i][c.name], c.type)));
        const y = d[i] && JSON.stringify(compared.map(c => canon(d[i][c.name], c.type)));
        if(x !== y){ entry.firstDifference = { key: pk.map(k => (s[i] || d[i])[k]), sqlite: x || null, postgres: y || null }; break; }
      }
      report.problems.push(`${table}: the copy does not match (see firstDifference)`);
    }
    report.tables.push(entry);
  }

  // A few numbers worth eyeballing next to the live admin panel.
  const q = async (sql) => (await pg.query(sql)).rows[0];
  report.summary = {
    users: (await q('SELECT COUNT(*) AS n FROM users')).n,
    admins: (await q('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1')).n,
    exams: (await q('SELECT COUNT(*) AS n FROM exams')).n,
    activeQuestions: (await q('SELECT COUNT(*) AS n FROM questions WHERE active = 1')).n,
    finishedAttempts: (await q('SELECT COUNT(*) AS n FROM attempts WHERE finished_at IS NOT NULL')).n,
    paidEnrollments: (await q("SELECT COUNT(*) AS n FROM enrollments WHERE status = 'paid'")).n,
    revenuePaise: (await q("SELECT COALESCE(SUM(amount_paise), 0)::bigint AS n FROM enrollments WHERE status = 'paid' AND amount_paise > 0")).n
  };
  return report;
}

module.exports = { importSqlite, targetIsEmpty, TABLES };
