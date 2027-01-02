// Browser test: the "Ask CertBench" bubble on the home page and dashboard, answering from the free FAQ,
// and never shown during an exam. Set CHAT_SHOTS=<dir> to also save screenshots.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { startServer, validUser } = require('../helpers');

let srv, browser;
const shots = process.env.CHAT_SHOTS;
const shot = async (page, name) => { if(shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };
test.before(async () => {
  srv = await startServer({ ANTHROPIC_API_KEY: '' });
  const candidates = [process.env.CHROMIUM_PATH, '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].filter(Boolean);
  const executablePath = candidates.find(p => fs.existsSync(p) && fs.statSync(p).isFile());
  browser = await chromium.launch(executablePath ? { executablePath } : {});
  if(shots) fs.mkdirSync(shots, { recursive: true });
});
test.after(async () => { if(browser) await browser.close(); if(srv) srv.stop(); });

test('home page: chat bubble opens, answers a suggestion and a typed question', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: shots ? 2 : 1 });
  const page = await ctx.newPage();
  await page.goto(srv.base + '/');
  await page.waitForSelector('.cbchat-bubble');
  await shot(page, 'home-bubble');
  await page.click('.cbchat-bubble');
  await page.waitForSelector('.cbchat-panel:not([hidden])');
  assert.match(await page.textContent('.cbchat-sub'), /Quick answers/);
  await page.click('.cbchat-chip:has-text("Is it free?")');
  await page.waitForFunction(() => document.querySelectorAll('.cbchat-bot').length >= 2 && !document.querySelector('.cbchat-typing'));
  await page.fill('.cbchat-input', 'How does scoring work for VITEEE?');
  await page.press('.cbchat-input', 'Enter');
  await page.waitForFunction(() => document.querySelectorAll('.cbchat-bot').length >= 3 && !document.querySelector('.cbchat-typing'));
  const bots = await page.$$eval('.cbchat-bot', ns => ns.map(n => n.textContent));
  assert.match(bots[2], /\+4/);
  await shot(page, 'home-chat-open');
  // Kept for the tab: still there after a reload.
  await page.reload();
  await page.click('.cbchat-bubble');
  assert.equal((await page.$$('.cbchat-me')).length, 2);
  await ctx.close();
});

test('phone: bubble is icon-only and the chat fills the screen', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: shots ? 3 : 1, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(srv.base + '/');
  await page.waitForSelector('.cbchat-bubble');
  await shot(page, 'phone-bubble');
  await page.click('.cbchat-bubble');
  await page.click('.cbchat-chip:has-text("Which exams")');
  await page.waitForFunction(() => document.querySelectorAll('.cbchat-bot').length >= 2 && !document.querySelector('.cbchat-typing'));
  const box = await page.$eval('.cbchat-panel', n => n.getBoundingClientRect().width);
  assert.equal(Math.round(box), 390);
  await shot(page, 'phone-chat-open');
  await ctx.close();
});

test('dashboard shows the bubble, an exam does not', async () => {
  await srv.sql("INSERT INTO settings (name, value) VALUES ('all_free', '1') ON CONFLICT(name) DO UPDATE SET value = '1'");
  const u = validUser({ accountType: 'professional' });
  await srv.signUp(u);
  const token = (await srv.api('/auth/login', { method: 'POST', body: { email: u.email, password: u.password } })).data.token;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: shots ? 2 : 1 });
  await ctx.addInitScript(t => { try{ localStorage.setItem('certbench-token', t); }catch(e){} }, token);
  const page = await ctx.newPage();
  await page.goto(srv.base + '/');
  await page.waitForSelector('.cbchat-bubble');
  assert.equal(await page.isVisible('.cbchat-bubble'), true);
  await shot(page, 'dashboard-bubble');
  // Into an exam: the bubble goes away.
  await page.locator('.cert-card').first().locator('button.btn-primary').click();
  await page.waitForSelector('.set-card');
  assert.equal(await page.isVisible('.cbchat-bubble'), false, 'not on the practice sets page');
  await page.locator('.set-card').first().locator('button').click();
  await page.waitForFunction(() => window.certbenchScreen && window.certbenchScreen.screen === 'exam');
  assert.equal(await page.isVisible('.cbchat-bubble'), false);
  await ctx.close();
});
