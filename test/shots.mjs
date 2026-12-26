// Captures doc screenshots of the main surfaces into docs/screenshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import { generateFixtures, FIXTURES } from './fixtures.mjs';

generateFixtures();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'docs', 'screenshots');
fs.mkdirSync(outDir, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'saral-shots-'));
fs.mkdirSync(path.join(ud, 'livetv'), { recursive: true });
fs.writeFileSync(path.join(ud, 'livetv', 'in.json'), JSON.stringify({
  source: 'in', fetchedAt: Date.now() - 1200e3,
  channels: [
    { name: 'Saral News 24', url: 'https://offline.example/a.m3u8', logo: '', group: 'News' },
    { name: 'Saral Sports HD', url: 'https://offline.example/b.m3u8', logo: '', group: 'Sports' },
    { name: 'Saral Cinema', url: 'https://offline.example/c.m3u8', logo: '', group: 'Movies' },
    { name: 'Saral Music', url: 'https://offline.example/d.m3u8', logo: '', group: 'Music' },
    { name: 'Saral Kids', url: 'https://offline.example/e.m3u8', logo: '', group: 'Kids' },
    { name: 'Saral Docs', url: 'https://offline.example/f.m3u8', logo: '', group: 'Documentary' },
  ],
}));
const fx = (n) => path.join(FIXTURES, n).replace(/\\/g, '/');
const app = await electron.launch({
  executablePath: electronPath, args: [root], cwd: root,
  env: { ...process.env, SARAL_TEST: '1', SARAL_USER_DATA: ud }, timeout: 30000,
});
const page = await app.firstWindow({ timeout: 20000 });
await page.waitForFunction(() => window.__test && document.documentElement.dataset.test === '1', null, { timeout: 15000 });
await page.evaluate(() => window.__test.ready);
await page.setViewportSize({ width: 1440, height: 900 });
const shot = async (name) => { await page.screenshot({ path: path.join(outDir, name + '.png') }); console.log('shot', name); };

// Empty library (dark)
await shot('library-empty-dark');

// Populate history so the library looks real
for (const f of ['direct.mp4', 'multi-audio.mkv', 'audio.flac']) {
  await page.evaluate((p) => window.__test.open([p]), fx(f));
  await page.waitForFunction(() => window.__test.S.info, null, { timeout: 20000 });
  await page.waitForTimeout(900);
  await page.evaluate(() => window.__test.back());
  await page.waitForFunction(() => window.__test.S.route === 'library', null, { timeout: 5000 });
}
await page.evaluate((f) => window.__test.open([f]), fx('direct.mp4'));
await page.waitForFunction(() => window.__test.S.currentTime > 1.2, null, { timeout: 20000 });
await page.evaluate(() => window.__test.back());
await page.waitForTimeout(400);

await shot('library-dark');
await page.evaluate(() => window.__test.app.setTheme('light'));
await page.waitForTimeout(300);
await shot('library-light');
await page.evaluate(() => window.__test.app.setTheme('dark'));

// Live TV
await page.click('#nav-live');
await page.waitForSelector('#live-cards .live-card', { timeout: 8000 });
await shot('live-tv-dark');
await page.evaluate(() => window.__test.app.setTheme('light'));
await page.waitForTimeout(300);
await shot('live-tv-light');
await page.evaluate(() => window.__test.app.setTheme('dark'));

// Player dark + channels sheet
await page.click('#live-cards .live-card .card-main');
await page.waitForFunction(() => window.__test.S.route === 'player' && window.__test.S.info, null, { timeout: 25000 }).catch(() => {});
// If the offline sample lineup can't play, fall back to a local file for the player shots.
if (await page.evaluate(() => !window.__test.S.info)) {
  await page.evaluate((f) => window.__test.open([f]), fx('direct.mp4'));
  await page.waitForFunction(() => window.__test.S.currentTime > 0.5, null, { timeout: 20000 });
}
await page.mouse.move(720, 450);
await page.waitForTimeout(300);
await shot('player-dark');
await page.evaluate(() => window.__test.app.setTheme('light'));
await page.mouse.move(720, 450);
await page.waitForTimeout(300);
await shot('player-light');
await page.evaluate(() => window.__test.app.setTheme('dark'));
await page.evaluate(() => window.__test.openSheet('channels'));
await page.waitForTimeout(400);
await shot('player-channels-sheet');
await page.evaluate(() => window.__test.closeSheet());

// Settings
await page.evaluate(() => window.__test.openSettings('appearance'));
await page.waitForTimeout(400);
await shot('settings-dark');
await page.keyboard.press('Escape');

// Audio stage
await page.evaluate((f) => window.__test.open([f]), fx('audio.flac'));
await page.waitForFunction(() => window.__test.S.info && window.__test.S.info.isAudioOnly, null, { timeout: 20000 });
await page.mouse.move(720, 450);
await page.waitForTimeout(400);
await shot('player-audio-dark');

// Tablet + phone library
await page.evaluate(() => window.__test.back());
await page.waitForFunction(() => window.__test.S.route === 'library', null, { timeout: 5000 });
await page.setViewportSize({ width: 1024, height: 768 });
await page.waitForTimeout(300);
await shot('library-1024');
await page.setViewportSize({ width: 390, height: 760 });
await page.waitForTimeout(300);
await shot('library-390');

await app.close().catch(() => {});
console.log('SHOTS OK ->', outDir);
