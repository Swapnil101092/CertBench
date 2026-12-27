// Browser test: the site is light only, even on a device set to dark or with an old saved dark choice.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { startServer } = require('../helpers');

let srv, browser;
test.before(async () => {
  srv = await startServer();
  const candidates = [process.env.CHROMIUM_PATH, '/opt/pw-browsers/chromium-1194/chrome-linux/chrome'].filter(Boolean);
  const executablePath = candidates.find(p => fs.existsSync(p));
  browser = await chromium.launch(executablePath ? { executablePath } : {});
});
test.after(async () => { if(browser) await browser.close(); if(srv) srv.stop(); });

for(const path of ['/', '/admin']){
  test('light only: ' + path, async () => {
    const ctx = await browser.newContext({ colorScheme: 'dark' });
    await ctx.addInitScript(() => { try{ localStorage.setItem('certbench-theme', 'dark'); }catch(e){} });
    const page = await ctx.newPage();
    await page.goto(srv.base + path);
    await page.waitForSelector('#root > *, #adm-root > *');
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(247, 248, 252)');
    assert.equal(await page.locator('button:has-text("Dark mode"), button:has-text("Light mode")').count(), 0);
    await ctx.close();
  });
}
