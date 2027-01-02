// Browser test: the admin "Make all certificates free" switch on the Certificates page.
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
});
test.after(async () => { if(browser) await browser.close(); if(srv) srv.stop(); });

test('admin certificates: the all-free switch turns on and off and keeps prices', async () => {
  const u = validUser();
  await srv.signUp(u);
  await srv.sql('UPDATE users SET is_admin = 1 WHERE username = ?', u.username);
  await srv.sql("UPDATE exams SET price_inr_paise = 49900 WHERE slug = 'aws'");
  const token = (await srv.api('/auth/login', { method: 'POST', body: { email: u.email, password: u.password } })).data.token;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(t => { try{ localStorage.setItem('certbench-token', t); }catch(e){} }, token);
  const page = await ctx.newPage();
  await page.goto(srv.base + '/admin.html');
  await page.click('button:has-text("Certificates")');
  await page.waitForSelector('.adm-exams-table');
  const box = page.locator('label:has-text("Make all certificates free") input');
  assert.equal(await box.isChecked(), false);

  await box.check();
  await page.waitForSelector('.adm-allfree-on');
  assert.equal((await srv.api('/exams')).data.exams.every(e => e.price_inr_paise === 0), true);
  await page.fill('.adm-search', 'aws');
  assert.match(await page.locator('.adm-exams-table tbody tr').first().textContent(), /₹499\s*Free/);
  if(process.env.SHOT_DIR) await page.screenshot({ path: process.env.SHOT_DIR + '/admin-all-free-on.png' });

  await page.locator('label:has-text("Make all certificates free") input').uncheck();
  await page.waitForSelector('.adm-allfree-on', { state: 'detached' });
  assert.ok((await srv.api('/exams')).data.exams.find(e => e.slug === 'aws').price_inr_paise === 9900, 'the per-test price is back');
  await ctx.close();
});
