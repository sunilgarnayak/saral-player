// Live TV integration test: playlist parsing, cache behaviour, per-channel HTTP headers through ffprobe/ffmpeg/core.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateFixtures, FIXTURES } from './fixtures.mjs';
import { parseLiveM3u, liveHeadersFrom, fetchLiveSource, readLiveCache, liveSources, sanitizeHeaderValue, LIVE_MAX_BYTES } from '../lib/livetv.js';
import * as tools from '../lib/tools.js';
import { createCore } from '../lib/core.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
let failed = 0;
async function test(name, fn) {
  try { await fn(); results.push('ok ' + name); }
  catch (e) { failed++; results.push('FAIL ' + name + ' :: ' + (e && e.message)); }
}

const SAMPLE = `#EXTM3U x-tvg-url="https://example.com/epg.xml"
#EXTINF:-1 tvg-id="a.in@SD" tvg-logo="https://img.example/a.png" group-title="News",Alpha, One (1080p)
#EXTVLCOPT:http-user-agent=TestAgent/1.0
#EXTVLCOPT:http-referrer=https://ref.example/page
https://stream.example/a/master.m3u8
#EXTINF:-1 tvg-logo="javascript:alert(1)" group-title="",No Group, No Logo
http://stream.example/b.m3u8
#EXTINF:-1 tvg-id="a.in@SD" group-title="News",Alpha duplicate
https://stream.example/a/master.m3u8
#EXTINF:-1 group-title="Music",Bad referer
#EXTVLCOPT:http-referrer=ftp://bad.example/
#EXTVLCOPT:http-user-agent=UA with spaces
https://stream.example/c.m3u8
#EXTINF:-1 group-title="Other",Non http
rtmp://stream.example/live
#EXTINF:-1,After group
#EXTGRP:Sports
https://stream.example/d.m3u8
`;

await test('parseLiveM3u reads names, attributes, EXTVLCOPT and EXTGRP; drops logos that are not http(s)', () => {
  const ch = parseLiveM3u(SAMPLE);
  assert.equal(ch.length, 4);
  assert.deepEqual(ch.map((c) => c.name), ['Alpha, One (1080p)', 'No Group, No Logo', 'Bad referer', 'After group']);
  assert.equal(ch[0].group, 'News'); assert.equal(ch[0].logo, 'https://img.example/a.png');
  assert.equal(ch[0].ua, 'TestAgent/1.0'); assert.equal(ch[0].referer, 'https://ref.example/page');
  assert.equal(ch[1].group, 'Other'); assert.equal(ch[1].logo, ''); assert.equal(ch[1].ua, undefined);
  assert.equal(ch[2].referer, undefined); assert.equal(ch[2].ua, 'UA with spaces');
  assert.equal(ch[3].group, 'Sports');
});

await test('parseLiveM3u caps channel count', () => {
  const big = Array.from({ length: 5200 }, (_, i) => `#EXTINF:-1,Ch ${i}\nhttps://s.example/${i}.m3u8`).join('\n');
  assert.equal(parseLiveM3u(big).length, 5000);
});

await test('liveHeadersFrom + sanitizeHeaderValue strip control characters', () => {
  const map = liveHeadersFrom(parseLiveM3u(SAMPLE));
  assert.deepEqual(map.get('https://stream.example/a/master.m3u8'), { userAgent: 'TestAgent/1.0', referer: 'https://ref.example/page' });
  assert.equal(map.has('http://stream.example/b.m3u8'), false);
  assert.equal(sanitizeHeaderValue('A\r\nB\0C'), 'ABC');
});

await test('fetchLiveSource downloads once, then serves the cache and honours force/stale', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saral-livetv-'));
  let calls = 0;
  const fetchFn = async () => { calls++; return new Response(SAMPLE, { status: 200 }); };
  const r1 = await fetchLiveSource(dir, 'in', { fetchFn });
  assert.equal(r1.cached, false); assert.equal(r1.channels.length, 4); assert.equal(r1.stale, false);
  const r2 = await fetchLiveSource(dir, 'in', { fetchFn });
  assert.equal(r2.cached, true); assert.equal(calls, 1);
  assert.equal((await fetchLiveSource(dir, 'in', { fetchFn, force: true })).cached, true, 'force is throttled for 60 s');
  const file = path.join(dir, 'livetv', 'in.json');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  j.fetchedAt = Date.now() - 25 * 60 * 60 * 1000;
  fs.writeFileSync(file, JSON.stringify(j));
  const old = await fetchLiveSource(dir, 'in', { fetchFn });
  assert.equal(old.cached, true); assert.equal(old.stale, true);
  const fresh = await fetchLiveSource(dir, 'in', { fetchFn, force: true });
  assert.equal(fresh.cached, false); assert.equal(calls, 2);
  const src = liveSources(dir).find((s) => s.id === 'in');
  assert.equal(src.count, 4);
  assert.ok(readLiveCache(dir, 'in'));
});

await test('fetchLiveSource reports HTTP errors, empty playlists and unknown lineups', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saral-livetv-'));
  await assert.rejects(() => fetchLiveSource(dir, 'in', { fetchFn: async () => new Response('no', { status: 503 }) }), /HTTP 503/);
  await assert.rejects(() => fetchLiveSource(dir, 'in', { fetchFn: async () => new Response('#EXTM3U\n', { status: 200 }) }), /no playable http/);
  await assert.rejects(() => fetchLiveSource(dir, 'in', { fetchFn: async () => new Response('x', { status: 200, headers: { 'content-length': String(LIVE_MAX_BYTES + 1) } }) }), /larger than expected/);
  await assert.rejects(() => fetchLiveSource(dir, 'nope', { fetchFn: async () => new Response(SAMPLE) }), /Unknown Live TV lineup/);
  await assert.rejects(() => fetchLiveSource(dir, 'in', { fetchFn: async () => { throw new Error('offline'); } }), /GitHub: offline/);
});

// Real HTTP server serving the HLS fixture only to requests carrying the playlist's user agent and referer.
const UA = 'SaralPlayerTestAgent/2.0';
const REF = 'https://ref.example/watch';
const hlsServer = http.createServer((req, res) => {
  const ok = req.headers['user-agent'] === UA && req.headers.referer === REF;
  if (!ok) { res.writeHead(403, { 'content-type': 'text/plain' }); res.end('forbidden'); return; }
  const clean = decodeURIComponent((req.url || '/').split('?')[0]);
  if (!/^\/(live\.m3u8|live\d+\.ts)$/.test(clean)) { res.writeHead(404); res.end(); return; }
  const file = path.join(FIXTURES, clean.slice(1));
  if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': clean.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => hlsServer.listen(0, '127.0.0.1', resolve));
const hlsUrl = `http://127.0.0.1:${hlsServer.address().port}/live.m3u8`;

await test('probe and core playback send the channel user agent and referer; without them the host refuses', async () => {
  generateFixtures();
  await assert.rejects(() => tools.probeTarget(hlsUrl, { timeoutMs: 20000 }), /40[03]|Server returned|error/i);
  const headers = { userAgent: UA, referer: REF };
  const info = await tools.probeTarget(hlsUrl, { headers, timeoutMs: 20000 });
  assert.equal(info.isUrl, true);
  assert.ok(info.video.length >= 1 && info.audio.length >= 1);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saral-livetv-core-'));
  const token = 'livetv-token-123';
  const core = createCore({
    userDataDir, publicDir: path.join(root, 'public'), token,
    urlHeaders: (t) => (t === hlsUrl ? headers : null),
  });
  const port = await core.listen();
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/play`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-saral-token': token },
      body: JSON.stringify({ target: hlsUrl }),
    });
    const j = await r.json();
    assert.equal(r.status, 200, j.error || 'play failed');
    assert.equal(j.decision.mode, 'remux');
    assert.ok(j.session && j.session.sid);
    const sr = await fetch(`http://127.0.0.1:${port}${j.session.url}`, { signal: AbortSignal.timeout(20000) });
    assert.equal(sr.status, 200);
    const reader = sr.body.getReader();
    let got = Buffer.alloc(0);
    while (got.length < 2048) {
      const { value, done } = await reader.read();
      if (done) break;
      got = Buffer.concat([got, Buffer.from(value)]);
    }
    await reader.cancel().catch(() => {});
    assert.ok(got.length >= 1024, 'expected fMP4 bytes from the HLS stream');
  } finally {
    await core.close();
  }
});
try { hlsServer.close(); hlsServer.closeAllConnections?.(); } catch {}

for (const line of results) console.log(line);
if (failed) { console.error(`LIVETV FAIL (${failed} failed, ${results.length - failed} passed)`); process.exit(1); }
console.log(`LIVETV PASS (${results.length} passed)`);
