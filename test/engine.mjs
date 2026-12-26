// Engine integration test: real ffmpeg/ffprobe, local server, fixtures.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateFixtures, FIXTURES } from './fixtures.mjs';
import { createCore } from '../lib/core.js';
import * as tools from '../lib/tools.js';

generateFixtures();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'test-token-123';
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saral-player-engine-'));
const core = createCore({ userDataDir, publicDir: path.join(root, 'public'), token: TOKEN });
const port = await core.listen();
const base = `http://127.0.0.1:${port}`;

const results = [];
let failed = 0;
async function test(name, fn) {
  try { await fn(); results.push('ok ' + name); }
  catch (e) { failed++; results.push('FAIL ' + name + ' :: ' + (e && e.message)); }
}
const api = async (action, body, token = TOKEN) => {
  const r = await fetch(`${base}/api/${action}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { 'x-saral-token': token } : {}) },
    body: JSON.stringify(body || {}),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${action} ${r.status}: ${j.error || r.statusText}`);
  return j;
};
const raw = (p, token = TOKEN) => fetch(`${base}${p}${p.includes('?') ? '&' : '?'}t=${token}`);
const firstBytes = async (url, n = 4096) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error('stream status ' + r.status);
  const reader = r.body.getReader();
  let buf = Buffer.alloc(0);
  while (buf.length < n) {
    const { value, done } = await reader.read();
    if (done) break;
    buf = Buffer.concat([buf, Buffer.from(value)]);
  }
  await reader.cancel().catch(() => {});
  return buf;
};

try {
  await test('static index has CSP and content', async () => {
    const r = await fetch(base + '/');
    assert.equal(r.status, 200);
    assert.ok((r.headers.get('content-security-policy') || '').includes("default-src 'self'"));
    const t = await r.text();
    assert.ok(t.includes('<!doctype html>') || t.includes('<!DOCTYPE html>'));
  });

  await test('api and media reject missing/bad token', async () => {
    const r = await fetch(`${base}/api/probe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403);
    const m = await raw('/media?p=' + Buffer.from(path.join(FIXTURES, 'direct.mp4')).toString('base64url'), 'nope');
    assert.equal(m.status, 403);
  });

  await test('path traversal on static is refused', async () => {
    const r = await fetch(base + '/..%2f..%2fpackage.json');
    assert.ok(r.status === 404 || r.status === 403);
  });

  const mp4 = path.join(FIXTURES, 'direct.mp4');
  const mkv = path.join(FIXTURES, 'remux.mkv');
  const multi = path.join(FIXTURES, 'multi-audio.mkv');
  const avi = path.join(FIXTURES, 'transcode.avi');
  const flac = path.join(FIXTURES, 'audio.flac');

  await test('probe direct.mp4 normalizes streams and picks direct', async () => {
    const r = await api('probe', { target: mp4 });
    assert.equal(r.info.video[0].codec, 'h264');
    assert.equal(r.info.video[0].width, 640);
    assert.equal(r.info.audio[0].codec, 'aac');
    assert.ok(r.info.duration > 5.5 && r.info.duration < 6.6);
    assert.equal(r.decision.mode, 'direct');
  });

  await test('media endpoint streams full and Range 206', async () => {
    const enc = Buffer.from(mp4).toString('base64url');
    const full = await fetch(`${base}/media?p=${enc}&t=${TOKEN}`);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.ok(Number(full.headers.get('content-length')) > 100000);
    await full.body.cancel();
    const part = await fetch(`${base}/media?p=${enc}&t=${TOKEN}`, { headers: { range: 'bytes=100-199' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 100-199/${fs.statSync(mp4).size}`);
    const b = Buffer.from(await part.arrayBuffer());
    assert.equal(b.length, 100);
    assert.deepEqual(b, fs.readFileSync(mp4).subarray(100, 200));
    const suffix = await fetch(`${base}/media?p=${enc}&t=${TOKEN}`, { headers: { range: 'bytes=-50' } });
    assert.equal(suffix.status, 206);
    assert.equal((await suffix.arrayBuffer()).byteLength, 50);
    const bad = await fetch(`${base}/media?p=${enc}&t=${TOKEN}`, { headers: { range: 'bytes=99999999-' } });
    assert.equal(bad.status, 416);
  });

  await test('remux.mkv: remux mode with ac3->aac, chapters, embedded subtitle, fMP4 bytes', async () => {
    const r = await api('play', { target: mkv, start: 0 });
    assert.equal(r.decision.mode, 'remux');
    assert.equal(r.decision.audioTranscode, true);
    assert.equal(r.info.chapters.length, 2);
    assert.equal(r.info.chapters[0].title, 'Opening');
    assert.equal(r.info.subtitle[0].bitmap, false);
    assert.ok(r.session.baseTime === 0);
    const head = await firstBytes(base + r.session.url, 2048);
    assert.ok(head.includes(Buffer.from('ftyp')), 'expected ftyp box in first bytes');
    const st = await api('stream-status', { sid: r.session.sid });
    assert.ok(['starting', 'streaming', 'ended', 'error'].includes(st.status));
  });

  await test('seek = new session with baseTime; old session killed', async () => {
    const a = await api('play', { target: multi, start: 0 });
    const headA = await firstBytes(base + a.session.url, 1024);
    assert.ok(headA.includes(Buffer.from('ftyp')));
    const b = await api('play', { target: multi, start: 2.5, audioIndex: 1 });
    assert.equal(b.session.baseTime, 2.5);
    assert.equal(b.decision.mode, 'remux');
    assert.equal(b.decision.audioIndex, 1);
    const stA = await api('stream-status', { sid: a.session.sid });
    assert.ok(['killed', 'ended'].includes(stA.status), 'old session status ' + stA.status);
    const headB = await firstBytes(base + b.session.url, 1024);
    assert.ok(headB.includes(Buffer.from('ftyp')));
    await api('stream-kill', { sid: b.session.sid });
  });

  await test('transcode.avi plays via transcode session', async () => {
    const r = await api('play', { target: avi, start: 0 });
    assert.equal(r.decision.mode, 'transcode');
    const head = await firstBytes(base + r.session.url, 4096);
    assert.ok(head.includes(Buffer.from('ftyp')));
    await api('stream-kill', { sid: r.session.sid });
  });

  await test('audio-only flac probes audio-only and plays', async () => {
    const r = await api('probe', { target: flac });
    assert.equal(r.info.isAudioOnly, true);
    assert.equal(r.info.audio[0].codec, 'flac');
    assert.equal(r.decision.mode, 'direct');
  });

  await test('missing file and bad scheme are rejected with clear errors', async () => {
    await assert.rejects(() => api('probe', { target: path.join(FIXTURES, 'nope.mp4') }), /not found/i);
    await assert.rejects(() => api('probe', { target: 'file:///etc/passwd' }), /scheme|unsupported|invalid/i);
  });

  await test('thumbnail returns JPEG and is cached', async () => {
    const enc = Buffer.from(mp4).toString('base64url');
    const r1 = await fetch(`${base}/thumb?p=${enc}&at=1.5&w=320&t=${TOKEN}`);
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('content-type'), 'image/jpeg');
    const b1 = Buffer.from(await r1.arrayBuffer());
    assert.deepEqual([...b1.subarray(0, 3)], [0xff, 0xd8, 0xff]);
    const r2 = await fetch(`${base}/thumb?p=${enc}&at=1.5&w=320&t=${TOKEN}`);
    assert.equal(r2.headers.get('x-saral-cache'), 'hit');
    assert.deepEqual(Buffer.from(await r2.arrayBuffer()), b1);
  });

  await test('sidecar discovery finds direct.en.srt', async () => {
    const r = await api('subs.sidecars', { target: mp4 });
    assert.equal(r.tracks.length, 1);
    assert.match(r.tracks[0].file, /^direct\.en\.srt$/i);
    assert.equal(r.tracks[0].lang, 'EN');
    const read = await api('subs.read', { file: r.tracks[0].path });
    assert.equal(read.cues.length, 2);
  });

  await test('embedded subtitle extraction returns cues', async () => {
    const r = await api('subs.extract', { target: mkv, rel: 0 });
    assert.equal(r.cues.length, 2);
    assert.equal(r.cues[0].text, 'Hello from Saral Player');
  });

  await test('loudness measurement returns finite LUFS and caches in store', async () => {
    const r = await api('loudness', { target: flac });
    assert.ok(Number.isFinite(r.lufs) && r.lufs < 0 && r.lufs > -60, 'lufs=' + r.lufs);
    assert.equal(core.store.loudnessGet(flac), r.lufs);
  });

  await test('store + m3u api round-trip', async () => {
    await api('history.save', { entry: { path: mp4, title: 'Direct', duration: 6, position: 2.5, playedAt: 100 }, opts: { newPlay: true } });
    const h = await api('history.list', {});
    assert.equal(h.items[0].path, mp4);
    const m = await api('m3u.export', { paths: [mp4, flac] });
    assert.ok(m.text.startsWith('#EXTM3U'));
    const p = await api('m3u.parse', { text: m.text });
    assert.deepEqual(p.paths, [mp4, flac]);
  });

  await test('invalid API body gets 400 JSON error, unknown action 404', async () => {
    const r = await fetch(`${base}/api/play`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-saral-token': TOKEN }, body: '{}' });
    assert.equal(r.status, 400);
    assert.ok((await r.json()).error);
    const u = await fetch(`${base}/api/nope`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-saral-token': TOKEN }, body: '{}' });
    assert.equal(u.status, 404);
  });

  await test('protocols list includes http, file, pipe', async () => {
    const p = await core.protocols();
    assert.ok(p.includes('http') && p.includes('file') && p.includes('pipe'));
  });

  const hw = await tools.hwEncode();
  if (hw) {
    await test(`hardware transcode via ${hw.encoder} produces fMP4`, async () => {
      const r = await api('play', { target: avi, hw: true });
      assert.equal(r.decision.mode, 'transcode');
      assert.equal(r.decision.hwUsed, true, 'expected the detected GPU encoder to be used');
      const buf = await firstBytes(`${base}${r.session.url}`, 4096);
      assert.ok(buf.length >= 1024);
      await api('stream-kill', { sid: r.session.sid });
    });
  } else {
    results.push('skip hardware transcode (no GPU encoder on this machine)');
  }

  await test('forceTranscode recovers a direct/remux file through full decoding', async () => {
    const r = await api('play', { target: mp4, forceTranscode: true });
    assert.equal(r.decision.mode, 'transcode');
    assert.equal(r.decision.reason, 'recovery');
    const buf = await firstBytes(`${base}${r.session.url}`, 2048);
    assert.ok(buf.length >= 1024);
    await api('stream-kill', { sid: r.session.sid });
  });
} finally {
  await core.close();
}

console.log(results.join('\n'));
console.log(`ENGINE ${failed ? 'FAIL' : 'PASS'} (${results.length - failed} passed, ${failed} failed)`);
process.exit(failed ? 1 : 0);
