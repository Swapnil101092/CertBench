// Browser test: Back stays inside the site, asks before leaving an exam, never shows the dashboard
// after signing out; an ended login goes to sign-in; the admin panel signs out after 30 idle minutes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { startServer, validUser } = require('../helpers');

let srv, browser;
test.before(async () => {
  srv = await startServer();
  const candidates = [process.env.CHROMIUM_PATH, '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium'].filter(Boolean);
  const executablePath = candidates.find(p => fs.existsSync(p) && fs.statSync(p).isFile());
  browser = await chromium.launch(executablePath ? { executablePath } : {});
});
test.after(async () => { if(browser) await browser.close(); if(srv) srv.stop(); });

async function account(opts){
  const u = validUser(opts && opts.admin ? {} : { accountType: 'professional' });
  await srv.signUp(u);
  if(opts && opts.admin) await srv.sql('UPDATE users SET is_admin = 1 WHERE username = ?', u.username);
  const token = (await srv.api('/auth/login', { method: 'POST', body: { email: u.email, password: u.password } })).data.token;
  return { u, token };
}
async function signedInPage(opts){
  const { u, token } = await account(opts);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  if(opts && opts.clock) await page.clock.install();
  await page.goto(srv.base + '/');
  await page.evaluate(t => localStorage.setItem('certbench-token', t), token);
  await page.goto(srv.base + (opts && opts.path || '/'));
  if(!(opts && opts.path)) await page.waitForSelector('h1:has-text("Choose a mock exam")');
  return { page, ctx, u, token };
}
const dashboard = 'h1:has-text("Choose a mock exam")';
// With the page's clock faked, Playwright's own waiting can stall, so poll from here instead.
async function shows(page, selector){
  for(let i = 0; i < 50; i++){
    if(await page.isVisible(selector)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.fail('never showed ' + selector);
}

test('Back moves between screens inside the site and stays signed in', async () => {
  const { page, ctx } = await signedInPage();
  await page.click('button:has-text("Choose a practice set")');
  await page.waitForSelector('button:has-text("Start this set")');
  await page.goBack();
  await page.waitForSelector(dashboard);
  await page.goForward();
  await page.waitForSelector('button:has-text("Start this set")');
  assert.ok(await page.evaluate(() => !!localStorage.getItem('certbench-token')));
  await ctx.close();
});

test('Back during a timed exam asks first, and leaving drops the attempt', async () => {
  const { page, ctx } = await signedInPage();
  await page.click('button:has-text("Choose a practice set")');
  await page.click('button:has-text("Start this set")');
  await page.waitForSelector('button:has-text("Exit exam")');

  let msg = '';
  page.once('dialog', d => { msg = d.message(); d.dismiss(); });
  await page.goBack();
  await page.waitForTimeout(300);
  assert.match(msg, /Leave the exam\?/);
  assert.ok(await page.isVisible('button:has-text("Exit exam")'), 'still in the exam');

  page.once('dialog', d => d.accept());
  await page.goBack();
  await page.waitForSelector('button:has-text("Start this set")');
  // Forward can't reopen the dropped exam.
  await page.goForward().catch(() => {});
  await page.waitForTimeout(300);
  assert.equal(await page.isVisible('button:has-text("Exit exam")'), false);
  await ctx.close();
});

test('after signing out, Back shows the sign-in screen, not the dashboard', async () => {
  const { page, ctx } = await signedInPage();
  await page.click('button:has-text("Choose a practice set")');
  await page.waitForSelector('button:has-text("Start this set")');
  await page.click('.user-chip');
  await page.click('.account-item:has-text("Sign out")');
  await page.waitForSelector('#login-email');
  await page.goBack();
  await page.waitForSelector('#login-email');
  assert.equal(await page.isVisible(dashboard), false);
  assert.equal(await page.isVisible('button:has-text("Start this set")'), false);
  await ctx.close();
});

test('after signing in, Back does not show the sign-in or sign-up screens again', async () => {
  const { u } = await account();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(srv.base + '/#login');
  await page.waitForSelector('#login-email');
  await page.click('.link-btn:has-text("Create an account")');
  await page.waitForSelector('#reg-name');
  await page.click('.link-btn:has-text("Sign in")');
  await page.fill('#login-email', u.email);
  await page.fill('#password', u.password);
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector(dashboard);
  await page.goBack();
  await page.waitForTimeout(300);
  assert.ok(await page.isVisible(dashboard));
  assert.equal(await page.isVisible('#reg-name'), false);
  assert.equal(await page.isVisible('#login-email'), false);
  await ctx.close();
});

test('a login that ends while the site is open goes straight to sign-in with a note', async () => {
  const { page, ctx, u } = await signedInPage();
  let dialogs = 0; page.on('dialog', d => { dialogs++; d.dismiss(); });
  await srv.sql('UPDATE users SET token_version = token_version + 1 WHERE username = ?', u.username);
  await page.click('button:has-text("Choose a practice set")');
  await page.waitForSelector('.login-notice:has-text("Your session has ended")');
  assert.ok(await page.isVisible('#login-email'));
  assert.equal(dialogs, 0, 'no error pop-up');
  assert.equal(await page.evaluate(() => localStorage.getItem('certbench-token')), null);
  await ctx.close();
});

test('admin panel warns after 28 idle minutes and signs out at 30', async () => {
  const { page, ctx } = await signedInPage({ admin: true, clock: true, path: '/admin.html' });
  await page.waitForSelector('.adm-top');
  await page.clock.fastForward('28:30');
  await shows(page, '.adm-idle:has-text("Are you still there?")');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Stay signed in');
  await page.mouse.move(400, 300);   // any activity (moving the mouse, a key, the button) keeps the login
  assert.equal(await page.isVisible('.adm-idle'), false);

  await page.clock.fastForward('20:00');
  assert.ok(await page.isVisible('.adm-top'), 'activity reset the clock');
  await page.clock.fastForward('11:00');
  await shows(page, 'h1:has-text("You were signed out")');
  assert.equal(await page.evaluate(() => localStorage.getItem('certbench-token')), null);

  // Sign in again from there and come straight back to the admin panel.
  const { u } = await account({ admin: true });
  await page.click('a:has-text("Go to sign in")');
  await page.waitForSelector('#login-email');
  await page.fill('#login-email', u.email);
  await page.fill('#password', u.password);
  await page.click('button:has-text("Sign in")');
  await page.waitForURL(/admin\.html/);
  await page.waitForSelector('.adm-top');
  await ctx.close();
});
