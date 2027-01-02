// Shared links get a link preview (Open Graph tags) in the page itself, since WhatsApp, LinkedIn and X
// don't run JavaScript: the home page gets the site preview, /exam/<slug> one that names the exam.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let srv;
test.before(async () => { srv = await startServer(); });
test.after(() => { if(srv) srv.stop(); });

async function page(p){
  const res = await fetch(srv.base + p, { redirect: 'manual' });
  return { status: res.status, location: res.headers.get('location'), html: await res.text(), type: res.headers.get('content-type') };
}
function meta(html, prop){
  const m = new RegExp(`<meta (?:property|name)="${prop}" content="([^"]*)">`).exec(html);
  return m && m[1];
}

test('home page carries the site-wide link preview', async () => {
  for(const p of ['/', '/index.html', '/some/other/page']){
    const r = await page(p);
    assert.equal(r.status, 200, p);
    assert.match(r.type, /text\/html/);
    assert.match(meta(r.html, 'og:title'), /CertBench/);
    assert.equal(meta(r.html, 'og:image'), srv.base + '/og-image.jpg');
    assert.equal(meta(r.html, 'og:url'), srv.base + '/');
    assert.equal(meta(r.html, 'twitter:card'), 'summary_large_image');
    assert.match(r.html, /<script src="\/app.js"><\/script>/, 'still the app');
  }
  const img = await fetch(srv.base + '/og-image.jpg');
  assert.equal(img.status, 200);
  assert.match(img.headers.get('content-type'), /image\/jpeg/);
  assert.ok(Number(img.headers.get('content-length')) < 300 * 1024, 'small enough for WhatsApp previews');
});

test('/exam/<slug> names the exam in its preview and title', async () => {
  const r = await page('/exam/aws');
  assert.equal(r.status, 200);
  assert.match(meta(r.html, 'og:title'), /^Free AWS .+ mock test — CertBench$/);
  assert.match(r.html, /<title>Free AWS .+ mock test — CertBench<\/title>/);
  assert.match(meta(r.html, 'og:description'), /Take a timed practice set free/);
  assert.equal(meta(r.html, 'og:url'), srv.base + '/exam/aws');

  const v = await page('/exam/viteee');
  assert.match(meta(v.html, 'og:title'), /^Free VITEEE.* mock test — CertBench$/);
});

test('exam names are escaped, and unknown or hidden exams go to the home page', async () => {
  await srv.sql(`UPDATE exams SET name = 'K8s <b>"Pro"</b> & co' WHERE slug = 'k8s'`);
  const r = await page('/exam/k8s');
  assert.match(meta(r.html, 'og:title'), /^Free K8s &lt;b&gt;&quot;Pro&quot;&lt;\/b&gt; &amp; co mock test/);
  assert.doesNotMatch(r.html, /<b>"Pro"/);

  assert.equal((await page('/exam/no-such-exam')).location, '/');
  await srv.sql(`UPDATE exams SET active = 0 WHERE slug = 'gcp'`);
  assert.equal((await page('/exam/gcp')).location, '/');
  assert.equal((await page('/exam/%3Cscript%3E')).location, '/');
});

test('PUBLIC_URL is not needed, but a forwarded https host is used for links', async () => {
  const res = await fetch(srv.base + '/exam/aws', { headers: { 'x-forwarded-proto': 'https' } });
  const html = await res.text();
  assert.match(meta(html, 'og:url'), /^https:\/\/127\.0\.0\.1:\d+\/exam\/aws$/);
});
