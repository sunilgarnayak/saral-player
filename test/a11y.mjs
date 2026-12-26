// A11y scan: axe-core across the main surfaces in dark and light themes, plus overflow probes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import { generateFixtures, FIXTURES } from './fixtures.mjs';

generateFixtures();
const require = createRequire(import.meta.url);
const axePath = require.resolve('axe-core/axe.min.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'saral-a11y-'));
fs.mkdirSync(path.join(ud, 'livetv'), { recursive: true });
fs.writeFileSync(path.join(ud, 'livetv', 'in.json'), JSON.stringify({
  source: 'in', fetchedAt: Date.now() - 3600e3,
  channels: [
    { name: 'Alpha News', url: 'https://offline.example/a.m3u8', logo: '', group: 'News' },
    { name: 'Beta Music', url: 'https://offline.example/b.m3u8', logo: '', group: 'Music' },
    { name: 'Gamma Sports', url: 'https://offline.example/c.m3u8', logo: '', group: 'Sports' },
  ],
}));
const fx = (n) => path.join(FIXTURES, n).replace(/\\/g, '/');
const logs = [];
const app = await electron.launch({
  executablePath: electronPath, args: [root], cwd: root,
  env: { ...process.env, SARAL_TEST: '1', SARAL_USER_DATA: ud }, timeout: 30000,
});
const page = await app.firstWindow({ timeout: 20000 });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message.slice(0, 200)}`));
await page.waitForFunction(() => window.__test && document.documentElement.dataset.test === '1', null, { timeout: 15000 });
await page.evaluate(() => window.__test.ready);
// Inject axe via Runtime.evaluate (page CSP blocks inline script tags).
await page.evaluate(fs.readFileSync(axePath, 'utf8'));

const axeRun = () => page.evaluate(async () => {
  const r = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'], resultTypes: ['violations'] });
  return r.violations.map((v) => `${v.id} [${v.impact}] ${v.help}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
});
const overflow = () => page.evaluate(() => {
  const d = document.documentElement;
  return { sw: d.scrollWidth, iw: window.innerWidth, over: d.scrollWidth > window.innerWidth + 1 };
});

let failed = 0;
const results = [];
async function check(name, fn) {
  try { await fn(); results.push('ok ' + name); }
  catch (e) { failed++; results.push('FAIL ' + name + ' :: ' + (e && e.message).slice(0, 400)); }
}

await page.setViewportSize({ width: 1440, height: 900 });

// Player with playing video + queue sheet + settings + channels list
await page.evaluate((f) => window.__test.open([f]), fx('direct.mp4'));
await page.waitForFunction(() => window.__test.S.currentTime > 0.3, null, { timeout: 20000 });
await page.mouse.move(720, 450);
await page.evaluate(() => window.__test.openSheet('queue'));

for (const theme of ['dark', 'light']) {
  await check(`player+queue sheet ${theme}: no serious/critical axe violations`, async () => {
    await page.evaluate((t) => window.__test.app.setTheme(t), theme);
    await page.waitForTimeout(250);
    const v = await axeRun();
    const bad = v.filter((x) => x.includes('[serious]') || x.includes('[critical]'));
    assert.deepEqual(bad, [], bad.join('\n') || 'clean');
    results.push(`   info ${theme} player minor: ${v.length - bad.length}`);
  });
}
await page.evaluate(() => window.__test.closeSheet());

for (const theme of ['dark', 'light']) {
  await check(`library ${theme}: no serious/critical axe violations`, async () => {
    await page.evaluate((t) => window.__test.app.setTheme(t), theme);
    await page.evaluate(() => window.__test.back());
    await page.waitForFunction(() => window.__test.S.route === 'library', null, { timeout: 5000 });
    await page.waitForTimeout(250);
    const v = await axeRun();
    const bad = v.filter((x) => x.includes('[serious]') || x.includes('[critical]'));
    assert.deepEqual(bad, [], bad.join('\n') || 'clean');
    results.push(`   info ${theme} library minor: ${v.length - bad.length}`);
  });
  await check(`live view ${theme}: no serious/critical axe violations`, async () => {
    await page.click('#nav-live');
    await page.waitForSelector('#live-cards .live-card', { timeout: 8000 });
    await page.waitForTimeout(250);
    const v = await axeRun();
    const bad = v.filter((x) => x.includes('[serious]') || x.includes('[critical]'));
    assert.deepEqual(bad, [], bad.join('\n') || 'clean');
    results.push(`   info ${theme} live minor: ${v.length - bad.length}`);
    await page.click('#nav-all');
  });
}

await check('settings modal: no serious/critical violations', async () => {
  await page.evaluate(() => window.__test.openSettings('playback'));
  await page.waitForTimeout(250);
  const v = await axeRun();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.__test.S.modal, null, { timeout: 5000 });
  const bad = v.filter((x) => x.includes('[serious]') || x.includes('[critical]'));
  assert.deepEqual(bad, [], bad.join('\n') || 'clean');
});

await check('no horizontal overflow at 1440/1024/768/375 on library and live', async () => {
  const bad = [];
  for (const [w, h] of [[1440, 900], [1024, 768], [768, 900], [375, 700]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const nav of ['#nav-all', '#nav-live']) {
      await page.click(nav);
      await page.waitForTimeout(350);
      const o = await overflow();
      if (o.over) bad.push(`${w}px on ${nav}: scrollWidth ${o.sw}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.deepEqual(bad, [], bad.join('; ') || 'no overflow');
});

for (const line of results) console.log(line);
console.log(logs.length ? '--- errors ---\n' + logs.join('\n') : '(no page errors)');
await app.close().catch(() => {});
if (failed) process.exit(1);
console.log(`A11Y PASS (${results.filter((r) => r.startsWith('ok')).length} passed)`);
