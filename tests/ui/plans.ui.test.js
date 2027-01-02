// Browser test: the Pricing section shows the plans, and buying a pass (dev mode) opens every
// certificate for the account type.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { startServer, validUser } = require('../helpers');

let srv, browser;
test.before(async () => {
  srv = await startServer();
  const candidates = [process.env.CHROMIUM_PATH, '/opt/pw-browsers/chromium-1194/chrome-linux/chrome'].filter(Boolean);
  const executablePath = candidates.find(p => fs.existsSync(p));
  browser = await chromium.launch(executablePath ? { executablePath } : {});
  await srv.sql('UPDATE exams SET price_inr_paise = 49900');
});
test.after(async () => { if(browser) await browser.close(); if(srv) await srv.stop(); });

test('plans: prices with the struck-through per-test price, then a pass unlocks every certificate', async () => {
  const u = validUser({ accountType: 'professional' });
  await srv.signUp(u);
  const token = (await srv.api('/auth/login', { method: 'POST', body: { email: u.email, password: u.password } })).data.token;

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(t => { try{ localStorage.setItem('certbench-token', t); }catch(e){} }, token);
  const page = await ctx.newPage();
  await page.goto(srv.base + '/');
  await page.waitForSelector('.plan-card');

  assert.equal(await page.locator('.plan-card').count(), 4);
  const single = page.locator('.plan-card', { hasText: 'Pay per test' });
  assert.equal(await single.locator('.price-was').textContent(), '₹499');
  assert.match(await single.textContent(), /₹99\s*per test/);
  assert.match(await page.locator('.plan-card.best').textContent(), /₹599.*365 days/);
  assert.match(await page.locator('.cert-card').first().locator('.price-badge').textContent(), /₹499\s*₹99/);

  await page.click('button:has-text("Buy Half-yearly")');
  await page.waitForSelector('.select-wrap > .pass-active');
  assert.match(await page.textContent('.select-wrap > .pass-active'), /Half-yearly pass is active until/);
  const cards = page.locator('.cert-card');
  const n = await cards.count();
  assert.ok(n > 0);
  for(let i = 0; i < n; i++) assert.match(await cards.nth(i).textContent(), /In your pass/);
  assert.equal(await page.locator('.cert-card .cart-toggle').count(), 0, 'nothing left to add to the cart');
  await ctx.close();
});
