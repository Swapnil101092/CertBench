// Browser test: the results page has a "Share your score" card (WhatsApp, LinkedIn, X, copy link), and
// opening a shared /exam/<slug> link takes a signed-in visitor straight to that exam's practice sets.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { startServer, validUser } = require('../helpers');

let srv, browser;
test.before(async () => {
  srv = await startServer();
  srv.sql("UPDATE exams SET price_inr_paise = 0 WHERE slug IN ('aws', 'viteee')");
  const candidates = [process.env.CHROMIUM_PATH, '/opt/pw-browsers/chromium-1194/chrome-linux/chrome'].filter(Boolean);
  const executablePath = candidates.find(p => fs.existsSync(p));
  browser = await chromium.launch(executablePath ? { executablePath } : {});
});
test.after(async () => { if(browser) await browser.close(); if(srv) srv.stop(); });

async function tokenFor(accountType){
  const u = validUser({ accountType });
  await srv.signUp(u);
  return (await srv.api('/auth/login', { method: 'POST', body: { username: u.username, password: u.password } })).data.token;
}
async function context(token, opts){
  const ctx = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {}));
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: srv.base });
  if(token) await ctx.addInitScript(t => { try{ localStorage.setItem('certbench-token', t); }catch(e){} }, token);
  return ctx;
}

test('share card on the results page builds the right message and links', async () => {
  const ctx = await context(await tokenFor('professional'));
  const page = await ctx.newPage();
  page.on('dialog', d => d.accept());
  await page.goto(srv.base + '/');
  await page.waitForSelector('h1:has-text("Choose a mock exam")');
  const card = page.locator('.cert-card', { has: page.locator('.cert-name', { hasText: 'AWS' }) }).first();
  await card.locator('button.btn-primary').click();
  await page.locator('.set-card').first().locator('button').click();
  await page.waitForSelector('.option');
  await page.locator('.option').first().click();
  await page.click('.question-sidebar .btn-ghost');   // Review & submit
  await page.click('button:has-text("Submit exam")');
  await page.waitForSelector('.share-score');

  const preview = await page.textContent('.share-preview');
  assert.match(preview, /^I scored \d+% \(\d+\/30\) on the free AWS .+ mock test on CertBench\. Try it free: http:\/\/127\.0\.0\.1:\d+\/exam\/aws$/);
  const url = srv.base + '/exam/aws';
  const wa = new URL(await page.getAttribute('.share-whatsapp', 'href'));
  assert.equal(wa.origin + wa.pathname, 'https://wa.me/');
  assert.equal(wa.searchParams.get('text'), preview);
  const li = new URL(await page.getAttribute('.share-linkedin', 'href'));
  assert.equal(li.searchParams.get('url'), url);
  const x = new URL(await page.getAttribute('.share-x', 'href'));
  assert.equal(x.hostname, 'x.com');
  assert.equal(x.searchParams.get('url'), url);
  assert.match(x.searchParams.get('text'), /^I scored .+ Try it free:$/);
  for(const cls of ['.share-whatsapp', '.share-linkedin', '.share-x']){
    assert.equal(await page.getAttribute(cls, 'target'), '_blank');
    assert.match(await page.getAttribute(cls, 'rel'), /noopener/);
  }

  await page.click('.share-copy');
  await page.waitForSelector('.share-note:has-text("Copied")');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), preview);
  await ctx.close();
});

test('a shared exam link opens that exam for a signed-in visitor', async () => {
  const ctx = await context(await tokenFor('professional'));
  const page = await ctx.newPage();
  await page.goto(srv.base + '/exam/aws');
  await page.waitForSelector('.set-card');
  assert.equal(new URL(page.url()).pathname, '/');
  assert.equal(await page.evaluate(() => localStorage.getItem('certbench-shared-exam')), null);
  await ctx.close();
});

test('signed out: the landing page shows the shared exam, and signing in opens it', async () => {
  const ctx = await context(null);
  const page = await ctx.newPage();
  await page.goto(srv.base + '/exam/viteee');
  await page.waitForSelector('#jee .exam-card');
  assert.equal(await page.evaluate(() => localStorage.getItem('certbench-audience')), 'student');
  assert.match(await page.evaluate(() => localStorage.getItem('certbench-shared-exam')), /"slug":"viteee"/);
  assert.equal(await page.locator('#exams').count(), 0, 'only the student exams are shown');

  // The sign-in link opens a new tab; the remembered exam carries over to it.
  const token = await tokenFor('student');
  await page.evaluate(t => localStorage.setItem('certbench-token', t), token);
  const tab = await ctx.newPage();
  await tab.goto(srv.base + '/');
  await tab.waitForSelector('.set-card');
  assert.match(await tab.textContent('body'), /VITEEE/);
  await ctx.close();
});
