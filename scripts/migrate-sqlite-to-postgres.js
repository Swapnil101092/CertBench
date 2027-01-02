// Copies the old SQLite database into PostgreSQL and checks the copy is exact (src/sqlite-import.js).
//
//   SQLITE_PATH=/path/to/certbench.db DATABASE_URL=postgresql://... node scripts/migrate-sqlite-to-postgres.js
//   ... node scripts/migrate-sqlite-to-postgres.js --verify-only     (compare again, copy nothing)
//
// The SQLite file is never changed. The Postgres database must be freshly migrated
// (npx prisma migrate deploy) and empty. Prints a JSON report; exit code 0 = every table identical.
require('dotenv').config();
const { importSqlite } = require('../src/sqlite-import');

const sqlitePath = process.env.SQLITE_PATH;
const databaseUrl = process.env.DATABASE_URL;
if(!sqlitePath || !databaseUrl){
  console.error('Set SQLITE_PATH (the SQLite file) and DATABASE_URL (the target Postgres database).');
  process.exit(2);
}

importSqlite({ sqlitePath, databaseUrl, verifyOnly: process.argv.includes('--verify-only') })
  .then(report => {
    console.log(JSON.stringify(report, null, 2));
    console.log(report.ok ? '\nOK: every table matches exactly.' : `\nNOT OK: ${report.problems.length} problem(s), listed above.`);
    process.exit(report.ok ? 0 : 1);
  })
  .catch(err => { console.error(err); process.exit(1); });
