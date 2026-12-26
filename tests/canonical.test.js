// With PUBLIC_URL set, page visits on other hosts (www., the railway.app address) redirect to it; the API does not.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let srv;
test.before(async () => { srv = await startServer({ PUBLIC_URL: 'https://certbench.in' }); });
test.after(() => { if(srv) srv.stop(); });

function get(p, host, method = 'GET'){
  // fetch won't let us set Host, so use http directly.
  const http = require('node:http');
  const u = new URL(srv.base + p);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: host ? { Host: host } : {} }, res => {
      res.resume(); res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location }));
    });
    req.on('error', reject); req.end();
  });
}

test('www and railway.app page visits redirect to the main address, keeping the path', async () => {
  for(const host of ['www.certbench.in', 'certbench-production.up.railway.app']){
    const r = await get('/exam/aws?x=1', host);
    assert.equal(r.status, 301, host);
    assert.equal(r.location, 'https://certbench.in/exam/aws?x=1');
  }
});

test('the main address, local addresses, health checks and the API are served as usual', async () => {
  assert.equal((await get('/', 'certbench.in')).status, 200);
  assert.equal((await get('/')).status, 200, '127.0.0.1');
  assert.equal((await get('/api/health', 'healthcheck.railway.app')).status, 200);
  assert.equal((await get('/api/health', 'certbench-production.up.railway.app')).status, 200);
  assert.notEqual((await get('/api/auth/login', 'www.certbench.in', 'POST')).status, 301);
});
