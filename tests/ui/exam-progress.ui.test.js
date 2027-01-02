// Browser test: the signed-in exam list shows your progress and a way back to your last exam.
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

async function signedInPage(viewport){
  const u = validUser({ accountType: 'professional' });
  const r = await srv.signUp(u);
  const token = r.data.token || (await srv.api('/auth/login', { method: 'POST', body: { email: u.email, password: u.password } })).data.token;
  const me = (await srv.api('/auth/me', { token })).data;
  const userId = (me.user || me).id;
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(t => { try{ localStorage.setItem('certbench-token', t); }catch(e){} }, token);
  return { ctx, page: await ctx.newPage(), userId };
}

test('new learner sees a hint, not empty stats', async () => {
  const { ctx, page } = await signedInPage({ width: 1280, height: 900 });
  await page.goto(srv.base + '/');
  await page.waitForSelector('.my-progress.empty');
  assert.equal(await page.locator('.cat-chip:has-text("My exams")').count(), 0);
  assert.equal(await page.locator('.cert-progress').count(), 0);
  await ctx.close();
});

test('learner with attempts sees stats, continue card, My exams filter and per-exam progress', async () => {
  await srv.sql('UPDATE exams SET price_inr_paise = 0');   // as on the live site, where every certificate is free
  for(const vp of [{ width: 1280, height: 1000, name: 'desktop' }, { width: 390, height: 844, name: 'phone' }]){
    const { ctx, page, userId } = await signedInPage({ width: vp.width, height: vp.height });
    const ins = "INSERT INTO attempts (user_id, exam_id, set_number, started_at, finished_at, correct_count, total_count, score_pct, passed) VALUES (?,(SELECT id FROM exams WHERE slug = ?),?,?,?,?,?,?,?)";
    await srv.sql(ins, userId, 'azure', 1, '2026-12-01 10:00:00', '2026-12-01 10:30:00', 24, 30, 80, 1);
    await srv.sql(ins, userId, 'aws', 1, '2026-12-02 10:00:00', '2026-12-02 10:30:00', 15, 30, 50, 0);
    await srv.sql(ins, userId, 'aws', 2, '2026-12-03 10:00:00', '2026-12-03 10:30:00', 23, 30, 77, 1);

    await page.goto(srv.base + '/');
    await page.waitForSelector('.my-progress-resume');
    const resume = await page.locator('.my-progress-resume').textContent();
    assert.match(resume, /AWS/);
    assert.match(resume, /Set 2 · 77% · passed/);
    const stats = await page.locator('.my-progress-stats').textContent();
    assert.match(stats, /2\s*Exams practised/);
    assert.match(stats, /2\s*Sets passed/);
    assert.match(stats, /69%\s*Average score/);
    await page.waitForFunction(() => document.querySelectorAll('.cert-card .cert-progress').length === 2);
    assert.equal(await page.locator('.cert-card button:has-text("Continue practising")').count(), 2);
    // Every exam is free in the seed, so no card repeats a "Free" label.
    assert.equal(await page.locator('.cert-card .price-badge').count(), 0);
    if(process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/dashboard-${vp.name}.png` });

    await page.click('.cat-chip:has-text("My exams")');
    assert.equal(await page.locator('.cert-card').count(), 2);
    assert.match(await page.locator('.cert-card .cert-name').first().textContent(), /AWS/);

    await page.click('.my-progress-resume button');
    await page.waitForSelector('text=Pick a practice set below');
    await ctx.close();
  }
});
