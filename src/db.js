// Database access (PostgreSQL through Prisma).
//
// The tables are defined in prisma/schema.prisma and created by the migrations in prisma/migrations
// (`npx prisma migrate deploy`), never from code.
//
// Most of the app talks to the database with plain SQL through a small helper that keeps the style the
// app used with SQLite, except that every call now returns a promise:
//
//   const row  = await db.prepare('SELECT * FROM users WHERE id = ?').get(id);
//   const rows = await db.prepare('SELECT ...').all(a, b);
//   const info = await db.prepare('INSERT ... RETURNING id').run(...);  // info.lastInsertRowid, info.changes
//   await db.transaction(async () => { ...queries... })();
//
// `?` placeholders are turned into Postgres' $1, $2, ... Queries inside db.transaction() run in that
// transaction automatically. Rows come back in the shapes the app has always used: counts as plain
// numbers, times as 'YYYY-MM-DD HH:MM:SS' (UTC) text, and binary columns as Buffers.
// New code can also use the Prisma client itself: db.client() (the current transaction's, if any) or db.prisma.
require('dotenv').config();
const { AsyncLocalStorage } = require('node:async_hooks');
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');

// Connected on first use, so modules can be loaded (e.g. by unit tests) without a database.
let prismaClient = null;
function getPrisma(){
  if(!prismaClient){
    const url = process.env.DATABASE_URL;
    if(!url) throw new Error('DATABASE_URL is not set. Point it at a PostgreSQL database (see README), e.g. postgresql://user:pass@localhost:5432/certbench');
    prismaClient = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: Number(process.env.DB_POOL_SIZE) || 10 }) });
  }
  return prismaClient;
}

// The transaction the current request is inside (if any).
const txStore = new AsyncLocalStorage();
function client(){ return txStore.getStore() || getPrisma(); }

// Turns `?` placeholders into $1, $2, ... (skipping any inside quoted text).
const sqlCache = new Map();
function toPg(sql){
  let out = sqlCache.get(sql);
  if(out !== undefined) return out;
  let n = 0, quote = null;
  out = '';
  for(const ch of sql){
    if(quote){ if(ch === quote) quote = null; out += ch; continue; }
    if(ch === "'" || ch === '"'){ quote = ch; out += ch; continue; }
    out += ch === '?' ? '$' + (++n) : ch;
  }
  sqlCache.set(sql, out);
  return out;
}

function pad(n){ return String(n).padStart(2, '0'); }
// Same text format SQLite's datetime('now') produced, which the site and the admin panel expect.
function formatTime(d){
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
// Reads a time from the database (the text above, or ISO) as milliseconds since 1970.
function parseTime(s){
  if(s instanceof Date) return s.getTime();
  const t = String(s);
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : t.replace(' ', 'T') + 'Z');
}
function fromDb(v){
  if(v === null || v === undefined) return v;
  if(typeof v === 'bigint') return Number(v);
  if(v instanceof Date) return formatTime(v);
  if(v instanceof Uint8Array) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if(typeof v === 'object' && typeof v.toNumber === 'function') return v.toNumber();   // numeric (Decimal)
  return v;
}
function normalizeRow(row){
  const out = {};
  for(const k of Object.keys(row)) out[k] = fromDb(row[k]);
  return out;
}
function toDb(v){
  if(v === undefined) return null;
  // Binary values inside an array (e.g. unnest(?::bytea[])) go as Postgres hex text: '\x89504e...'.
  if(Array.isArray(v)) return v.map(x => (Buffer.isBuffer(x) || x instanceof Uint8Array) ? '\\x' + Buffer.from(x).toString('hex') : toDb(x));
  if(typeof v === 'boolean') return v ? 1 : 0;
  if(typeof v === 'bigint') return Number(v);
  return v;
}

async function all(sql, params){
  const rows = await client().$queryRawUnsafe(toPg(sql), ...params.map(toDb));
  return rows.map(normalizeRow);
}

function prepare(sql){
  const returns = /\bRETURNING\b/i.test(sql);
  return {
    all: (...params) => all(sql, params),
    get: async (...params) => (await all(sql, params))[0],
    // { changes, lastInsertRowid }. lastInsertRowid needs `RETURNING id` in the INSERT.
    run: async (...params) => {
      if(returns){
        const rows = await all(sql, params);
        return { changes: rows.length, lastInsertRowid: rows[0] ? rows[0].id : undefined, rows };
      }
      const changes = await client().$executeRawUnsafe(toPg(sql), ...params.map(toDb));
      return { changes: Number(changes) };
    }
  };
}

// db.transaction(async (...args) => { ... })(...args): everything inside commits together or not at all.
function transaction(fn){
  return function(...args){
    if(txStore.getStore()) return fn(...args);            // already inside one: just join it
    return getPrisma().$transaction(tx => txStore.run(tx, () => fn(...args)), { maxWait: 10000, timeout: 30000 });
  };
}

// A usable id from the URL: a whole number that fits the database's id columns.
function validId(n){ return Number.isInteger(n) && n > 0 && n <= 2147483647; }

async function exec(sql){ await client().$executeRawUnsafe(sql); }

module.exports = {
  prepare, exec, transaction, client, formatTime, parseTime, validId,
  get prisma(){ return getPrisma(); },
  disconnect: () => (prismaClient ? prismaClient.$disconnect() : Promise.resolve())
};
