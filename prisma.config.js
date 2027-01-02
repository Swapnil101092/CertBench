// Prisma CLI settings (migrations, schema location, database address).
require('dotenv').config({ quiet: true });
const { defineConfig } = require('prisma/config');

module.exports = defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // Read directly (not env()) so `prisma generate` also works where no database is set, e.g. at build time.
  datasource: { url: process.env.DATABASE_URL }
});
