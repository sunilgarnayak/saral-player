// Unit tests for pure libraries (no Electron, no network).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (p) => import('file:///' + path.join(root, 'lib', p).replace(/\\/g, '/'));
let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; }
  catch (e) { failures.push({ name, error: e }); }
}

const util = await load('util.js');
const probe = await load('probe.js');
const ffargs = await load('ffargs.js');
const subs = await load('subtitles.js');
const m3u = await load('m3u.js');
const store = await load('store.js');

// ---------- util ----------
await test('formatTime formats mm:ss and h:mm:ss', () => {
  assert.equal(util.formatTime(0), '0:00');
  assert.equal(util.formatTime(65), '1:05');
  assert.equal(util.formatTime(3661), '1:01:01');
  assert.equal(util.formatTime(-5), '0:00');
  assert.equal(util.formatTime(Infinity), '--:--');
  assert.equal(util.formatTime(NaN), '--:--');
});
await test('parseTime parses h:mm:ss, mm:ss and seconds; rejects junk', () => {
  assert.equal(util.parseTime('1:02:03'), 3723);
  assert.equal(util.parseTime('02:03'), 123);
  assert.equal(util.parseTime('90'), 90);
  assert.ok(Number.isNaN(util.parseTime('abc')));
  assert.ok(Number.isNaN(util.parseTime('')));
});
await test('stripUserinfo removes credentials from URLs only', () => {
  assert.equal(util.stripUserinfo('rtsp://user:pass@example.com/live'), 'rtsp://example.com/live');
  assert.equal(util.stripUserinfo('http://example.com/a?b=1'), 'http://example.com/a?b=1');
  assert.equal(util.stripUserinfo('C:\\Movies\\film.mp4'), 'C:\\Movies\\film.mp4');
});
await test('isUrl and encode/decodeTarget round-trip unicode paths', () => {
  assert.equal(util.isUrl('https://x.test/a'), true);
  assert.equal(util.isUrl('rtsp://host/x'), true);
  assert.equal(util.isUrl('C:\\video.mp4'), false);
  const p = 'C:\\Movies\\Ünïcode #1 100% ?.mkv';
  assert.equal(util.decodeTarget(util.encodeTarget(p)), p);
});
await test('titleFromPath strips extension and credentials; sanitizeFilename', () => {
  assert.equal(util.titleFromPath('C:\\Movies\\Big Buck Bunny.mp4'), 'Big Buck Bunny');
  assert.equal(util.titleFromPath('rtsp://u:p@cam.local:554/stream1'), 'cam.local/stream1');
  assert.equal(util.sanitizeFilename('a<b>c:"d"/e\\f|g?h*i'), 'a_b_c_d_e_f_g_h_i');
});

// ---------- probe / decideMode ----------
const info = (over = {}) => ({
  isUrl: false, ext: 'mp4', formatName: 'mov,mp4,m4a,3gp,3g2,mj2', duration: 120, isLive: false,
  video: [{ index: 0, rel: 0, codec: 'h264', pixFmt: 'yuv420p', width: 1280, height: 720, fps: 30 }],
  audio: [{ index: 1, rel: 0, codec: 'aac', channels: 2, lang: 'eng', title: '', default: true }],
  subtitle: [], chapters: [], isAudioOnly: false, ...over,
});
await test('decideMode: mp4 h264+aac local is direct', () => {
  const d = probe.decideMode(info());
  assert.equal(d.mode, 'direct');
});
await test('decideMode: mkv h264+aac needs remux with audio copy', () => {
  const d = probe.decideMode(info({ ext: 'mkv', formatName: 'matroska,webm' }));
  assert.equal(d.mode, 'remux');
  assert.equal(d.audioTranscode, false);
});
await test('decideMode: mkv h264+ac3 remuxes video and transcodes audio', () => {
  const d = probe.decideMode(info({ ext: 'mkv', formatName: 'matroska,webm', audio: [{ index: 1, rel: 0, codec: 'ac3', channels: 6 }] }));
  assert.equal(d.mode, 'remux');
  assert.equal(d.audioTranscode, true);
});
await test('decideMode: avi mpeg4 transcode', () => {
  const d = probe.decideMode(info({ ext: 'avi', formatName: 'avi', video: [{ index: 0, rel: 0, codec: 'mpeg4', width: 320, height: 240 }], audio: [{ index: 1, rel: 0, codec: 'mp3', channels: 2 }] }));
  assert.equal(d.mode, 'transcode');
});
await test('decideMode: multi-audio mp4 goes through remux so tracks can switch', () => {
  const d = probe.decideMode(info({ audio: [{ index: 1, rel: 0, codec: 'aac' }, { index: 2, rel: 1, codec: 'aac' }] }));
  assert.equal(d.mode, 'remux');
  assert.equal(d.audioIndex, 0);
  assert.equal(probe.decideMode(info({ audio: [{ index: 1, rel: 0, codec: 'aac' }, { index: 2, rel: 1, codec: 'ac3' }] }), { audioIndex: 1 }).audioTranscode, true);
});
await test('decideMode: hevc transcodes unless hevcOk, then direct/remux', () => {
  const hevc = info({ video: [{ index: 0, rel: 0, codec: 'hevc', width: 1920, height: 1080 }] });
  assert.equal(probe.decideMode(hevc).mode, 'transcode');
  assert.equal(probe.decideMode(hevc, { hevcOk: true }).mode, 'direct');
  assert.equal(probe.decideMode({ ...hevc, ext: 'mkv', formatName: 'matroska,webm' }, { hevcOk: true }).mode, 'remux');
});
await test('decideMode: audio-only flac direct, wma transcode, flac-in-mkv remux', () => {
  const flac = info({ ext: 'flac', formatName: 'flac', video: [], audio: [{ rel: 0, codec: 'flac', channels: 2 }], isAudioOnly: true });
  assert.equal(probe.decideMode(flac).mode, 'direct');
  const wma = info({ ext: 'wma', formatName: 'asf', video: [], audio: [{ rel: 0, codec: 'wmav2', channels: 2 }], isAudioOnly: true });
  assert.equal(probe.decideMode(wma).mode, 'transcode');
  const mka = info({ ext: 'mka', formatName: 'matroska,webm', video: [], audio: [{ rel: 0, codec: 'flac', channels: 2 }], isAudioOnly: true });
  assert.equal(probe.decideMode(mka).mode, 'remux');
});
await test('decideMode: network URL never direct', () => {
  const d = probe.decideMode(info({ isUrl: true, ext: '', formatName: 'mov,mp4,m4a,3gp,3g2,mj2' }));
  assert.equal(d.mode, 'remux');
  const live = probe.decideMode(info({ isUrl: true, duration: 0, isLive: true }));
  assert.equal(live.mode, 'remux');
});
await test('normalizeProbe builds MediaInfo with relative indices, fps and chapters', () => {
  const raw = {
    format: { format_name: 'matroska,webm', format_long_name: 'Matroska', duration: '60.5', bit_rate: '1000', size: '5000', tags: { title: 'Film' } },
    streams: [
      { index: 0, codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '24000/1001', pix_fmt: 'yuv420p', tags: { language: 'und' } },
      { index: 1, codec_type: 'audio', codec_name: 'ac3', channels: 6, channel_layout: '5.1(side)', sample_rate: '48000', tags: { language: 'eng', title: 'English' }, disposition: { default: 1 } },
      { index: 2, codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '48000', tags: { language: 'hin', title: 'Hindi' } },
      { index: 3, codec_type: 'subtitle', codec_name: 'subrip', tags: { language: 'eng', title: 'English' }, disposition: { default: 1 } },
      { index: 4, codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle', tags: { language: 'eng' } },
    ],
    chapters: [{ start_time: '0', end_time: '10', tags: { title: 'Intro' } }],
  };
  const m = probe.normalizeProbe(raw, 'C:\\x\\film.mkv');
  assert.equal(m.title, 'Film');
  assert.equal(m.duration, 60.5);
  assert.ok(Math.abs(m.video[0].fps - 23.976) < 0.01);
  assert.equal(m.audio[0].title, 'English');
  assert.equal(m.audio[1].rel, 1);
  assert.equal(m.subtitle[0].bitmap, false);
  assert.equal(m.subtitle[1].bitmap, true);
  assert.equal(m.chapters[0].title, 'Intro');
  assert.equal(m.isAudioOnly, false);
  assert.equal(m.isLive, false);
  const live = probe.normalizeProbe({ format: { format_name: 'hls', duration: 'N/A' }, streams: raw.streams.slice(0, 3) }, 'http://x/live.m3u8');
  assert.equal(live.isLive, true);
  assert.equal(live.title, 'x/live.m3u8');
});

// ---------- ffargs ----------
await test('buildPlayArgs: remux copies video, transcodes audio only when asked, ss before -i', () => {
  const a = ffargs.buildPlayArgs({ target: 'C:\\v\\a.mkv', mode: 'remux', start: 12.5, audioRel: 1, audioTranscode: true });
  assert.equal(a[a.indexOf('-ss') + 1], '12.5');
  assert.ok(a.indexOf('-ss') < a.indexOf('-i'));
  assert.equal(a[a.indexOf('-i') + 1], 'C:\\v\\a.mkv');
  assert.deepEqual(a.slice(a.indexOf('-c:v'), a.indexOf('-c:v') + 2), ['-c:v', 'copy']);
  assert.deepEqual(a.slice(a.indexOf('-c:a'), a.indexOf('-c:a') + 2), ['-c:a', 'aac']);
  assert.ok(a.includes('0:a:1'));
  assert.ok(a.includes('frag_keyframe+empty_moov+default_base_moof'));
  assert.equal(a[a.length - 1], 'pipe:1');
  const b = ffargs.buildPlayArgs({ target: 't.mp4', mode: 'remux', audioRel: 0, audioTranscode: false, noAudio: true });
  assert.ok(!b.includes('-c:a'));
  assert.ok(!b.includes('-ss'));
});
await test('buildPlayArgs: transcode uses libx264 + aac, audio-only has -vn and no video codec', () => {
  const a = ffargs.buildPlayArgs({ target: 'C:\\v\\a.avi', mode: 'transcode', start: -3, audioRel: 0 });
  assert.equal(a[a.indexOf('-c:v') + 1], 'libx264');
  assert.equal(a[a.indexOf('-c:a') + 1], 'aac');
  assert.ok(!a.includes('-ss'));
  const b = ffargs.buildPlayArgs({ target: 'a.wma', mode: 'transcode', audioOnly: true, audioRel: 0 });
  assert.ok(b.includes('-vn'));
  assert.ok(!b.includes('-c:v'));
  assert.equal(b[b.indexOf('-c:a') + 1], 'aac');
});
await test('helper ffmpeg args clamp numbers and build expected shapes', () => {
  const t = ffargs.thumbArgs('C:\\v\\a.mp4', -5, 99999);
  assert.ok(t.includes('-ss') && t[t.indexOf('-ss') + 1] === '0');
  assert.ok(t.some((x) => x === 'scale=1280:-2'));
  assert.equal(t[t.length - 1], 'pipe:1');
  const l = ffargs.loudnessArgs('a.mp4', 2);
  assert.ok(l.includes('0:a:2') && l.includes('ebur128=framelog=quiet'));
  assert.equal(ffargs.extractSubArgs('a.mkv', 1).join(' ').includes('0:s:1'), true);
  assert.ok(ffargs.extractWavArgs('a.mp4', 'out.wav').includes('16000'));
});

// ---------- subtitles ----------
const SRT_TXT = '\uFEFF1\r\n00:00:00,500 --> 00:00:02,000\r\n<i>Hello</i> &amp; welcome\r\n\r\n2\r\n00:00:02,500 --> 00:00:04,500\r\nLine one\r\nLine two\r\n';
const VTT_TXT = 'WEBVTT\n\nNOTE something\nignored\n\n00:00.500 --> 00:02.000 align:start\n<v Bob>Hello</v>\n\ncue-2\n00:00:02.500 --> 00:00:04.500\nSecond\n';
const ASS_TXT = fs.readFileSync(path.join(root, 'test', 'fixtures', 'ext.ass'), 'utf8');
await test('parseSubtitle: SRT with BOM/CRLF/tags/entities', () => {
  const { cues } = subs.parseSubtitle(SRT_TXT, 'srt');
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 0.5);
  assert.equal(cues[0].end, 2);
  assert.equal(cues[0].text, 'Hello & welcome');
  assert.equal(cues[1].text, 'Line one\nLine two');
});
await test('parseSubtitle: WebVTT skips NOTE/id and strips voice tags', () => {
  const { cues } = subs.parseSubtitle(VTT_TXT, 'vtt');
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 0.5);
  assert.equal(cues[0].text, 'Hello');
  assert.equal(cues[1].start, 2.5);
  assert.equal(cues[1].text, 'Second');
});
await test('parseSubtitle: ASS strips override blocks, converts \\N, centiseconds', () => {
  const { cues } = subs.parseSubtitle(ASS_TXT, 'ass');
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 0.5);
  assert.equal(cues[0].end, 2);
  assert.equal(cues[0].text, 'Hello from ASS\nsecond line');
  assert.equal(cues[1].text, 'Second ASS cue');
});
await test('toSrt round-trips through parseSubtitle', () => {
  const s = subs.toSrt([{ start: 1.25, end: 3.5, text: 'A\nB' }]);
  assert.ok(s.startsWith('1\n00:00:01,250 --> 00:00:03,500\nA\nB'));
  const back = subs.parseSubtitle(s, 'srt');
  assert.deepEqual(back.cues, [{ start: 1.25, end: 3.5, text: 'A\nB' }]);
});
await test('cueAt honours offset and overlapping cues', () => {
  const cues = [{ start: 1, end: 3, text: 'one' }, { start: 2, end: 4, text: 'two' }, { start: 5, end: 6, text: 'three' }];
  assert.deepEqual(subs.cueAt(cues, 2.5).map((c) => c.text), ['one', 'two']);
  assert.deepEqual(subs.cueAt(cues, 1.5, 1).map((c) => c.text), []);
  assert.deepEqual(subs.cueAt(cues, 2.5, 1).map((c) => c.text), ['one']);
  assert.deepEqual(subs.cueAt(cues, 2.5, -1).map((c) => c.text), ['two']);
  assert.deepEqual(subs.cueAt(cues, 4.5, -1).map((c) => c.text), ['three']);
  assert.deepEqual(subs.cueAt(cues, 0, 5), []);
});
await test('matchSidecars finds exact and language-tagged files, sorted', () => {
  const files = ['Movie.mkv', 'movie.en.srt', 'Movie.srt', 'movie.hi.ass', 'movie - commentary.vtt', 'movie2.srt', 'movie.notes.txt', 'other.srt'];
  assert.deepEqual(subs.matchSidecars('movie', files), ['Movie.srt', 'movie.en.srt', 'movie - commentary.vtt', 'movie.hi.ass']);
  assert.deepEqual(subs.matchSidecars('film', files), []);
});
await test('langFromFilename labels tagged files', () => {
  assert.equal(subs.langFromFilename('movie.en.srt', 'movie'), 'EN');
  assert.equal(subs.langFromFilename('movie.srt', 'movie'), '');
  assert.equal(subs.langFromFilename('movie - commentary.vtt', 'movie'), 'commentary');
});

// ---------- m3u ----------
await test('m3u round-trip keeps unicode paths and URLs', () => {
  const s = m3u.toM3u([{ path: 'C:\\Films\\Ünïcode 100%.mp4' }, { path: 'http://x.test/a.m3u8', title: 'Live' }]);
  assert.ok(s.startsWith('#EXTM3U'));
  assert.deepEqual(m3u.parseM3u(s), ['C:\\Films\\Ünïcode 100%.mp4', 'http://x.test/a.m3u8']);
});

// ---------- store ----------
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'saral-player-unit-')); }
for (const mode of [{ sqlite: true }, { sqlite: false }]) {
  const label = mode.sqlite ? 'sqlite' : 'json';
  await test(`store(${label}): history upsert, resume, completion, ordering`, () => {
    const dir = tmpDir();
    const s = store.createStore(dir, mode);
    s.historySave({ path: 'C:\\a.mp4', title: 'A', duration: 100, position: 30, playedAt: 1000 });
    let h = s.historyGet('C:\\a.mp4');
    assert.equal(h.position, 30);
    assert.equal(h.playCount, 1);
    s.historySave({ path: 'C:\\a.mp4', title: 'A', duration: 100, position: 45, playedAt: 1000 });
    h = s.historyGet('C:\\a.mp4');
    assert.equal(h.position, 45);
    assert.equal(h.playCount, 1);
    s.historySave({ path: 'C:\\a.mp4', title: 'A', duration: 100, position: 0, playedAt: 2000 }, { newPlay: true });
    h = s.historyGet('C:\\a.mp4');
    assert.equal(h.playCount, 2);
    assert.equal(h.playedAt, 2000);
    s.historySave({ path: 'C:\\b.mp4', title: 'B', duration: 60, position: 10, playedAt: 3000 });
    s.historySave({ path: 'C:\\a.mp4', title: 'A', duration: 100, position: 44, playedAt: 4000, completed: true });
    h = s.historyGet('C:\\a.mp4');
    assert.equal(h.completed, true);
    assert.equal(h.position, 0);
    assert.deepEqual(s.historyList().map((x) => x.path), ['C:\\a.mp4', 'C:\\b.mp4']);
    s.historyRemove('C:\\a.mp4');
    assert.equal(s.historyGet('C:\\a.mp4'), null);
    s.historyClear();
    assert.equal(s.historyList().length, 0);
    s.close();
  });
  await test(`store(${label}): bookmarks CRUD + thumb + update`, () => {
    const s = store.createStore(tmpDir(), mode);
    const b = s.bookmarkAdd({ path: 'C:\\a.mp4', at: 65.5, label: 'Scene', note: 'n', thumb: 't.jpg', createdAt: 10 });
    assert.ok(b.id > 0);
    assert.equal(s.bookmarkList('C:\\a.mp4').length, 1);
    s.bookmarkUpdate(b.id, { label: 'Renamed', note: 'x' });
    assert.equal(s.bookmarkList()[0].label, 'Renamed');
    assert.equal(s.bookmarkList('C:\\other.mp4').length, 0);
    s.bookmarkRemove(b.id);
    assert.equal(s.bookmarkList().length, 0);
    s.close();
  });
  await test(`store(${label}): queue, playlists, loudness, persistence`, () => {
    const dir = tmpDir();
    let s = store.createStore(dir, mode);
    s.queueSave(['C:\\a.mp4', 'C:\\b.mp4']);
    assert.deepEqual(s.queueGet(), ['C:\\a.mp4', 'C:\\b.mp4']);
    s.playlistSave('Favourites', ['C:\\a.mp4']);
    s.playlistSave('Favourites', ['C:\\a.mp4', 'C:\\b.mp4']);
    assert.equal(s.playlistList().length, 1);
    assert.deepEqual(s.playlistList()[0].items, ['C:\\a.mp4', 'C:\\b.mp4']);
    const id = s.playlistList()[0].id;
    s.playlistDelete(id);
    assert.equal(s.playlistList().length, 0);
    assert.equal(s.loudnessGet('C:\\a.mp4'), null);
    s.loudnessSet('C:\\a.mp4', -23.4);
    assert.equal(s.loudnessGet('C:\\a.mp4'), -23.4);
    s.close();
    s = store.createStore(dir, mode);
    assert.deepEqual(s.queueGet(), ['C:\\a.mp4', 'C:\\b.mp4']);
    assert.equal(s.loudnessGet('C:\\a.mp4'), -23.4);
    s.close();
  });
}

// ---------- hardware + recovery + UNC + yt-dlp ----------
const tools = await load('tools.js');
const ytdlp = await load('ytdlp.js');

await test('validateTarget accepts Windows UNC paths (SMB shares) and rtsp schemes', () => {
  // UNC is scheme-valid: failure is the existence check, never the scheme check.
  assert.throws(() => tools.validateTarget('\\\\SERVER\\media\\film.mkv'), /File not found/);
  assert.throws(() => tools.validateTarget('foo://bar/baz'), /Unsupported URL scheme/);
  const rtsp = tools.validateTarget('rtsp://cam.example:554/stream');
  assert.ok(rtsp.startsWith('rtsp://'));
});

await test('yt-dlp pickFormat prefers progressive http(s) formats over HLS/DASH', () => {
  const info = { formats: [
    { format_id: 'hls', url: 'https://x/master.m3u8', protocol: 'm3u8_native', vcodec: 'avc1', height: 1080, tbr: 5000 },
    { format_id: 'dash', url: 'https://x/manifest.mpd', protocol: 'dash', vcodec: 'avc1', height: 1080 },
    { format_id: '720p', url: 'https://x/v.mp4', protocol: 'https', vcodec: 'avc1', acodec: 'mp4a', height: 720, tbr: 2000, filesize: 100 },
    { format_id: 'audio-only', url: 'https://x/a.m4a', protocol: 'https', vcodec: 'none', acodec: 'mp4a', tbr: 128 },
  ] };
  const pick = ytdlp.pickFormat(info);
  assert.equal(pick.formatId, '720p');
  assert.equal(pick.url, 'https://x/v.mp4');
  assert.equal(ytdlp.pickFormat({ formats: [{ url: 'https://x/live.m3u8', protocol: 'm3u8' }] }), null);
  assert.equal(ytdlp.pickFormat(null), null);
});

console.log(`UNIT ${failures.length ? 'FAIL' : 'PASS'} (${passed} passed, ${failures.length} failed)`);
for (const f of failures) {
  console.error('\n✗ ' + f.name + '\n  ' + String(f.error && f.error.stack || f.error).split('\n').slice(0, 6).join('\n  '));
}
process.exit(failures.length ? 1 : 0);
