// Electron main process for Saral Player.
import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, nativeImage, screen, shell } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCore } from './lib/core.js';
import { validateTarget, asrStatus, resolveFfmpeg, resolveFfprobe } from './lib/tools.js';
import { sanitizeFilename, clamp, isUrl, stripUserinfo } from './lib/util.js';
import { transcribe } from './lib/asr.js';
import { parseSubtitle } from './lib/subtitles.js';
import { LIVE_SOURCES, LIVE_ATTRIBUTION, liveSources, fetchLiveSource, liveHeadersFrom } from './lib/livetv.js';
import { ytdlpStatus, ensureYtdlp, extractUrl } from './lib/ytdlp.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const IS_TEST = !!process.env.SARAL_TEST;
const MEDIA_EXT = new Set(['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi', '.wmv', '.flv', '.ts', '.m2ts', '.mts', '.m2t', '.mpg', '.mpeg', '.mxf', '.vob', '.ogv', '.dv', '.f4v', '.asf', '.3gp',
  '.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.oga', '.opus', '.wma', '.mka']);
const SUB_EXT = new Set(['.srt', '.vtt', '.ass', '.ssa']);

if (process.env.SARAL_USER_DATA || process.env.SARAL_USERDATA) {
  app.setPath('userData', process.env.SARAL_USER_DATA || process.env.SARAL_USERDATA);
}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let win = null;
let core = null;
let serverPort = 0;
let token = '';
let settingsCache = null;
let dragPaths = new Set();
let asrAbort = null;
// Per-channel HTTP headers from the active Live TV lineup (never persisted, never sent to the renderer).
const liveHeaders = new Map();

function userDataDir() { return app.getPath('userData'); }
function settingsFile() { return path.join(userDataDir(), 'settings.json'); }
function windowStateFile() { return path.join(userDataDir(), 'window-state.json'); }

function readJson(file, fallback) {
  try { return { ...fallback, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { return { ...fallback }; }
}
function writeJsonAtomic(file, obj) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

const DEFAULT_SETTINGS = {
  theme: 'dark', reduceMotion: false, resume: true, autoplayNext: true, skipStep: 10, defaultSpeed: 1,
  sidecarSubs: true, subtitleLang: '', snapshotDir: '', snapshotFormat: 'png',
  volume: 1, muted: false, eqEnabled: false, eqPreset: 'flat', eqBands: null,
  normalize: false, nightMode: false, boost: 100, loopMode: 'off', floatOnTop: false, liveSource: 'in', hwEncode: true,
  subStyle: { family: 'Inter', size: 100, color: '#FFFFFF', bgOpacity: 0.55, outline: 1, position: 12 },
};

function loadSettings() {
  if (!settingsCache) settingsCache = readJson(settingsFile(), DEFAULT_SETTINGS);
  return settingsCache;
}
function saveSettings(patch) {
  const cur = loadSettings();
  const next = { ...cur, ...(patch && typeof patch === 'object' ? patch : {}) };
  settingsCache = next;
  writeJsonAtomic(settingsFile(), next);
  return next;
}

function defaultSnapshotDir() {
  const s = loadSettings();
  if (s.snapshotDir && fs.existsSync(s.snapshotDir)) return s.snapshotDir;
  if (IS_TEST) return path.join(userDataDir(), 'Snapshots');
  try {
    const pics = app.getPath('pictures');
    if (pics && fs.existsSync(pics)) return path.join(pics, 'Saral Player');
  } catch {}
  return path.join(userDataDir(), 'Snapshots');
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send('saral:event', { channel, payload });
}

function emitTo(channel) {
  return (name, payload) => send(channel, { name, ...payload });
}

// ---------- file helpers ----------
function existsDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }
function mediaFilesFromArgv(argv) {
  const out = [];
  for (const a of argv || []) {
    if (!a || a.startsWith('-') || a === '.' || path.resolve(a) === ROOT) continue;
    try {
      const abs = path.resolve(a);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile() && MEDIA_EXT.has(path.extname(abs).toLowerCase())) out.push(abs);
    } catch {}
  }
  return out;
}

function scanFolder(dir, limit = 3000) {
  const out = [];
  // DVD / Blu-ray folder structures: queue the title files directly instead of walking everything.
  const entries0 = (() => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } })();
  const discDir = entries0.find((e) => e.isDirectory() && /^(VIDEO_TS|BDMV)$/i.test(e.name));
  if (discDir) {
    const base = path.join(dir, discDir.name);
    const streamDir = discDir.name.toUpperCase() === 'BDMV' && existsDir(path.join(base, 'STREAM')) ? path.join(base, 'STREAM') : base;
    const files = [];
    try {
      for (const e of fs.readdirSync(streamDir, { withFileTypes: true })) {
        if (!e.isFile()) continue;
        const ext = path.extname(e.name).toLowerCase();
        if (!['.vob', '.m2ts', '.mts'].includes(ext)) continue;
        // DVD menus are the *_0.VOB files; real titles are VTS_nn_n.VOB.
        if (discDir.name.toUpperCase() === 'VIDEO_TS' && /_0\.vob$/i.test(e.name)) continue;
        let size = 0; try { size = fs.statSync(path.join(streamDir, e.name)).size; } catch {}
        files.push({ p: path.join(streamDir, e.name), size });
      }
    } catch {}
    if (discDir.name.toUpperCase() === 'VIDEO_TS') files.sort((a, b) => a.p.localeCompare(b.p, undefined, { numeric: true }));
    else files.sort((a, b) => b.size - a.size); // Blu-ray: biggest stream (the movie) first
    return files.slice(0, limit).map((f) => f.p);
  }
  const walk = (d, depth) => {
    if (depth > 8 || out.length >= limit) return;
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const e of entries) {
      if (out.length >= limit) return;
      if (e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile() && MEDIA_EXT.has(path.extname(e.name).toLowerCase())) out.push(p);
    }
  };
  walk(dir, 0);
  return out;
}

function decodeDataUrl(dataUrl, maxBytes = 40 * 1024 * 1024) {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Invalid snapshot data');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > maxBytes) throw new Error('Snapshot too large');
  return { ext: m[1] === 'jpeg' ? 'jpg' : 'png', buffer: buf };
}

function uniqueFile(dir, base, ext) {
  let name = `${sanitizeFilename(base)}.${ext}`;
  let i = 2;
  while (fs.existsSync(path.join(dir, name))) name = `${sanitizeFilename(base)} (${i++}).${ext}`;
  return path.join(dir, name);
}

// ---------- main-only actions ----------
const mainActions = {
  'app.meta': async () => ({
    test: IS_TEST, version: app.getVersion(), platform: process.platform, electron: process.versions.electron,
    chrome: process.versions.chrome, userData: userDataDir(), ffmpeg: resolveFfmpeg(), ffprobe: resolveFfprobe(),
  }),
  'settings.load': async () => loadSettings(),
  'settings.save': async (patch) => saveSettings(patch),

  'dialog.openFiles': async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Open media', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Media', extensions: [...MEDIA_EXT].map((e) => e.slice(1)) }, { name: 'All files', extensions: ['*'] }],
    });
    return { paths: r.canceled ? [] : r.filePaths };
  },
  'dialog.openSubtitles': async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Open subtitle', properties: ['openFile'],
      filters: [{ name: 'Subtitles', extensions: ['srt', 'vtt', 'ass', 'ssa'] }],
    });
    return { paths: r.canceled ? [] : r.filePaths };
  },
  'dialog.openFolder': async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Open folder', properties: ['openDirectory'] });
    return { paths: r.canceled ? [] : r.filePaths };
  },
  'dialog.openM3u': async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Open playlist', properties: ['openFile'], filters: [{ name: 'Playlist', extensions: ['m3u', 'm3u8'] }] });
    if (r.canceled || !r.filePaths[0]) return { text: '', file: '' };
    return { text: fs.readFileSync(r.filePaths[0], 'utf8'), file: r.filePaths[0] };
  },
  'dialog.saveM3u': async ({ text, name } = {}) => {
    const r = await dialog.showSaveDialog(win, {
      title: 'Save playlist', defaultPath: path.join(app.getPath('music') || userDataDir(), sanitizeFilename(name || 'playlist') + '.m3u'),
      filters: [{ name: 'Playlist', extensions: ['m3u'] }],
    });
    if (r.canceled || !r.filePath) return { path: '' };
    fs.writeFileSync(r.filePath, String(text || ''), 'utf8');
    return { path: r.filePath };
  },
  'dialog.saveSubtitle': async ({ text, name } = {}) => {
    const r = await dialog.showSaveDialog(win, {
      title: 'Save subtitles', defaultPath: path.join(app.getPath('music') || userDataDir(), sanitizeFilename(name || 'subtitles') + '.srt'),
      filters: [{ name: 'SubRip', extensions: ['srt'] }],
    });
    if (r.canceled || !r.filePath) return { path: '' };
    fs.writeFileSync(r.filePath, String(text || ''), 'utf8');
    return { path: r.filePath };
  },
  'folder.scan': async ({ dir } = {}) => {
    if (typeof dir !== 'string' || !dir) throw new Error('Missing folder');
    const abs = path.resolve(dir);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('Folder not found');
    return { paths: scanFolder(abs) };
  },

  'snapshot.save': async ({ dataUrl, base } = {}) => {
    const { ext, buffer } = decodeDataUrl(dataUrl);
    const dir = defaultSnapshotDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = uniqueFile(dir, (base || 'Saral Player') + ' snapshot', ext);
    fs.writeFileSync(file, buffer);
    return { path: file, dir };
  },
  'snapshot.copy': async ({ dataUrl } = {}) => {
    const { buffer } = decodeDataUrl(dataUrl);
    clipboard.writeImage(nativeImage.createFromBuffer(buffer));
    return { ok: true };
  },
  'snapshot.openFolder': async () => {
    const dir = defaultSnapshotDir();
    fs.mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
    return { dir };
  },
  'shell.reveal': async ({ target } = {}) => {
    const t = validateTarget(target);
    if (!isUrl(t)) shell.showItemInFolder(t);
    return { ok: true };
  },
  'clipboard.writeText': async ({ text } = {}) => { clipboard.writeText(String(text ?? '')); return { ok: true }; },
  'url.detect': async ({ text } = {}) => {
    const t = String(text || '').trim();
    return { valid: !!t && /^(https?|rtsp|rtsps|rtmp|rtmps|smb|mms|mmsh):\/\//i.test(t), display: stripUserinfo(t) };
  },

  'subs.loadFile': async ({ file } = {}) => {
    const f = validateTarget(file);
    if (isUrl(f)) throw new Error('Not a local subtitle file');
    const ext = path.extname(f).slice(1).toLowerCase();
    if (!SUB_EXT.has('.' + ext)) throw new Error('Unsupported subtitle type');
    const text = fs.readFileSync(f, 'utf8');
    return { cues: parseSubtitle(text, ext).cues, file: path.basename(f), path: f, ext };
  },

  'asr.transcribe': async ({ target, outBase } = {}) => {
    if (asrStatus(userDataDir()).ready === false) throw new Error('Speech tool is not downloaded yet');
    const t = validateTarget(target);
    if (isUrl(t)) throw new Error('Transcribe local files only');
    if (asrAbort) throw new Error('A transcription is already running');
    let base = typeof outBase === 'string' && outBase ? outBase : '';
    if (!base) {
      const dir = path.dirname(t);
      const stem = path.basename(t, path.extname(t)) + '.saral';
      let writable = true;
      try { fs.accessSync(dir, fs.constants.W_OK); } catch { writable = false; }
      base = writable ? path.join(dir, stem) : path.join(userDataDir(), 'transcripts', stem);
    }
    const ac = new AbortController();
    asrAbort = ac;
    try {
      return await transcribe({
        userDataDir: userDataDir(), target: t, outBase: base, ffmpeg: resolveFfmpeg(), signal: ac.signal,
        onProgress: (p) => send('asr-progress', p),
      });
    } finally {
      if (asrAbort === ac) asrAbort = null;
    }
  },
  'asr.cancel': async () => { try { asrAbort?.abort(); } catch {} return { ok: true }; },

  'livetv.sources': async () => ({
    sources: liveSources(userDataDir()), attribution: LIVE_ATTRIBUTION,
  }),
  'livetv.channels': async ({ source, force } = {}) => {
    const id = LIVE_SOURCES.some((s) => s.id === source) ? source : LIVE_SOURCES[0].id;
    const data = await fetchLiveSource(userDataDir(), id, { force: !!force });
    liveHeaders.clear();
    for (const [url, h] of liveHeadersFrom(data.channels)) liveHeaders.set(url, h);
    const channels = data.channels.map(({ ua, referer, ...c }) => c);
    return { source: id, channels, count: channels.length, fetchedAt: data.fetchedAt, cached: !!data.cached, stale: !!data.stale };
  },

  'ytdlp.status': async () => ytdlpStatus(userDataDir()),
  'ytdlp.ensure': async () => ensureYtdlp(userDataDir(), (p) => send('ytdlp-progress', p)),
  'url.resolve': async ({ url } = {}) => {
    const t = String(url || '').trim();
    if (!/^https?:\/\//i.test(t)) throw new Error('Only http(s) links can use the yt-dlp helper');
    return extractUrl(userDataDir(), t);
  },

  'window.setTheme': async ({ dark = true, height = 44 } = {}) => {
    if (win && process.platform === 'win32') {
      try {
        win.setTitleBarOverlay({ color: '#00000000', symbolColor: dark ? '#F5F5F7' : '#1D1D1F', height: clamp(height, 36, 64) });
      } catch {}
    }
    return { ok: true };
  },
  'window.toggleFullscreen': async () => {
    if (win) win.setFullScreen(!win.isFullScreen());
    return { fullscreen: !!win && win.isFullScreen() };
  },
  'window.setFullscreen': async ({ on } = {}) => { if (win) win.setFullScreen(!!on); return { fullscreen: !!win && win.isFullScreen() }; },
  'window.setAlwaysOnTop': async ({ on } = {}) => { if (win) win.setAlwaysOnTop(!!on); return { on: !!win && win.isAlwaysOnTop() }; },
  'window.minimize': async () => { win?.minimize(); return { ok: true }; },
  'window.toggleMaximize': async () => {
    if (!win) return { maximized: false };
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
    return { maximized: win.isMaximized() };
  },
  'window.close': async () => { win?.close(); return { ok: true }; },
  'window.isFullscreen': async () => ({ fullscreen: !!win && win.isFullScreen() }),

  'contextMenu.show': async ({ items } = {}) => {
    if (!win || !Array.isArray(items)) return { ok: false };
    const template = items.slice(0, 24).map((it) => {
      if (!it || it.separator) return { type: 'separator' };
      return {
        label: String(it.label || '').slice(0, 80), enabled: it.enabled !== false, checked: !!it.checked,
        click: () => send('menu-action', { id: String(it.id || '') }),
      };
    });
    Menu.buildFromTemplate(template).popup({ window: win });
    return { ok: true };
  },
};

// ---------- window ----------
function createWindow() {
  const ws = readJson(windowStateFile(), { width: 1280, height: 800 });
  const bounds = {};
  if (Number.isFinite(ws.width) && ws.width >= 380) bounds.width = Math.round(ws.width);
  if (Number.isFinite(ws.height) && ws.height >= 520) bounds.height = Math.round(ws.height);
  if (Number.isFinite(ws.x) && Number.isFinite(ws.y)) {
    const area = screen.getDisplayMatching({ x: ws.x, y: ws.y, width: bounds.width || 1280, height: bounds.height || 800 }).workArea;
    if (ws.x >= area.x - 40 && ws.y >= area.y - 40 && ws.x < area.x + area.width - 100 && ws.y < area.y + area.height - 100) {
      bounds.x = Math.round(ws.x); bounds.y = Math.round(ws.y);
    }
  }
  const dark = loadSettings().theme !== 'light';
  win = new BrowserWindow({
    ...bounds, minWidth: 380, minHeight: 520,
    show: false, backgroundColor: dark ? '#08090C' : '#F2F2F5',
    title: 'Saral Player', icon: path.join(ROOT, 'public', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#F5F5F7' : '#1D1D1F', height: 44 },
    webPreferences: {
      preload: path.join(ROOT, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, backgroundThrottling: false, spellcheck: false,
    },
  });
  win.once('ready-to-show', () => { win.show(); });
  win.on('close', () => {
    try {
      const b = win.isMaximized() || win.isFullScreen() ? win.getNormalBounds() : win.getBounds();
      writeJsonAtomic(windowStateFile(), { ...b, maximized: win.isMaximized() });
    } catch {}
  });
  win.on('closed', () => { win = null; });
  win.on('enter-full-screen', () => send('fullscreen', { fullscreen: true }));
  win.on('leave-full-screen', () => send('fullscreen', { fullscreen: false }));
  win.on('maximize', () => send('maximized', { maximized: true }));
  win.on('unmaximize', () => send('maximized', { maximized: false }));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`http://127.0.0.1:${serverPort}/`)) e.preventDefault();
  });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  win.webContents.session.on('will-download', (e) => e.preventDefault());
  win.loadURL(`http://127.0.0.1:${serverPort}/?t=${token}`);
}

if (gotLock) {
  app.on('second-instance', (_e, argv) => {
    const files = mediaFilesFromArgv(argv);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      if (files.length) { send('open-files', { paths: files }); }
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    token = crypto.randomBytes(24).toString('hex');
    core = createCore({
      userDataDir: userDataDir(), publicDir: path.join(ROOT, 'public'), token,
      urlHeaders: (target) => liveHeaders.get(target) || null,
    });
    serverPort = await core.listen(0);

    ipcMain.handle('saral:action', async (event, msg) => {
      const action = msg && typeof msg.action === 'string' ? msg.action : '';
      const body = msg && msg.body && typeof msg.body === 'object' ? msg.body : {};
      const senderUrl = (event.senderFrame && event.senderFrame.url) || event.sender.getURL() || '';
      if (!senderUrl.startsWith(`http://127.0.0.1:${serverPort}/`)) throw new Error('Forbidden sender');
      try {
        if (Object.hasOwn(mainActions, action)) return await mainActions[action](body);
        if (action === 'core.handle') throw new Error('Nested handle not allowed');
        return await core.handle(action, body, { emit: (name, payload) => send(name, payload) });
      } catch (e) {
        const wrapped = new Error(String(e && e.message || e));
        wrapped.status = e && e.status;
        throw wrapped;
      }
    });

    createWindow();
    const initial = mediaFilesFromArgv(process.argv.slice(1));
    if (initial.length && !IS_TEST) {
      win.webContents.once('did-finish-load', () => send('open-files', { paths: initial }));
    }
  });

  app.on('window-all-closed', () => { app.quit(); });
  app.on('before-quit', () => { try { core?.close(); } catch {} });
  app.on('activate', () => { if (!win) createWindow(); });
}
