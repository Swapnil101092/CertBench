// Where the tests' PostgreSQL server is. Set TEST_DATABASE_URL to any database on it that the test user
// can connect to (the user needs permission to create databases), e.g.
//   TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres npm test
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://postgres@127.0.0.1:5432/postgres';
const TEMPLATE = 'certbench_test_template';

function dbUrl(name){
  const u = new URL(TEST_DATABASE_URL);
  u.pathname = '/' + name;
  return u.toString();
}
function adminUrl(){ return TEST_DATABASE_URL; }

module.exports = { TEST_DATABASE_URL, TEMPLATE, dbUrl, adminUrl };
