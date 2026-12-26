// Application core: wires store, probe, streaming, subtitles, thumbnails and the HTTP actions.
// Used by both the Electron main process and the engine tests.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decideMode } from './probe.js';
import * as tools from './tools.js';
import { createStreamManager } from './stream.js';
import { createAudioTools } from './audio.js';
import { parseSubtitle, matchSidecars, langFromFilename, toSrt } from './subtitles.js';
import { createStore } from './store.js';
import { toM3u, parseM3u } from './m3u.js';
import { createAppServer } from './server.js';
import { encodeTarget, isUrl, stripUserinfo, titleFromPath } from './util.js';

function err(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

export function createCore({ userDataDir, publicDir, token, ffmpeg = tools.resolveFfmpeg(), ffprobe = tools.resolveFfprobe(), sqlite = true, urlHeaders = null }) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const thumbsDir = path.join(userDataDir, 'thumbs');
  fs.mkdirSync(thumbsDir, { recursive: true });
  const store = createStore(userDataDir, { sqlite });
  const streams = createStreamManager({ ffmpeg });
  const audio = createAudioTools({ ffmpeg, thumbsDir });
  const actions = {};
  const define = (name, fn) => { actions[name] = fn; };

  const resolveTarget = (t) => tools.validateTarget(t);

  // ---- probe / play ----
  async function probeWithDecision(target, { audioIndex = 0, hevcOk = false, headersOverride = null } = {}) {
    let headers = headersOverride;
    if (!headers && isUrl(target) && typeof urlHeaders === 'function') { try { headers = urlHeaders(target) || null; } catch { headers = null; } }
    const info = await tools.probeTarget(target, { ffprobe, headers });
    return { info, decision: decideMode(info, { audioIndex, hevcOk }), headers };
  }

  define('probe', async ({ target, audioIndex = 0, hevcOk = false, headers = null }) => {
    const t = resolveTarget(target);
    const r = await probeWithDecision(t, { audioIndex, hevcOk, headersOverride: headers || null });
    return { info: r.info, decision: r.decision, sidecars: sidecarsFor(r.info) };
  });

  define('play', async ({ target, start = 0, audioIndex = 0, hevcOk = false, headers = null, hw = true, forceTranscode = false }) => {
    const t = resolveTarget(target);
    const { info, decision: baseDecision, headers: liveHdrs } = await probeWithDecision(t, { audioIndex, hevcOk, headersOverride: headers || null });
    const useHeaders = headers || liveHdrs;
    const s = Math.max(0, Number(start) || 0);
    // Recovery paths: a failing remux gets retried as transcode (broken containers), and
    // transcodes may use a GPU encoder when one initialises successfully on this machine.
    let decision = baseDecision;
    if (forceTranscode && decision.mode !== 'transcode') {
      decision = { ...decision, mode: 'transcode', audioTranscode: decision.audioTranscode, reason: 'recovery' };
    }
    let hwEncoder = null;
    if (decision.mode === 'transcode' && hw && !decision.audioOnly) {
      try { const detected = await tools.hwEncode(ffmpeg); if (detected && detected.encoder) hwEncoder = detected.encoder; } catch {}
    }
    decision = { ...decision, hwUsed: !!hwEncoder };
    let session;
    if (decision.mode === 'direct') {
      session = {
        sid: null, mode: 'direct', baseTime: 0, live: info.isLive,
        url: `/media?p=${encodeTarget(t)}&t=${token}`,
      };
    } else {
      const st = streams.play({
        target: t, mode: decision.mode, start: s, audioRel: decision.audioIndex,
        audioTranscode: decision.mode === 'transcode' ? true : decision.audioTranscode, audioOnly: decision.audioOnly, noAudio: decision.noAudio,
        headers: useHeaders, aacAdts: decision.aacAdts, hwEncoder,
      });
      session = { sid: st.sid, mode: st.mode, baseTime: st.baseTime, live: info.isLive, url: `/stream/${st.sid}?t=${token}` };
    }
    return { info, decision, session };
  });

  define('stream-status', async ({ sid }) => streams.status(String(sid || '')));
  define('stream-kill', async ({ sid }) => ({ killed: streams.kill(String(sid || '')) }));

  // ---- subtitles ----
  function sidecarsFor(info) {
    if (info.isUrl) return [];
    const dir = path.dirname(info.target);
    const stem = path.basename(info.target, path.extname(info.target));
    let files = [];
    try { files = fs.readdirSync(dir); } catch { return []; }
    return matchSidecars(stem, files).map((file) => {
      const p = path.join(dir, file);
      return { kind: 'sidecar', file, path: p, ext: path.extname(file).slice(1).toLowerCase(), lang: langFromFilename(file, stem) };
    });
  }

  define('subs.sidecars', async ({ target }) => {
    const info = await tools.probeTarget(target, { ffprobe });
    return { tracks: sidecarsFor(info) };
  });

  define('subs.read', async ({ file }) => {
    const f = resolveTarget(file);
    const ext = path.extname(f).slice(1).toLowerCase();
    if (!['srt', 'vtt', 'ass', 'ssa'].includes(ext)) throw err('Unsupported subtitle file type');
    const text = fs.readFileSync(f, 'utf8');
    return { cues: parseSubtitle(text, ext).cues, file: path.basename(f) };
  });

  define('subs.extract', async ({ target, rel = 0 }) => {
    const t = resolveTarget(target);
    const r = await tools.runCapture(ffmpeg, (await import('./ffargs.js')).extractSubArgs(t, rel), { timeoutMs: 60000 });
    if (r.code !== 0) throw err('Could not extract subtitle: ' + r.stderr.trim().split(/\r?\n/).pop());
    const cues = parseSubtitle(r.stdout.toString('utf8'), 'srt').cues;
    return { cues, srt: toSrt(cues) };
  });

  // ---- thumbnails / loudness ----
  define('thumb.get', async ({ target, at = 0, width = 320 }) => {
    const t = resolveTarget(target);
    const w = Math.min(1280, Math.max(64, Math.round(Number(width) || 320)));
    const key = crypto.createHash('sha1').update(`${t}|${Number(at).toFixed(2)}|${w}`).digest('hex');
    const cacheFile = path.join(thumbsDir, key + '.jpg');
    if (fs.existsSync(cacheFile)) return { buffer: fs.readFileSync(cacheFile), cached: true };
    const buffer = await audio.thumbnail(t, Math.max(0, Number(at) || 0), w);
    try { fs.writeFileSync(cacheFile, buffer); } catch {}
    return { buffer, cached: false };
  });

  define('loudness', async ({ target, audioRel = 0, force = false }) => {
    const t = resolveTarget(target);
    if (!force) {
      const cached = store.loudnessGet(t);
      if (cached !== null && Number.isFinite(cached)) return { lufs: cached, cached: true };
    }
    const lufs = await audio.loudness(t, audioRel);
    store.loudnessSet(t, lufs);
    return { lufs, cached: false };
  });

  // ---- store ----
  define('history.list', async ({ limit } = {}) => ({ items: store.historyList(limit || 100) }));
  define('history.get', async ({ path: p }) => ({ item: store.historyGet(String(p || '')) }));
  define('history.save', async ({ entry, opts } = {}) => {
    if (!entry || typeof entry.path !== 'string') throw err('Missing history entry path');
    store.historySave({ ...entry, path: stripUserinfo(entry.path) }, opts || {});
    return { item: store.historyGet(stripUserinfo(entry.path)) };
  });
  define('history.remove', async ({ path: p }) => { store.historyRemove(String(p || '')); return { ok: true }; });
  define('history.clear', async () => { store.historyClear(); return { ok: true }; });

  define('bookmarks.list', async ({ path: p } = {}) => ({ items: store.bookmarkList(p || undefined) }));
  define('bookmarks.add', async (b) => {
    if (!b || typeof b.path !== 'string') throw err('Missing bookmark path');
    return { item: store.bookmarkAdd({ ...b, path: stripUserinfo(b.path) }) };
  });
  define('bookmarks.update', async ({ id, patch } = {}) => ({ item: store.bookmarkUpdate(Number(id), patch || {}) }));
  define('bookmarks.remove', async ({ id }) => { store.bookmarkRemove(Number(id)); return { ok: true }; });

  define('queue.get', async () => ({ paths: store.queueGet() }));
  define('queue.save', async ({ paths } = {}) => { store.queueSave((paths || []).map((p) => stripUserinfo(String(p)))); return { ok: true }; });

  define('playlists.list', async () => ({ items: store.playlistList() }));
  define('playlists.save', async ({ name, items } = {}) => {
    const n = String(name || '').trim();
    if (!n) throw err('Playlist name is required');
    return { id: store.playlistSave(n.slice(0, 120), (items || []).map((p) => stripUserinfo(String(p)))) };
  });
  define('playlists.delete', async ({ id }) => { store.playlistDelete(Number(id)); return { ok: true }; });

  // ---- m3u ----
  define('m3u.export', async ({ items, paths } = {}) => ({ text: toM3u(items || paths || []) }));
  define('m3u.parse', async ({ text } = {}) => ({ paths: parseM3u(text || '') }));

  // ---- misc ----
  define('info.target', async ({ target }) => {
    const t = resolveTarget(target);
    return { target: t, displayTarget: stripUserinfo(t), title: titleFromPath(isUrl(t) ? stripUserinfo(t) : t), isUrl: isUrl(t) };
  });
  define('tools.status', async () => ({
    ffmpeg, ffprobe, asr: tools.asrStatus(userDataDir),
  }));
  define('protocols', async () => ({ protocols: await tools.ffmpegProtocols(ffmpeg) }));
  define('asr.ensure', async (_body, ctx) => {
    const r = await tools.ensureAsr(userDataDir, (p) => { if (ctx?.emit) ctx.emit('asr-progress', p); });
    return r;
  });

  const server = createAppServer({
    rootDir: publicDir, token, handlers: actions, streamManager: streams,
  });
  let port = 0;

  return {
    token, store, streams, actions, thumbsDir,
    async handle(action, body, ctx) {
      const fn = actions[action];
      if (!fn) throw err('Unknown action: ' + action, 404);
      return fn(body || {}, ctx || {});
    },
    async listen(p = 0) { port = await server.listen(p); return port; },
    get port() { return port; },
    async protocols() { return tools.ffmpegProtocols(ffmpeg); },
    async close() {
      await server.close();
      try { store.close(); } catch {}
    },
  };
}
