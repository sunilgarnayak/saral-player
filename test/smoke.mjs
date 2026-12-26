// Smoke test: launches the real Electron app and exercises the main flows end to end.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import { generateFixtures, FIXTURES } from './fixtures.mjs';

generateFixtures();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'saral-smoke-'));
const fx = (n) => path.join(FIXTURES, n).replace(/\\/g, '/');
const results = [];
let failed = 0;
async function test(name, fn) {
  try { await fn(); results.push('ok ' + name); }
  catch (e) { failed++; results.push('FAIL ' + name + ' :: ' + (e && e.message).slice(0, 300)); }
}

const logs = [];
const app = await electron.launch({
  executablePath: electronPath, args: [root], cwd: root,
  env: { ...process.env, SARAL_TEST: '1', SARAL_USER_DATA: ud }, timeout: 30000,
});
const page = await app.firstWindow({ timeout: 20000 });
page.on('console', (m) => {
  if (m.type() === 'error') {
    const t = m.text();
    // Resource-load noise from intentionally cut stream sessions (playIndex kills ffmpeg,
    // the in-flight chunked response is aborted) — not a product error.
    if (/Failed to load resource:.*net::(ERR_ABORTED|ERR_INCOMPLETE_CHUNKED_ENCODING)/.test(t)) return;
    logs.push(`[console.error] ${t.slice(0, 200)}`);
  }
});
page.on('pageerror', (e) => logs.push(`[pageerror] ${(e.stack || e.message).slice(0, 300)}`));
const T = () => page.evaluate(() => window.__test.S);
const set = (fn, arg) => page.evaluate(fn, arg);

try {
  await page.waitForFunction(() => window.__test && document.documentElement.dataset.test === '1', null, { timeout: 15000 });
  await set(() => window.__test.ready);

  await test('library starts on the empty state', async () => {
    assert.equal((await T()).route, 'library');
    assert.equal(await page.locator('#empty-state').isVisible(), true);
  });

  await test('sidebar navigation switches views', async () => {
    await page.click('#nav-audio');
    await page.waitForFunction(() => window.__test.S.view === 'audio', null, { timeout: 3000 });
    await page.click('#nav-all');
    await page.waitForFunction(() => window.__test.S.view === 'all', null, { timeout: 3000 });
  });

  await test('direct.mp4 plays with a growing clock and a sidecar subtitle', async () => {
    await set((f) => window.__test.open([f]), fx('direct.mp4'));
    await page.waitForFunction(() => window.__test.S.info && window.__test.S.decision, null, { timeout: 20000 });
    assert.equal((await T()).decision.mode, 'direct');
    await page.waitForFunction(() => window.__test.S.currentTime > 0.4, null, { timeout: 20000 });
    const st = await T();
    assert.equal(st.sidecars.length >= 1, true, 'sidecar .srt discovered');
    await set(() => window.__test.jumpTo(1.0));
    await page.waitForFunction(() => (document.querySelector('#sub-primary')?.textContent || '').length > 0, null, { timeout: 8000 });
  });

  await test('transport: pause, resume, seek, speed', async () => {
    await set(() => window.__test.togglePlay());
    await page.waitForFunction(() => window.__test.S.playerState === 'paused', null, { timeout: 5000 });
    await set(() => window.__test.togglePlay());
    await set(() => window.__test.jumpTo(1));
    await set(() => window.__test.setSpeed(2));
    await page.waitForFunction(() => document.querySelector('#video').playbackRate === 2, null, { timeout: 5000 });
    assert.ok((await T()).currentTime >= 0.9, 'seek applied');
  });

  await test('snapshot saves a file into the snapshots folder', async () => {
    const p = await set(() => window.__test.snapshot());
    assert.ok(p && fs.existsSync(p), 'snapshot file written: ' + p);
  });

  await test('bookmarks add, list and remove', async () => {
    await set(() => window.__test.app.bookmarkAdd('smoke'));
    await page.waitForFunction(() => window.__test.S.bookmarks.length === 1, null, { timeout: 5000 });
    const id = (await T()).bookmarks[0].id;
    await set((i) => window.__test.app.bookmarkRemove(i), id);
    await page.waitForFunction(() => window.__test.S.bookmarks.length === 0, null, { timeout: 5000 });
  });

  await test('remux.mkv remuxes; embedded subtitle selectable with cues and chapters', async () => {
    await set((f) => window.__test.open([f]), fx('remux.mkv'));
    await page.waitForFunction(() => window.__test.S.info && window.__test.S.decision && window.__test.S.decision.mode === 'remux', null, { timeout: 20000 });
    const subs = (await T()).info.subtitle || [];
    assert.ok(subs.length >= 1, 'embedded subtitle track listed');
    await set((rel) => window.__test.app.setSubtitle('primary', 'em:' + rel), subs[0].rel);
    await page.waitForFunction(() => (window.__test.S.subTracks.primary?.cues || []).length > 0, null, { timeout: 15000 });
    assert.ok((await T()).info.chapters?.length >= 2, 'chapters listed');
  });

  await test('queue append and remove persist', async () => {
    await set((f) => window.__test.appendQueue([f]), fx('audio.flac'));
    assert.equal((await T()).queue.length, 2);
    await set(() => window.__test.app.queueRemove(1));
    assert.equal((await T()).queue.length, 1);
    await set((f) => window.__test.appendQueue([f]), fx('audio.flac'));
  });

  await test('queue sheet opens and closes', async () => {
    await set(() => window.__test.openSheet('queue'));
    assert.equal((await T()).sheet, 'queue');
    assert.equal(await page.locator('#sheet').isVisible(), true);
    await set(() => window.__test.closeSheet());
    assert.equal((await T()).sheet, null);
  });

  await test('multi-audio.mkv switches audio track without losing playback', async () => {
    await set((f) => window.__test.open([f]), fx('multi-audio.mkv'));
    await page.waitForFunction(() => window.__test.S.info, null, { timeout: 20000 });
    const before = (await T()).currentTime;
    await set(() => window.__test.app.setAudio(1));
    await page.waitForFunction((t0) => window.__test.S.audioIndex === 1 && window.__test.S.currentTime > t0, null, before, { timeout: 20000 });
  });

  await test('transcode.avi transcodes and plays', async () => {
    await set((f) => window.__test.open([f]), fx('transcode.avi'));
    await page.waitForFunction(() => window.__test.S.info && window.__test.S.decision.mode === 'transcode', null, { timeout: 25000 });
    await page.waitForFunction(() => window.__test.S.currentTime > 0.2, null, { timeout: 20000 });
  });

  await test('audio.flac shows the audio stage', async () => {
    await set((f) => window.__test.open([f]), fx('audio.flac'));
    await page.waitForFunction(() => window.__test.S.info && window.__test.S.info.isAudioOnly, null, { timeout: 20000 });
    assert.equal(await page.locator('#audio-stage').isVisible(), true);
  });

  await test('VLC keys: frame step (E), speed reset (=), subtitle cycle (V), stop (S)', async () => {
    await set((f) => window.__test.open([f]), fx('direct.mp4'));
    await page.waitForFunction(() => window.__test.S.currentTime > 0.3, null, { timeout: 20000 });
    await set(() => window.__test.setSpeed(2));
    await page.keyboard.press('=');
    await page.waitForFunction(() => document.querySelector('#video').playbackRate === 1, null, { timeout: 5000 });
    await page.keyboard.press('e');
    await page.waitForFunction(() => document.querySelector('#video').paused, null, { timeout: 5000 });
    await page.keyboard.press('v'); // sidecar loaded -> cycles to off
    await page.waitForFunction(() => document.querySelector('#btn-subs').getAttribute('aria-pressed') === 'false', null, { timeout: 5000 });
    await page.keyboard.press('s'); // VLC stop -> back to library
    await page.waitForFunction(() => window.__test.S.route === 'library', null, { timeout: 5000 });
  });

  await test('back to library keeps history', async () => {
    await set(() => window.__test.back());
    await page.waitForFunction(() => window.__test.S.route === 'library', null, { timeout: 5000 });
    assert.ok((await T()).history.length >= 4, 'history recorded: ' + (await T()).history.length);
  });

  await test('settings modal opens, theme applies, shortcuts sheet opens', async () => {
    await set(() => window.__test.openSettings('appearance'));
    assert.equal((await T()).modal, 'settings');
    await set(() => window.__test.app.setTheme('light'));
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
    await set(() => window.__test.app.setTheme('dark'));
    await set(() => window.__test.app.closeModal());
    await set(() => window.__test.openShortcuts());
    assert.ok(await page.locator('#modal-host .modal').first().isVisible(), 'shortcuts modal visible');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !window.__test.S.modal, null, { timeout: 5000 });
  });

  await test('no page errors during the run', () => {
    assert.deepEqual(logs, [], 'console/page errors: ' + logs.join(' | '));
  });
} catch (e) {
  failed++;
  results.push('FAIL (setup) :: ' + (e && e.message).slice(0, 400));
  await page.screenshot({ path: 'C:/Users/sunil/AppData/Local/Temp/opencode/smoke-fail.png' }).catch(() => {});
}

for (const line of results) console.log(line);
console.log(logs.length ? '--- errors ---\n' + logs.join('\n') : '(no page errors)');
await app.close().catch(() => {});
if (failed) process.exit(1);
console.log(`SMOKE PASS (${results.length} passed)`);
