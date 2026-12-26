// Saral Player renderer entry: state, library wiring, playback orchestration, keyboard, transport.
import { $, $$, esc, icon, formatTime, titleFromPath, isUrl, toast, trapFocus } from './ui.js';
import { Player } from './player.js';
import { SubsRenderer } from './subs.js';
import { Dsp, EQ_PRESETS, EQ_FREQS, loudnessGainDb } from './dsp.js';
import { renderLibrary, initLibrary } from './library.js';
import { renderSheet, openSettings, openShortcuts, openUrlDialog, presetNameFromKey, EQ_KEY_BY_NAME } from './panels.js';
import { ensureLive, liveName, playLiveChannel } from './live.js';

const TOKEN = new URLSearchParams(location.search).get('t') || '';
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const errMsg = (e) => String((e && e.message) || e || 'Something went wrong').replace(/^Error invoking remote method '[^']*':\s*(?:[A-Za-z]*Error:\s*)?/, '');
const call = (action, body = {}) => window.saral.invoke(action, body);
const SUB_RE = /\.(srt|vtt|ass|ssa)$/i;
const M3U_RE = /\.m3u8?$/i;
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const DEFAULT_STYLE = { family: 'Inter', size: 100, color: '#FFFFFF', bgOpacity: 0.55, outline: 1, position: 12 };
const FX = {
  none: { brightness: 1, contrast: 1, saturate: 1, sepia: 0, hue: 0 },
  vivid: { brightness: 1.05, contrast: 1.12, saturate: 1.35, sepia: 0, hue: 0 },
  warm: { brightness: 1.03, contrast: 1.05, saturate: 1.1, sepia: 0.28, hue: -8 },
  cool: { brightness: 1, contrast: 1.05, saturate: 1.06, sepia: 0, hue: 12 },
  night: { brightness: 0.9, contrast: 1.03, saturate: 0.85, sepia: 0.22, hue: -6 },
  mono: { brightness: 1.02, contrast: 1.12, saturate: 0, sepia: 0, hue: 0 },
};

const video = $('#video');
const playerEl = $('#player');
const libraryEl = $('#library');
const sheetEl = $('#sheet');
const seek = $('#seek');

// ---------- state ----------
const S = {
  meta: {}, settings: {}, tools: {}, protocols: [],
  history: [], playlists: [], queue: [], index: -1,
  route: 'library', view: 'all', activePlaylistId: null, query: '',
  target: null, info: null, decision: null, sidecars: [], audioIndex: 0,
  subSlots: { primary: '', secondary: '' }, subOffsets: { primary: 0, secondary: 0 },
  subTracks: { primary: null, secondary: null }, subExtra: {}, lastSubKey: '', subStyle: { ...DEFAULT_STYLE },
  bookmarks: [], bookmarkTotal: 0, editingBookmark: null,
  loudness: { state: 'idle' },
  asr: { status: null, busy: false, mode: null, progress: {}, error: '' },
  sheet: null, modal: null, sheetEscapeOverride: null,
  shuffle: false, loopMode: 'off', speed: 1,
  loading: false, buffering: false, error: null, playerState: 'paused',
  duration: 0, currentTime: 0, scrub: null,
  settingsTab: 'appearance', confirmClear: null, snapshotFormat: 'png',
  live: {
    sources: [], source: 'in', channels: [], loading: false, loaded: false, error: '',
    cached: false, stale: false, fetchedAt: 0, group: '', sheetQuery: '', attribution: '', seq: 0, pendingSource: '', hinted: false,
  },
  liveNames: new Map(),
  resolvedTitles: {}, ytdlpProgress: null, playOpts: null, autoRetry: { hw: true, remux: true, ytdlp: true },
};

let playSeq = 0;
let itemSeq = 0;
let pendingSetup = null;
let startChosen = 0;
let resumeAt = 0;
let lastTime = 0;
const subLoadSeq = { primary: 0, secondary: 0 };

// ---------- controllers ----------
const dsp = new Dsp(video, { volume: 1 });
const subs = new SubsRenderer({ primaryEl: $('#sub-primary'), secondaryEl: $('#sub-secondary'), overlayEl: $('#subs-overlay') });

const player = new Player({
  video, dsp, call,
  hooks: {
    state: (st) => { S.playerState = st; updatePlayUi(); scheduleIdle(); if (st === 'paused' && !player.loading) saveProgressDebounced(); },
    buffering: (on) => { S.buffering = on; syncSpinner(); },
    time: (t, buf) => onTime(t, buf),
    ended: () => onEnded(),
    error: (msg, detail) => showPlayerError(msg, detail),
    loading: (on) => { S.loading = on; syncSpinner(); },
    loadeddata: () => { S.loading = false; S.buffering = false; S.error = null; hideError(); syncSpinner(); scheduleIdle(); },
    loaded: (r) => onLoaded(r),
    speed: (r) => { S.speed = r; updateSpeedUi(); },
    ab: (ab) => updateAbUi(ab),
  },
});

// ---------- helpers ----------
function b64url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function thumbUrl(path, at, w = 320) {
  return `/thumb?p=${b64url(path)}&at=${Number(at || 0).toFixed(2)}&w=${w}&t=${TOKEN}`;
}
function itemPath() { return S.info && S.info.isUrl ? S.info.displayTarget : S.target; }
function fmtSpeed(r) { return `${Number(r).toFixed(2).replace(/\.?0+$/, '')}×`; }
function baseName(p) { return String(p || '').split(/[\\/]/).pop() || String(p || ''); }
function isTyping(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable || (tag === 'INPUT' && !['range', 'checkbox', 'radio', 'button', 'submit', 'color'].includes(el.type));
}

// ---------- theme & motion ----------
const lightQuery = window.matchMedia('(prefers-color-scheme: light)');
function resolvedTheme() {
  const c = S.settings.theme || 'dark';
  return c === 'system' ? (lightQuery.matches ? 'light' : 'dark') : c;
}
function applyTheme() {
  const t = resolvedTheme();
  document.documentElement.dataset.theme = t;
  call('window.setTheme', { dark: t === 'dark', height: 44 }).catch(() => {});
}
function applyReduceMotion() {
  document.documentElement.dataset.reduceMotion = S.settings.reduceMotion ? 'true' : 'false';
}
lightQuery.addEventListener('change', () => { if ((S.settings.theme || 'dark') === 'system') applyTheme(); });

// ---------- settings ----------
let settingsTimer = 0;
function persistSettings() {
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(() => { call('settings.save', S.settings).catch(() => {}); }, 150);
}
function currentEqBands() {
  const b = S.settings.eqBands;
  if (Array.isArray(b) && b.length === EQ_FREQS.length) return b.map((x) => Number(x) || 0);
  return [...(EQ_PRESETS[presetNameFromKey(S.settings.eqPreset)] || EQ_PRESETS.Flat)];
}
function syncDsp() {
  const s = S.settings;
  const vol = Number(s.volume);
  dsp.apply({
    volume: Number.isFinite(vol) ? clamp(vol, 0, 1) : 1, muted: !!s.muted, boost: clamp(Number(s.boost) || 100, 100, 200),
    eqEnabled: !!s.eqEnabled, eqBands: currentEqBands(), nightMode: !!s.nightMode,
  });
  updateVolumeUi();
}
function applyLoudness() {
  const gain = S.settings.normalize && S.loudness.state === 'ready' ? loudnessGainDb(S.loudness.lufs) : 0;
  dsp.apply({ normalizeGainDb: gain });
}
function setSetting(patch) {
  Object.assign(S.settings, patch);
  if ('theme' in patch) applyTheme();
  if ('reduceMotion' in patch) applyReduceMotion();
  if (['volume', 'muted', 'boost', 'eqEnabled', 'nightMode', 'eqPreset', 'eqBands'].some((k) => k in patch)) syncDsp();
  if ('normalize' in patch) { applyLoudness(); if (S.settings.normalize && S.loudness.state === 'idle') measureLoudness(false); }
  if ('skipStep' in patch) updateSkipUi();
  if ('defaultSpeed' in patch) setSpeed(Number(patch.defaultSpeed) || 1);
  if ('loopMode' in patch) S.loopMode = ['off', 'all', 'one'].includes(patch.loopMode) ? patch.loopMode : 'off';
  persistSettings();
}
const app = {
  S, call, player, dsp, subs,
  thumbUrl,
  setView, setQuery, playHistoryItem, playPlaylistItem, exportPlaylist, deletePlaylist, cardMenu,
  playIndex, persistQueue, liveName: (p) => liveName(app, p), refreshSheet: () => { if (S.sheet) renderSheet(app, S.sheet); },
  openFilesDialog, openFolderDialog, openPaths, openUrlDialog: (opts) => openUrlDialog(app, opts),
  setSubStyle, setAudio, setSubtitle, setSubOffset, loadSubtitleFile,
  downloadAsr, transcribe, cancelAsr,
  queuePlay, queueRemove, queueReorder, queueAdd, toggleShuffle, cycleLoop, savePlaylistFromQueue, exportM3uFromQueue,
  currentTime: () => (S.route === 'player' && S.info ? player.time() : 0),
  bookmarkAdd, bookmarkJump, bookmarkRemove, setEditingBookmark, bookmarkRename,
  jumpTo, copyText, revealTarget, measureLoudness, copyDiagnostics, cycleSubtitles, nudgeSubOffset,
  setSetting, setTheme: (choice) => setSetting({ theme: choice }),
  showModal, closeModal, setAsrUi: (fn) => { S.asrRefresh = fn; },
  openSnapshotFolder, clearHistoryPart, setEqPreset, setEqBand, setSheetEscapeOverride,
};

// =====================================================================
// Part 2: opening media, playback lifecycle, history
// =====================================================================
let saveTimer = 0;
function saveProgressDebounced() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { saveProgress(); }, 900); }

function upsertHistory(item) {
  if (!item) return;
  S.history = [item, ...S.history.filter((h) => h.path !== item.path)].slice(0, 100);
  if (S.route === 'library') renderLibrary(app);
}
async function refreshHistory() {
  try { S.history = (await call('history.list', { limit: 100 })).items || []; } catch {}
}
async function refreshPlaylists() {
  try { S.playlists = (await call('playlists.list')).items || []; } catch {}
}
async function refreshBookmarkTotal() {
  try { S.bookmarkTotal = ((await call('bookmarks.list')).items || []).length; } catch {}
}
async function persistQueue() { try { await call('queue.save', { paths: S.queue }); } catch {} }

async function saveProgress({ newPlay = false, completed = null } = {}) {
  if (S.route !== 'player' || !S.target || !S.info || S.loading) return;
  const key = itemPath();
  const dur = Number(S.info.duration) || 0;
  const pos = dur > 0 ? clamp(player.time(), 0, dur) : 0;
  const entry = { path: key, title: S.info.title || titleFromPath(S.info.displayTarget || key), duration: dur, position: pos };
  if (completed !== null) entry.completed = completed;
  if (dur > 0 && completed !== true) entry.thumb = String(Math.floor(clamp(pos, 0, Math.max(0, dur - 0.5))));
  try {
    const r = await call('history.save', { entry, opts: { newPlay } });
    if (r && r.item) upsertHistory(r.item);
  } catch {}
}

// ---------- stage & error helpers ----------
function resetStageTransforms() { S.viewFit = 'contain'; S.rotate = 0; S.flip = false; S.fx = 'none'; S.aspect = 'auto'; applyStageTransforms(); }
function applyStageTransforms() {
  playerEl.classList.toggle('fit-cover', S.viewFit === 'cover');
  playerEl.classList.toggle('fit-fill', S.viewFit === 'fill');
  for (const r of [90, 180, 270]) playerEl.classList.toggle('rot-' + r, S.rotate === r);
  playerEl.classList.toggle('flip-h', !!S.flip);
  const fx = FX[S.fx] || FX.none; const st = $('#stage').style;
  st.setProperty('--fx-brightness', String(fx.brightness)); st.setProperty('--fx-contrast', String(fx.contrast));
  st.setProperty('--fx-saturate', String(fx.saturate)); st.setProperty('--fx-sepia', String(fx.sepia)); st.setProperty('--fx-hue', fx.hue + 'deg');
  // Aspect override sizes the video box inside the stage; object-fit: fill stretches to it.
  const v = video; const asp = S.aspect && S.aspect !== 'auto' ? S.aspect : '';
  playerEl.classList.toggle('has-aspect', !!asp);
  if (!asp) { v.style.width = ''; v.style.height = ''; v.style.aspectRatio = ''; return; }
  const parts = asp.split(':').map(Number); const ratio = parts[0] / parts[1];
  const rect = $('#stage').getBoundingClientRect();
  let w = rect.width || 1280; let h = w / ratio;
  if (rect.height && h > rect.height) { h = rect.height; w = h * ratio; }
  v.style.width = `${Math.round(w)}px`; v.style.height = `${Math.round(h)}px`; v.style.aspectRatio = `${parts[0]} / ${parts[1]}`;
}
function applyRoute() {
  libraryEl.hidden = S.route !== 'library';
  playerEl.hidden = S.route !== 'player';
  document.body.classList.toggle('player-open', S.route === 'player');
  scheduleIdle();
}
function hideError() { $('#player-error').hidden = true; }
function showPlayerError(msg, detail = '', title = 'Could not play this file') {
  // One-shot recovery: hardware-encode failure falls back to software; a failing remux
  // of a local file is retried with full decoding (VLC-style tolerance for broken files).
  if (S.decision && S.autoRetry && S.index >= 0 && S.route === 'player') {
    if (S.decision.hwUsed && S.autoRetry.hw) {
      S.autoRetry.hw = false;
      toast('GPU encoder failed — retrying with software encoding…', 'info', 4000);
      playIndex(S.index, { hw: false });
      return;
    }
    if (S.decision.mode === 'remux' && S.autoRetry.remux && S.info && !S.info.isUrl) {
      S.autoRetry.remux = false;
      toast('Direct stream failed — retrying with full decoding…', 'info', 4000);
      playIndex(S.index, { forceTranscode: true });
      return;
    }
  }
  S.error = { msg, detail, title };
  S.loading = false; S.buffering = false; syncSpinner();
  $('#player-error-title').textContent = title;
  const tail = String(detail || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-2).join(' ').slice(0, 320);
  $('#player-error-text').textContent = tail ? `${msg} — ${tail}` : msg;
  $('#player-error').hidden = false;
  playerEl.classList.remove('idle');
  updatePlayUi(); updateTransportAvailability();
}
function syncSpinner() { $('#spinner').hidden = !(S.route === 'player' && !S.error && S.loading && !playerEl.hidden); }

function updateTitleChips() {
  const info = S.info; const chips = [];
  if (info) {
    const dec = S.decision || {};
    if (info.isLive) chips.push('Live');
    if (info.isAudioOnly) chips.push('Audio');
    else if (dec.mode === 'direct') chips.push('Direct play');
    else if (dec.mode === 'remux') chips.push('Remux');
    else if (dec.mode === 'transcode') chips.push('Transcode');
    const v = info.video && info.video[0];
    if (v) { if (v.height) chips.push(`${v.height}p`); if (v.codec) chips.push(String(v.codec).toUpperCase()); }
    const a = (info.audio || [])[S.audioIndex];
    if (a) chips.push([a.lang && String(a.lang).toUpperCase(), a.codec].filter(Boolean).join(' '));
  }
  const title = info ? (info.title || titleFromPath(info.displayTarget || S.target || '')) : titleFromPath(S.target || '');
  $('#p-title').textContent = title;
  $('#p-chips').innerHTML = chips.map((c) => `<span class="chip">${escHtml(c)}</span>`).join('');
  const chBtn = $('#btn-channels');
  if (chBtn) chBtn.hidden = !(info && info.isUrl && S.liveNames.has(info.displayTarget));
}
function escHtml(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function setTitleCard(info, target) { S.info = info || null; if (!info) { S.decision = null; $('#p-title').textContent = titleFromPath(target || ''); $('#p-chips').innerHTML = ''; } }
function updateAudioStage(info) {
  const audio = !!(info && info.isAudioOnly);
  $('#audio-stage').hidden = !audio;
  playerEl.classList.toggle('is-audio', audio);
  if (audio) {
    const a = (info.audio || [])[0] || {};
    $('#audio-title').textContent = info.title || titleFromPath(info.displayTarget || S.target || '');
    $('#audio-sub').textContent = [info.formatLong || (info.ext ? String(info.ext).toUpperCase() : ''), a.codec, a.channels ? `${a.channels} ch` : ''].filter(Boolean).join(' · ');
  }
  const pipOk = !!(document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function');
  $('#btn-pip').hidden = !(pipOk && info && !info.isAudioOnly);
}

// ---------- open & playback lifecycle ----------
async function playIndex(i, opts = {}) {
  const autoplay = opts.autoplay !== false;
  const startAt = opts.startAt != null ? Number(opts.startAt) || 0 : null;
  const q = S.queue;
  if (i < 0 || i >= q.length) return;
  if (S.route === 'player' && S.info) await saveProgress();
  const target = q[i];
  const my = ++playSeq;
  pendingSetup = target; resumeAt = 0; startChosen = startAt != null ? Number(startAt) || 0 : 0;
  S.index = i;
  player.ab = { a: null, b: null }; updateAbUi(player.ab);
  S.route = 'player'; applyRoute(); closeSheet(); closeModal();
  S.target = target; S.info = null; S.decision = null; S.audioIndex = 0; S.duration = 0; S.currentTime = 0; S.loudness = { state: 'idle' };
  S.playOpts = { hw: opts.hw !== undefined ? opts.hw !== false : S.settings.hwEncode !== false, forceTranscode: !!opts.forceTranscode, resolved: opts.resolved && opts.resolved[target] ? opts.resolved[target] : null };
  S.bookmarks = []; S.editingBookmark = null; S.sidecars = []; S.subExtra = {}; S.lastSubKey = '';
  S.autoRetry = { hw: true, remux: true, ytdlp: true };
  S.subSlots = { primary: '', secondary: '' }; S.subTracks = { primary: null, secondary: null }; S.subOffsets = { primary: 0, secondary: 0 };
  subs.setTrack('primary', null); subs.setTrack('secondary', null);
  resetStageTransforms(); hideError(); S.error = null; hideSeekBubble(); S.loading = true; syncSpinner();
  setTitleCard(null, target); updateAudioStage(null); updateSubsUi(); updateTransportAvailability();
  $('#time-current').textContent = '0:00'; $('#time-total').textContent = '--:--';
  updateSeekVisuals(0, null);
  updateBookmarksDependentUi();
  try {
    const res = S.playOpts.resolved;
    await player.open(res ? res.target : target, {
      autoplay, audioIndex: 0, headers: res ? res.headers : null,
      hw: S.playOpts.hw, forceTranscode: S.playOpts.forceTranscode,
      resolveStart: async (info) => {
        let start = startAt != null ? Number(startAt) || 0 : 0;
        if (startAt == null && info.duration > 0) {
          const key = info.isUrl ? info.displayTarget : target;
          try {
            const r = await call('history.get', { path: key });
            const it = r && r.item;
            if (it && !it.completed && it.position > 5 && it.position < info.duration * 0.95 && (!info.isUrl || S.settings.resume)) { start = it.position; resumeAt = start; }
          } catch {}
        }
        startChosen = start;
        return start;
      },
    });
  } catch (e) {
    if (my !== playSeq) return;
    // A network link FFmpeg cannot open directly gets one shot through the yt-dlp extractor.
    if (S.autoRetry && S.autoRetry.ytdlp && isUrl(target) && !S.playOpts.resolved) {
      S.autoRetry.ytdlp = false;
      const r = await call('url.resolve', { url: target }).catch(() => null);
      if (my !== playSeq) return;
      if (r && r.needDownload) {
        toast('This link needs the yt-dlp helper (free, runs locally).', 'info', 8000, { label: 'Download', onClick: downloadYtdlp });
      } else if (r && r.target) {
        if (r.title) S.resolvedTitles = { ...(S.resolvedTitles || {}), [r.target]: r.title };
        toast('Stream resolved via yt-dlp', 'success', 3000);
        return playIndex(i, { resolved: { [target]: { target: r.target, headers: r.headers } } });
      }
    }
    pendingSetup = null; S.loading = false; syncSpinner();
    showPlayerError(errMsg(e), '', 'Could not open this file');
  }
}
function updateBookmarksDependentUi() { if (S.sheet === 'bookmarks') renderSheet(app, 'bookmarks'); }

function onLoaded({ info, decision, sidecars }) {
  if (info && info.isUrl && S.liveNames.has(info.displayTarget)) {
    const ch = S.liveNames.get(info.displayTarget);
    if (ch && ch.name) info.title = ch.name;
  } else if (info && info.isUrl && S.resolvedTitles && S.resolvedTitles[info.displayTarget]) {
    info.title = S.resolvedTitles[info.displayTarget];
  }
  S.info = info; S.decision = decision; S.audioIndex = decision.audioIndex || 0;
  S.duration = Number(info.duration) || 0;
  updateTitleChips(); updateSeekRange(); updateTransportAvailability(); updateAudioStage(info);
  if (pendingSetup) {
    const target = pendingSetup; pendingSetup = null;
    setupItem(target, info, sidecars || []);
  } else if (S.sheet) renderSheet(app, S.sheet);
}

async function setupItem(target, info, sidecars) {
  const my = ++itemSeq;
  S.sidecars = Array.isArray(sidecars) ? sidecars : [];
  player.setSpeed(Number(S.settings.defaultSpeed) || 1);
  const dur = Number(info.duration) || 0;
  buildChapters(info);
  const start = dur > 0 ? clamp(resumeAt || startChosen || 0, 0, Math.max(0, dur - 0.2)) : 0;
  if (resumeAt > 0) toast(`Resumed at ${formatTime(resumeAt)}`, 'info', 6000, { label: 'Start over', onClick: () => { jumpTo(0); } });
  const key = info.isUrl ? info.displayTarget : target;
  const title = info.title || titleFromPath(info.displayTarget || key);
  const entry = { path: key, title, duration: dur, position: dur > 0 ? start : 0 };
  if (dur > 0) entry.thumb = String(Math.floor(clamp(start, 0, Math.max(0, dur - 0.5))));
  call('history.save', { entry, opts: { newPlay: true } }).then((r) => { if (my === itemSeq && r && r.item) upsertHistory(r.item); }).catch(() => {});
  call('bookmarks.list', { path: key }).then((r) => { if (my === itemSeq) { S.bookmarks = r.items || []; if (S.sheet === 'bookmarks') renderSheet(app, 'bookmarks'); } }).catch(() => {});
  await setupSubtitles(target, info, my);
  if (my !== itemSeq) return;
  if (S.settings.normalize && dur > 0 && (info.audio || []).length) measureLoudness(false);
  if (S.sheet) renderSheet(app, S.sheet);
  scheduleIdle();
}

function nextTrackIndex(dir = 1) {
  const n = S.queue.length;
  if (!n) return -1;
  if (S.shuffle && n > 1) { let i; do { i = Math.floor(Math.random() * n); } while (i === S.index); return i; }
  if (dir > 0) { if (S.index + 1 < n) return S.index + 1; return S.loopMode === 'all' ? 0 : -1; }
  if (S.index - 1 >= 0) return S.index - 1;
  return S.loopMode === 'all' ? n - 1 : -1;
}
function nextTrack(dir = 1) {
  if (S.index < 0 || !S.queue.length) return;
  const i = nextTrackIndex(dir);
  if (i >= 0) playIndex(i);
}

function onEnded() {
  if (!S.info) return;
  const key = itemPath(); const dur = Number(S.info.duration) || 0;
  if (dur > 0 && S.target && !S.error) {
    const entry = { path: key, title: S.info.title || titleFromPath(S.info.displayTarget || key), duration: dur, position: 0, completed: true };
    call('history.save', { entry }).then((r) => { if (r && r.item) upsertHistory(r.item); }).catch(() => {});
  }
  if (S.loopMode === 'one') { player.seek(0).then(() => player.playVideo()).catch(() => {}); return; }
  if (S.queue.length > 1 && (S.settings.autoplayNext || S.loopMode === 'all')) {
    const i = nextTrackIndex(1);
    if (i >= 0) { playIndex(i); return; }
  } else if (S.loopMode === 'all' && S.queue.length === 1) {
    player.seek(0).then(() => player.playVideo()).catch(() => {}); return;
  }
  updatePlayUi(); scheduleIdle();
}

async function retryCurrent() {
  if (S.index >= 0 && S.queue[S.index] === S.target) { await playIndex(S.index, { startAt: 0 }); return; }
  if (S.target) { S.queue[S.index >= 0 ? S.index : 0] = S.target; await playIndex(S.index >= 0 ? S.index : 0); }
}
async function backToLibrary() {
  if (S.route !== 'player') return;
  await saveProgress();
  const wasFull = playerEl.classList.contains('is-fullscreen');
  player.stop(); playSeq++; pendingSetup = null; itemSeq++;
  S.route = 'library'; S.target = null; S.info = null; S.decision = null; S.error = null; S.index = -1; S.loading = false; S.buffering = false;
  S.duration = 0; S.currentTime = 0; S.playerState = 'paused'; S.loudness = { state: 'idle' };
  playerEl.classList.remove('idle', 'is-audio'); $('#spinner').hidden = true; hideError(); hideSeekBubble(); closeSheet(); closeModal();
  if (wasFull) call('window.setFullscreen', { on: false }).catch(() => {});
  applyRoute(); await refreshHistory(); renderLibrary(app);
}

// ---------- subtitles ----------
function updateSubsUi() {
  const on = !!((S.subTracks.primary && S.subTracks.primary.cues && S.subTracks.primary.cues.length) || (S.subTracks.secondary && S.subTracks.secondary.cues && S.subTracks.secondary.cues.length));
  const btn = $('#btn-subs');
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', on ? 'Subtitles on' : 'Subtitles off');
  btn.classList.toggle('is-on', on);
}
async function setupSubtitles(target, info, my) {
  updateSubsUi();
  if (info.isUrl) return;
  const pref = String(S.settings.subtitleLang || '').trim().toLowerCase();
  let key = '';
  if (S.settings.sidecarSubs && S.sidecars.length) {
    const pick = (pref && S.sidecars.find((s) => String(s.lang || '').toLowerCase().startsWith(pref))) || S.sidecars[0];
    key = 'sc:' + S.sidecars.indexOf(pick);
  }
  if (!key) { const emb = (info.subtitle || []).find((s) => s.default && !s.bitmap); if (emb) key = 'em:' + emb.rel; }
  if (key) await setSubtitleKey('primary', key, my);
}
async function setSubtitleKey(slot, key, my = itemSeq) {
  if (my !== itemSeq) return;
  S.subSlots[slot] = key || '';
  if (!key) { S.subTracks[slot] = null; subs.setTrack(slot, null); updateSubsUi(); return; }
  const load = ++subLoadSeq[slot];
  let track = null; let err = null;
  try {
    if (key.startsWith('sc:')) {
      const sc = S.sidecars[Number(key.slice(3))];
      if (sc) { const r = await call('subs.read', { file: sc.path }); track = { cues: r.cues || [], name: r.file || sc.file, kind: 'sidecar' }; }
    } else if (key.startsWith('em:')) {
      const st = ((S.info && S.info.subtitle) || []).find((x) => String(x.rel) === key.slice(3));
      if (st) { const r = await call('subs.extract', { target: S.target, rel: st.rel }); track = { cues: r.cues || [], name: [st.lang || 'Embedded', st.title].filter(Boolean).join(' · '), kind: 'embedded' }; }
    } else if (S.subExtra[key]) {
      const x = S.subExtra[key]; track = { cues: x.cues || [], name: x.name, kind: x.kind };
    }
  } catch (e) { err = e; }
  if (my !== itemSeq || load !== subLoadSeq[slot]) return;
  if (err) {
    toast('Subtitle could not be loaded: ' + errMsg(err), 'error');
    S.subSlots[slot] = ''; S.subTracks[slot] = null; subs.setTrack(slot, null);
  } else {
    S.subTracks[slot] = track; subs.setTrack(slot, track);
    subs.setOffset(slot, Number(S.subOffsets[slot]) || 0); subs.render(player.time());
    if (track && track.cues && track.cues.length) S.lastSubKey = key;
    else if (track) toast('That subtitle track has no text cues');
  }
  updateSubsUi();
  if (S.sheet === 'tracks') renderSheet(app, 'tracks');
}
function setSubtitle(slot, key) { return setSubtitleKey(slot, key); }
function setSubOffset(slot, value) {
  S.subOffsets[slot] = Number(value) || 0;
  subs.setOffset(slot, S.subOffsets[slot]);
  subs.render(player.time());
}
function activeSubSlot() {
  if (S.subTracks.primary && S.subTracks.primary.cues && S.subTracks.primary.cues.length) return 'primary';
  if (S.subTracks.secondary && S.subTracks.secondary.cues && S.subTracks.secondary.cues.length) return 'secondary';
  return S.subSlots.primary ? 'primary' : S.subSlots.secondary ? 'secondary' : null;
}
function nudgeSubOffset(delta) {
  const slot = activeSubSlot();
  if (!slot) { toast('No subtitles are loaded to sync', 'error'); return; }
  const next = Math.round(clamp(S.subOffsets[slot] + delta, -600, 600) * 100) / 100;
  setSubOffset(slot, next);
  toast(`Subtitle delay ${next > 0 ? '+' : ''}${next.toFixed(2)} s`, 'info', 2200);
}
function cycleSubtitles() {
  const keys = [''];
  (S.sidecars || []).forEach((sc, i) => keys.push('sc:' + i));
  ((S.info && S.info.subtitle) || []).filter((st) => !st.bitmap).forEach((st) => keys.push('em:' + st.rel));
  if (keys.length <= 1) { toast('No subtitle tracks available', 'error'); return; }
  const idx = keys.indexOf(S.subSlots.primary || '');
  const next = keys[(idx + 1 + keys.length) % keys.length];
  setSubtitle('primary', next);
  toast(next === '' ? 'Subtitles off' : `Subtitles: ${S.subTracks.primary && S.subTracks.primary.name ? S.subTracks.primary.name : next}`, 'info', 2200);
}
async function toggleSubtitles() {
  if (!S.info) return;
  if (S.subSlots.primary || S.subSlots.secondary) {
    S.lastSubKey = S.subSlots.primary || S.subSlots.secondary;
    await setSubtitleKey('primary', ''); await setSubtitleKey('secondary', '');
  } else {
    let key = S.lastSubKey;
    const valid = key && (key.startsWith('sc:') ? !!S.sidecars[Number(key.slice(3))] : key.startsWith('em:') ? (S.info.subtitle || []).some((x) => String(x.rel) === key.slice(3)) : !!S.subExtra[key]);
    if (!valid) {
      key = '';
      if (S.sidecars.length) key = 'sc:0';
      else { const emb = (S.info.subtitle || []).find((x) => !x.bitmap); if (emb) key = 'em:' + emb.rel; }
    }
    if (key) await setSubtitleKey('primary', key);
    else { toast('No subtitles found for this file'); return; }
  }
  updateSubsUi();
  if (S.sheet === 'tracks') renderSheet(app, 'tracks');
}
async function loadSubtitlePath(slot, filePath) {
  try {
    const r = await call('subs.loadFile', { file: filePath });
    const key = 'file:' + (r.path || filePath);
    S.subExtra[key] = { kind: 'file', name: r.file || baseName(filePath), path: r.path || filePath, cues: r.cues || [] };
    await setSubtitleKey(slot || 'primary', key);
    toast(`Subtitle loaded: ${r.file || baseName(filePath)}`, 'success');
  } catch (e) { toast('Subtitle could not be loaded: ' + errMsg(e), 'error'); }
}
async function loadSubtitleFile(slot = 'primary') {
  const r = await call('dialog.openSubtitles').catch(() => ({ paths: [] }));
  if (r.paths && r.paths[0]) await loadSubtitlePath(slot, r.paths[0]);
}
function setSubStyle(patch) {
  Object.assign(S.subStyle, patch);
  subs.applyStyle(S.subStyle);
  S.settings.subStyle = { ...S.subStyle };
  persistSettings();
}
function setAudio(index) {
  if (!S.info) return;
  setSubStyle({});
  player.setAudio(index).then(() => {
    S.audioIndex = player.audioIndex;
    updateTitleChips();
    if (S.settings.normalize && (S.info.audio || []).length) measureLoudness(false);
  }).catch((e) => toast('Audio track could not be switched: ' + errMsg(e), 'error'));
}

// ---------- loudness ----------
async function measureLoudness(force) {
  if (!S.target || !S.info || S.info.isUrl && false) return;
  if (!S.info || S.info.isLive || !(S.info.audio || []).length) { if (force) toast('This item has no audio to measure', 'error'); return; }
  if (S.loudness.state === 'loading' && !force) return;
  const my = itemSeq; const target = S.target; const audioRel = S.audioIndex;
  S.loudness = { state: 'loading' };
  if (S.sheet === 'info') renderSheet(app, 'info');
  try {
    const r = await call('loudness', { target, audioRel, force: !!force });
    if (my !== itemSeq) return;
    S.loudness = { state: 'ready', lufs: r.lufs, cached: !!r.cached };
    applyLoudness();
  } catch (e) {
    if (my !== itemSeq) return;
    S.loudness = { state: 'error', error: errMsg(e) };
    if (force) toast('Loudness could not be measured: ' + errMsg(e), 'error');
  }
  if (S.sheet === 'info') renderSheet(app, 'info');
}

// ---------- speech to subtitles ----------
let asrUiTimer = 0;
function asrRefreshUi(now = true) {
  const run = () => { asrUiTimer = 0; try { S.asrRefresh?.(); } catch {} };
  if (now) { clearTimeout(asrUiTimer); run(); return; }
  if (!asrUiTimer) asrUiTimer = setTimeout(run, 90);
}
async function refreshTools() {
  try { const st = await call('tools.status'); S.tools = st || {}; S.asr.status = (st && st.asr) || null; } catch {}
}
async function downloadAsr() {
  if (S.asr.busy) return;
  S.asr = { ...S.asr, busy: true, mode: 'download', progress: { stage: 'binary', received: 0, total: 0 }, error: '' };
  asrRefreshUi();
  try {
    await call('asr.ensure');
    await refreshTools();
    S.asr.busy = false; S.asr.mode = null;
    toast('Speech tool ready', 'success');
  } catch (e) { S.asr.busy = false; S.asr.mode = null; S.asr.error = errMsg(e); }
  asrRefreshUi();
}
async function transcribe(_refresh, from = 'player') {
  if (S.asr.busy) return;
  if (!S.target || !S.info || S.info.isUrl || S.route !== 'player') {
    toast(from === 'settings' ? 'Open a local file, then transcribe from Tracks & subtitles.' : 'Open a local video or audio file first.', 'error');
    return;
  }
  if (!(S.asr.status && S.asr.status.ready)) { toast('Download the speech tool first.', 'error'); return; }
  if (S.info.isLive) { toast('Live streams cannot be transcribed', 'error'); return; }
  const target = S.target; const my = itemSeq;
  S.asr = { ...S.asr, busy: true, mode: 'transcribe', progress: { stage: 'extract', percent: 0 }, error: '' };
  asrRefreshUi();
  try {
    const r = await call('asr.transcribe', { target });
    let read; try { read = await call('subs.read', { file: r.srtPath }); } catch { read = { cues: [], file: baseName(r.srtPath) }; }
    S.asr.busy = false; S.asr.mode = null;
    if (my === itemSeq) {
      let key = '';
      try { const sc = await call('subs.sidecars', { target: S.target }); if (my === itemSeq) { S.sidecars = sc.tracks || []; const i = S.sidecars.findIndex((s) => s.path === r.srtPath); if (i >= 0) key = 'sc:' + i; } } catch {}
      if (!key) { key = 'asr:' + r.srtPath; S.subExtra[key] = { kind: 'asr', name: read.file || baseName(r.srtPath), path: r.srtPath, cues: read.cues || [] }; }
      await setSubtitleKey('primary', key);
      toast(`Transcript ready: ${read.file || baseName(r.srtPath)}`, 'success');
    }
  } catch (e) {
    const m = errMsg(e);
    S.asr.busy = false; S.asr.mode = null;
    if (/cancel/i.test(m)) { S.asr.error = ''; toast('Transcription cancelled'); }
    else { S.asr.error = m; toast('Transcription failed: ' + m, 'error'); }
  }
  asrRefreshUi();
}
async function cancelAsr() { try { await call('asr.cancel'); } catch {} }

// =====================================================================
// Part 3: transport, seek bar, volume, loop, A–B, speed, capture
// =====================================================================
function updatePlayUi() {
  const playing = S.playerState === 'playing' || S.playerState === 'pip';
  $('#play-icon-use').setAttribute('href', `/assets/icons.svg#i-${playing ? 'pause-fill' : 'play-fill'}`);
  const btn = $('#btn-play');
  btn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  btn.title = playing ? 'Pause (Space)' : 'Play (Space)';
  btn.classList.toggle('is-playing', playing);
}
function updateSpeedUi() {
  const b = $('#btn-speed');
  b.textContent = fmtSpeed(S.speed);
  b.setAttribute('aria-label', `Playback speed ${fmtSpeed(S.speed)}`);
  b.classList.toggle('is-on', Math.abs(S.speed - 1) > 0.001);
}
function updateVolumeUi() {
  const v = clamp(Number(S.settings.volume) || 0, 0, 1); const muted = !!S.settings.muted;
  const vol = $('#vol');
  if (document.activeElement !== vol) vol.value = String(Math.round(v * 100));
  vol.style.setProperty('--vol', `${Math.round(v * 100)}%`);
  const ic = muted || v === 0 ? 'speaker-slash' : v < 0.5 ? 'speaker-low' : 'speaker-high';
  $('#mute-icon-use').setAttribute('href', `/assets/icons.svg#i-${ic}`);
  const b = $('#btn-mute');
  b.setAttribute('aria-label', muted ? 'Unmute' : 'Mute'); b.title = `${muted ? 'Unmute' : 'Mute'} (M)`;
  b.classList.toggle('is-on', muted);
}
function updateSkipUi() {
  const s = Number(S.settings.skipStep) || 10;
  const b = $('#btn-skip-back'); b.setAttribute('aria-label', `Back ${s} seconds`); b.title = `Back ${s} seconds (Left arrow)`;
  const f = $('#btn-skip-fwd'); f.setAttribute('aria-label', `Forward ${s} seconds`); f.title = `Forward ${s} seconds (Right arrow)`;
}
function updateLoopUi() {
  const m = S.loopMode;
  $('#loop-icon-use').setAttribute('href', `/assets/icons.svg#i-${m === 'one' ? 'repeat-once' : 'repeat'}`);
  const b = $('#btn-loop');
  b.classList.toggle('is-on', m !== 'off');
  b.setAttribute('aria-label', `Repeat: ${m}`); b.title = `Repeat: ${m} (L)`;
}
function updateAbUi(ab) {
  const a = ab ? ab.a : null; const b = ab ? ab.b : null; const el = $('#btn-ab');
  el.classList.toggle('is-on', a != null);
  el.setAttribute('aria-label', a == null ? 'A–B loop: off' : b == null ? `A–B loop: A set at ${formatTime(a)}` : `A–B loop: ${formatTime(a)} to ${formatTime(b)}`);
  updateAbMarker();
}
function updateAbMarker() {
  const el = $('#seek-ab'); const dur = S.duration; const ab = player.ab || {};
  if (!(dur > 0) || ab.a == null || ab.b == null || ab.b <= ab.a) { el.hidden = true; return; }
  el.hidden = false;
  el.style.setProperty('--ab-l', `${(ab.a / dur * 100).toFixed(3)}%`);
  el.style.setProperty('--ab-w', `${((ab.b - ab.a) / dur * 100).toFixed(3)}%`);
}
function updateTransportAvailability() {
  const noSeek = !S.info || S.info.isLive || !(S.duration > 0);
  for (const id of ['#btn-skip-back', '#btn-skip-fwd', '#btn-ab']) $(id).disabled = noSeek;
  seek.disabled = noSeek;
}
function updateSeekRange() {
  const dur = S.duration;
  seek.disabled = !(dur > 0);
  seek.max = dur > 0 ? String(dur) : '100';
  seek.step = dur > 0 ? 'any' : '1';
  if (S.scrub == null) seek.value = String(dur > 0 ? clamp(S.currentTime, 0, dur) : 0);
  buildChapters(S.info); updateAbMarker();
}
function buildChapters(info) {
  const host = $('#seek-chapters'); const dur = Number(info && info.duration) || 0;
  if (!info || !(dur > 0)) { host.innerHTML = ''; return; }
  host.innerHTML = (info.chapters || []).filter((c) => c.start > 0 && c.start < dur)
    .map((c) => `<i class="chap" style="left:${(c.start / dur * 100).toFixed(3)}%"></i>`).join('');
}
function bufferedEnd(buf) {
  let end = 0;
  try { for (let i = 0; buf && i < buf.length; i++) end = Math.max(end, buf.end(i)); } catch {}
  return end;
}
function updateSeekVisuals(t, buf) {
  const dur = S.duration;
  $('#seek-fill').style.setProperty('--fill', `${(dur > 0 ? clamp(t / dur, 0, 1) * 100 : 0).toFixed(3)}%`);
  $('#seek-buf').style.setProperty('--buf', `${(dur > 0 && buf ? clamp(bufferedEnd(buf) / dur, 0, 1) * 100 : 0).toFixed(3)}%`);
}
function onTime(t, buf) {
  S.currentTime = t;
  const dur = S.duration;
  $('#time-current').textContent = formatTime(t);
  $('#time-total').textContent = dur > 0 ? formatTime(dur) : (S.info && S.info.isLive ? 'LIVE' : '--:--');
  if (S.scrub == null) {
    if (dur > 0) seek.value = String(clamp(t, 0, dur));
    updateSeekVisuals(t, buf);
  }
  seek.setAttribute('aria-valuetext', `${formatTime(S.scrub ?? t)} of ${dur > 0 ? formatTime(dur) : 'live'}`);
  if (S.info) subs.render(t);
}

// ---------- seek bar bubble (thumbnail preview) ----------
const seekWrap = $('#seek-wrap'); const bubble = $('#seek-bubble'); const bubbleImg = $('#seek-thumb'); const bubbleTime = $('#seek-time');
let thumbTimer = 0; let thumbSeq = 0;
bubbleImg.addEventListener('error', () => { bubble.classList.add('no-thumb'); });
function hideSeekBubble() { bubble.classList.remove('show'); thumbSeq++; clearTimeout(thumbTimer); }
function showBubble(clientX) {
  const dur = S.duration; if (!(dur > 0)) { hideSeekBubble(); return; }
  const rect = seekWrap.getBoundingClientRect();
  const frac = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
  const t = clamp(dur * frac, 0, Math.max(0, dur - 0.05));
  const half = Math.min(86, rect.width / 2);
  bubble.style.left = `${clamp(frac * rect.width, half, rect.width - half)}px`;
  bubbleTime.textContent = formatTime(t);
  bubble.classList.add('show');
  const canThumb = !!(S.info && !S.info.isAudioOnly && !S.info.isLive && S.target);
  if (!canThumb) { bubble.classList.add('no-thumb'); bubbleImg.removeAttribute('src'); return; }
  bubble.classList.remove('no-thumb');
  clearTimeout(thumbTimer); const my = ++thumbSeq;
  thumbTimer = setTimeout(() => { if (my === thumbSeq) bubbleImg.src = thumbUrl(S.target, t, 160); }, 130);
}
seek.addEventListener('input', () => {
  const dur = S.duration; if (!(dur > 0)) return;
  S.scrub = clamp(Number(seek.value) || 0, 0, dur);
  $('#time-current').textContent = formatTime(S.scrub);
  updateSeekVisuals(S.scrub, null);
  const rect = seekWrap.getBoundingClientRect();
  bubble.style.left = `${clamp((S.scrub / dur) * rect.width, Math.min(86, rect.width / 2), Math.max(86, rect.width - 86))}px`;
  bubbleTime.textContent = formatTime(S.scrub);
  bubble.classList.add('show', 'no-thumb');
});
seek.addEventListener('change', () => {
  const v = Number(seek.value) || 0;
  S.scrub = null; hideSeekBubble();
  jumpTo(v, { preview: false });
});
seekWrap.addEventListener('pointermove', (e) => { if (S.scrub != null || e.pointerType === 'touch') return; showBubble(e.clientX); });
seekWrap.addEventListener('pointerleave', () => { if (S.scrub == null) hideSeekBubble(); });

function jumpTo(t, { preview = true } = {}) {
  if (!S.info || !(S.duration > 0)) return;
  wake(); hideSeekBubble();
  const target = clamp(Number(t) || 0, 0, S.duration);
  S.currentTime = target;
  $('#time-current').textContent = formatTime(target);
  if (preview) { updateSeekVisuals(target, null); seek.value = String(target); }
  Promise.resolve(player.seek(target)).catch((e) => toast('Seek failed: ' + errMsg(e), 'error'));
  saveProgressDebounced();
}
function seekBy(delta) {
  if (!S.info || !(S.duration > 0)) return;
  jumpTo(player.time() + Number(delta || 0));
}
function currentChapterIndex() {
  const chs = (S.info && S.info.chapters) || []; const t = player.time() + 0.3; let idx = -1;
  for (let i = 0; i < chs.length; i++) if (chs[i].start <= t) idx = i;
  return idx;
}
function jumpChapter(dir) {
  const chs = (S.info && S.info.chapters) || []; if (!chs.length) return;
  if (dir > 0) { const i = chs.findIndex((c) => c.start > player.time() + 0.35); if (i >= 0) jumpTo(chs[i].start); }
  else { const i = currentChapterIndex(); jumpTo(i > 0 ? chs[i - 1].start : 0); }
}

// ---------- volume, speed, loop, A–B ----------
function setVolume(v) {
  const nv = clamp(Number(v) || 0, 0, 1);
  S.settings.volume = nv;
  if (nv > 0 && S.settings.muted) S.settings.muted = false;
  syncDsp(); persistSettings();
}
function nudgeVolume(delta) {
  const cur = S.settings.muted ? 0 : Number(S.settings.volume) || 0;
  S.settings.muted = false;
  setVolume(Math.round((cur + delta) * 100) / 100);
}
function toggleMute() { S.settings.muted = !S.settings.muted; syncDsp(); persistSettings(); }
function setSpeed(rate) { S.speed = player.setSpeed(rate); }
function speedStep(delta) { setSpeed(S.speed + delta); toast(`Speed ${fmtSpeed(S.speed)}`, 'info', 1200); }
function cycleSpeed() {
  const i = SPEEDS.findIndex((s) => s > S.speed + 0.001);
  setSpeed(i < 0 ? SPEEDS[0] : SPEEDS[i]);
  toast(`Speed ${fmtSpeed(S.speed)}`, 'info', 1200);
}
function cycleLoop(announce = true) {
  const next = S.loopMode === 'off' ? 'all' : S.loopMode === 'all' ? 'one' : 'off';
  S.loopMode = next; S.settings.loopMode = next;
  updateLoopUi(); persistSettings();
  if (announce) toast(next === 'off' ? 'Repeat off' : next === 'all' ? 'Repeat all' : 'Repeat one', 'info', 1400);
  if (S.sheet === 'queue') { renderSheet(app, 'queue'); $('#sheet-body [data-qact="loop"]')?.focus(); }
}
function setAbPoint(which) {
  if (!S.info || !(S.duration > 0)) return;
  const t = player.time(); const cur = player.ab || { a: null, b: null };
  if (which === 'a') {
    player.setAb(t, cur.b != null && cur.b > t + 0.2 ? cur.b : null);
    toast(`A–B loop: A set at ${formatTime(t)}`, 'info', 1800);
  } else {
    if (cur.a == null) { toast('Set point A first ([)', 'error', 2200); return; }
    if (t <= cur.a + 0.2) { toast('Point B must be after point A', 'error', 2200); return; }
    player.setAb(cur.a, t);
    toast(`A–B loop: ${formatTime(cur.a)} – ${formatTime(t)}`, 'info', 2200);
  }
}
function clearAb() {
  if (player.ab && (player.ab.a != null || player.ab.b != null)) { player.setAb(null, null); toast('A–B loop cleared', 'info', 1400); }
}
function togglePlay() {
  if (!S.info || S.error) return;
  wake();
  player.toggle();
}

// ---------- capture, PiP, fullscreen ----------
function captureCanvas() {
  if (!S.info || S.info.isAudioOnly) return null;
  const w = video.videoWidth; const h = video.videoHeight;
  if (!w || !h) return null;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').drawImage(video, 0, 0, w, h);
  return c;
}
async function snapshot() {
  const c = captureCanvas(); if (!c) { toast('No video frame is ready to capture', 'error'); return null; }
  try {
    const fmt = S.settings.snapshotFormat === 'jpg' ? 'image/jpeg' : 'image/png';
    const base = (S.info && (S.info.title || titleFromPath(S.info.displayTarget || S.target || ''))) || 'Saral Player';
    const r = await call('snapshot.save', { dataUrl: c.toDataURL(fmt, 0.92), base });
    toast(`Snapshot saved: ${baseName(r.path)}`, 'success');
    return r.path;
  } catch (e) { toast('Snapshot failed: ' + errMsg(e), 'error'); return null; }
}
async function copyFrame() {
  const c = captureCanvas(); if (!c) { toast('No video frame is ready to copy', 'error'); return; }
  try { await call('snapshot.copy', { dataUrl: c.toDataURL('image/png') }); toast('Frame copied to clipboard', 'success'); }
  catch (e) { toast('Copy failed: ' + errMsg(e), 'error'); }
}
async function openSnapshotFolder() { try { await call('snapshot.openFolder'); } catch (e) { toast(errMsg(e), 'error'); } }
function pipAvailable() { return !!(document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function'); }
async function togglePip() {
  if (!pipAvailable()) { toast('Picture in picture is not available in this build. Use More options → Float window on top.', 'error'); return; }
  if (!S.info || S.info.isAudioOnly) { toast('Picture in picture works with video only', 'error'); return; }
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else await video.requestPictureInPicture();
  } catch (e) { toast('Picture in picture is not available: ' + errMsg(e), 'error'); }
}
function applyFullscreen(on) {
  playerEl.classList.toggle('is-fullscreen', !!on);
  $('#fs-icon-use').setAttribute('href', `/assets/icons.svg#i-${on ? 'arrows-in' : 'arrows-out'}`);
  const b = $('#btn-fullscreen');
  b.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Enter fullscreen');
  b.title = `${on ? 'Exit fullscreen' : 'Fullscreen'} (F)`;
  scheduleIdle();
}
async function toggleFullscreen() { try { await call('window.toggleFullscreen'); } catch (e) { toast(errMsg(e), 'error'); } }

// =====================================================================
// Part 4: sheets, modals, queue, playlists, menus, dialogs, keyboard, boot
// =====================================================================
const SHEET_BTNS = { queue: '#btn-queue', bookmarks: '#btn-bookmarks', tracks: '#btn-tracks', info: '#btn-info', channels: '#btn-channels' };
let idleTimer = 0;
let modalRelease = null;
let booted = false;
let readyResolve = null;
const ready = new Promise((res) => { readyResolve = res; });

function setSheetEscapeOverride(fn) { S.sheetEscapeOverride = typeof fn === 'function' ? fn : null; }
function closeSheet({ restoreFocus = true } = {}) {
  const kind = S.sheet;
  if (!kind) return;
  const focusWasInside = sheetEl.contains(document.activeElement);
  S.sheet = null; S.sheetEscapeOverride = null;
  sheetEl.hidden = true; playerEl.classList.remove('sheet-open');
  for (const id of Object.values(SHEET_BTNS)) $(id)?.setAttribute('aria-expanded', 'false');
  scheduleIdle();
  if (restoreFocus && focusWasInside && S.route === 'player') $(SHEET_BTNS[kind])?.focus();
}
function openSheet(kind) {
  if (S.route !== 'player' || !SHEET_BTNS[kind]) return;
  if (S.sheet === kind) { closeSheet(); return; }
  const focusWasInSheet = sheetEl.contains(document.activeElement);
  S.sheet = kind; S.sheetEscapeOverride = null;
  sheetEl.hidden = false; playerEl.classList.add('sheet-open');
  for (const [k, id] of Object.entries(SHEET_BTNS)) $(id)?.setAttribute('aria-expanded', String(k === kind));
  renderSheet(app, kind);
  if (!focusWasInSheet) {
    const first = sheetEl.querySelector('#sheet-body input, #sheet-body select, #sheet-body button, #sheet-body summary') || $('#sheet-close');
    first?.focus({ preventScroll: true });
  }
  wake();
}

function showModal({ kind = 'modal', html = '', initial = null } = {}) {
  if (S.modal) closeModal(true);
  const host = $('#modal-host');
  host.innerHTML = `<div class="modal-scrim">${html}</div>`;
  const scrim = host.firstElementChild;
  S.modal = kind;
  playerEl.classList.remove('idle');
  clearTimeout(idleTimer);
  scrim.addEventListener('mousedown', (e) => { if (e.target === scrim) closeModal(); });
  modalRelease = trapFocus(scrim, { initial: initial ? scrim.querySelector(initial) : null });
  return scrim.querySelector('.modal') || scrim.firstElementChild || scrim;
}
function closeModal(silent = false) {
  const host = $('#modal-host');
  if (!S.modal && !host.firstElementChild) return;
  const release = modalRelease; modalRelease = null;
  S.modal = null; S.confirmClear = null;
  if (release) release();
  host.innerHTML = '';
  if (!silent) scheduleIdle();
}
function confirmDialog({ title, text, confirmLabel = 'Delete', cancelLabel = 'Cancel' }) {
  return new Promise((resolve) => {
    const html = `<div class="modal small" role="alertdialog" aria-modal="true" aria-labelledby="confirm-h" aria-describedby="confirm-d">
      <div class="modal-main">
        <div class="modal-head"><h3 id="confirm-h">${esc(title)}</h3><button class="icon-btn" type="button" data-close aria-label="Close">${icon('x')}</button></div>
        <div class="modal-body"><p class="form-desc" id="confirm-d">${esc(text)}</p>
          <div class="panel-row" style="justify-content:flex-end;gap:8px;margin-top:18px">
            <button class="btn sm" type="button" data-confirm="no">${esc(cancelLabel)}</button>
            <button class="btn sm danger" type="button" data-confirm="yes">${esc(confirmLabel)}</button>
          </div></div>
      </div>
    </div>`;
    const dialog = showModal({ kind: 'confirm', html, initial: '[data-confirm="no"]' });
    dialog.addEventListener('click', (e) => {
      if (e.target.closest('[data-confirm="yes"]')) { closeModal(); resolve(true); }
      else if (e.target.closest('[data-confirm="no"]') || e.target.closest('[data-close]')) { closeModal(); resolve(false); }
    });
  });
}

// ---------- idle auto-hide ----------
const controlsEl = $('#controls');
const topbarEl = $('#topbar');
function inChrome(el) { return !!(el && (topbarEl.contains(el) || controlsEl.contains(el) || sheetEl.contains(el))); }
function scheduleIdle() {
  clearTimeout(idleTimer);
  if (S.route !== 'player' || S.modal || S.sheet || S.error || S.playerState !== 'playing') { playerEl.classList.remove('idle'); return; }
  if (inChrome(document.activeElement) || controlsEl.matches(':hover') || topbarEl.matches(':hover')) { playerEl.classList.remove('idle'); return; }
  idleTimer = setTimeout(() => {
    if (S.route === 'player' && S.playerState === 'playing' && !S.modal && !S.sheet && !S.error && !inChrome(document.activeElement)
      && !controlsEl.matches(':hover') && !topbarEl.matches(':hover')) playerEl.classList.add('idle');
  }, 2600);
}
function wake() { if (playerEl.classList.contains('idle')) playerEl.classList.remove('idle'); scheduleIdle(); }

// ---------- library actions ----------
function setView(view, plId = null) {
  const next = ['all', 'continue', 'audio', 'playlist', 'live'].includes(view) ? view : 'all';
  if (next !== S.view) S.query = '';
  S.view = next;
  S.activePlaylistId = S.view === 'playlist' && plId != null ? Number(plId) : null;
  renderLibrary(app);
  if (S.view === 'live') ensureLive(app);
}
function setQuery(q) { S.query = String(q ?? ''); renderLibrary(app); }
async function playFromHistory(path, { startAt = null } = {}) {
  if (!path) return;
  let i = S.queue.indexOf(path);
  if (i < 0) { S.queue.unshift(path); i = 0; persistQueue(); }
  S.index = i;
  await playIndex(i, { startAt });
}
function playHistoryItem(path) { return playFromHistory(path); }
async function playPlaylistItem(plId, idx, opts = {}) {
  const pl = S.playlists.find((p) => p.id === Number(plId));
  if (!pl || !pl.items.length) return;
  S.queue = [...pl.items]; S.index = clamp(Number(idx) || 0, 0, S.queue.length - 1);
  persistQueue();
  await playIndex(S.index, opts);
}
async function exportM3u(items, name) {
  if (!items.length) { toast('Nothing to export', 'error'); return; }
  const r = await call('m3u.export', { items });
  const s = await call('dialog.saveM3u', { text: r.text, name });
  if (s.path) toast(`Playlist exported: ${baseName(s.path)}`, 'success');
}
async function exportPlaylist(plId) {
  const pl = S.playlists.find((p) => p.id === Number(plId)); if (!pl) return;
  try { await exportM3u(pl.items, pl.name); } catch (e) { toast('Export failed: ' + errMsg(e), 'error'); }
}
async function exportM3uFromQueue() {
  try { await exportM3u(S.queue, 'Saral Player queue'); } catch (e) { toast('Export failed: ' + errMsg(e), 'error'); }
}
async function deletePlaylist(plId) {
  const pl = S.playlists.find((p) => p.id === Number(plId)); if (!pl) return;
  const ok = await confirmDialog({ title: 'Delete playlist?', text: `“${pl.name}” will be removed from your library. The media files on disk are not touched.`, confirmLabel: 'Delete playlist' });
  if (!ok) return;
  try {
    await call('playlists.delete', { id: pl.id });
    S.playlists = S.playlists.filter((p) => p.id !== pl.id);
    if (S.view === 'playlist' && S.activePlaylistId === pl.id) { S.view = 'all'; S.activePlaylistId = null; }
    renderLibrary(app); toast(`Playlist deleted: ${pl.name}`, 'info', 2000);
  } catch (e) { toast('Playlist could not be deleted: ' + errMsg(e), 'error'); }
}
async function copyText(text, msg = 'Copied') {
  try { await call('clipboard.writeText', { text: String(text ?? '') }); toast(msg, 'success', 1800); }
  catch (e) { toast('Copy failed: ' + errMsg(e), 'error'); }
}
let ytdlpBusy = false;
async function downloadYtdlp() {
  if (ytdlpBusy) return;
  ytdlpBusy = true;
  toast('Downloading yt-dlp… (about 18 MB, one time)', 'info', 5000);
  try {
    await call('ytdlp.ensure');
    toast('yt-dlp is ready — open the link again.', 'success', 6000);
  } catch (e) {
    toast('yt-dlp download failed: ' + errMsg(e), 'error', 7000);
  }
  ytdlpBusy = false;
}

async function copyDiagnostics() {
  const m = S.meta || {};
  const lines = [
    `Saral Player ${m.version || ''} diagnostics — ${new Date().toISOString()}`,
    `Platform: ${m.platform || ''} · Electron ${m.electron || ''} · Chromium ${m.chrome || ''}`,
    `FFmpeg: ${m.ffmpeg || 'n/a'}`,
    `FFprobe: ${m.ffprobe || 'n/a'}`,
    `Stream protocols: ${(S.protocols || []).join(' ') || 'unknown'}`,
    `Speech tool: ${S.tools && S.tools.asr && S.tools.asr.ready ? 'ready' : 'not downloaded'}`,
    `User data: ${m.userData || ''}`,
    `Last player error: ${S.error ? `${S.error.msg}${S.error.detail ? ' — ' + S.error.detail : ''}` : 'none'}`,
    `Settings: theme=${S.settings.theme} volume=${S.settings.volume} speed=${S.settings.defaultSpeed} skipStep=${S.settings.skipStep} normalise=${S.settings.normalize} liveSource=${S.settings.liveSource}`,
  ];
  await copyText(lines.join('\n'), 'Diagnostics copied');
}
async function revealTarget(target) {
  const t = target || S.target;
  if (!t || isUrl(t)) return;
  try { await call('shell.reveal', { target: t }); } catch (e) { toast('Could not show the file: ' + errMsg(e), 'error'); }
}
async function clearHistoryPart(kind) {
  try {
    if (kind === 'history') { await call('history.clear'); S.history = []; }
    else if (kind === 'playlists') {
      for (const pl of S.playlists) await call('playlists.delete', { id: pl.id });
      S.playlists = []; if (S.view === 'playlist') { S.view = 'all'; S.activePlaylistId = null; }
    } else if (kind === 'bookmarks') {
      const r = await call('bookmarks.list');
      for (const b of (r.items || [])) await call('bookmarks.remove', { id: b.id });
      S.bookmarks = []; S.bookmarkTotal = 0;
      if (S.sheet === 'bookmarks') renderSheet(app, 'bookmarks');
    }
    S.confirmClear = null;
    renderLibrary(app);
    toast('Cleared', 'success', 1600);
  } catch (e) { toast('Could not clear: ' + errMsg(e), 'error'); }
}

// ---------- opening media ----------
async function openPaths(paths, { append = false } = {}) {
  const list = (Array.isArray(paths) ? paths : [paths]).map((p) => String(p || '')).filter(Boolean);
  if (!list.length) return;
  const subs = list.filter((p) => !isUrl(p) && SUB_RE.test(p));
  const media = list.filter((p) => isUrl(p) || !SUB_RE.test(p));
  if (subs.length && !media.length) {
    if (S.route === 'player' && S.info) {
      for (const f of subs.slice(0, 2)) await loadSubtitlePath(S.subSlots.primary ? 'secondary' : 'primary', f);
    } else toast('Open a video first, then drop a subtitle file on it', 'error');
    return;
  }
  const skipped = media.filter((p) => !isUrl(p) && M3U_RE.test(p)).length;
  const playable = media.filter((p) => isUrl(p) || !M3U_RE.test(p));
  if (!playable.length) { toast('Use Queue → Open M3U to load a playlist file', 'error'); return; }
  if (append) { const n = await appendQueue(playable); toast(n ? `Added ${n} item${n === 1 ? '' : 's'} to queue` : 'Already in the queue', n ? 'success' : 'info', 2000); }
  else {
    if (S.route === 'player' && S.info) await saveProgress();
    S.queue = [...playable]; S.index = 0; S.shuffle = false; persistQueue();
    await playIndex(0);
  }
  if (skipped) toast('Playlist files dropped here are skipped — use Queue → Open M3U', 'info', 3000);
}
async function openFilesDialog(append = false) {
  await openPaths((await call('dialog.openFiles').catch(() => ({ paths: [] }))).paths || [], { append });
}
async function openFolderDialog(append = false) {
  const r = await call('dialog.openFolder').catch(() => ({ paths: [] }));
  const dir = r.paths && r.paths[0]; if (!dir) return;
  try {
    const paths = (await call('folder.scan', { dir })).paths || [];
    if (!paths.length) { toast('No media files found in that folder', 'error'); return; }
    await openPaths(paths, { append });
  } catch (e) { toast('Folder could not be opened: ' + errMsg(e), 'error'); }
}
async function openM3uDialog(append = false) {
  let r; try { r = await call('dialog.openM3u'); } catch (e) { toast('Playlist could not be opened: ' + errMsg(e), 'error'); return; }
  if (!r || !r.text) return;
  try {
    const paths = ((await call('m3u.parse', { text: r.text })).paths || []).filter(Boolean);
    if (!paths.length) { toast('That playlist has no playable entries', 'error'); return; }
    await openPaths(paths, { append });
  } catch (e) { toast('Playlist could not be read: ' + errMsg(e), 'error'); }
}

// ---------- queue ----------
function refreshQueueSheet(focusSel) {
  if (S.sheet !== 'queue') return;
  const body = $('#sheet-body'); const top = body.scrollTop;
  const active = document.activeElement; const activeId = active && active.id;
  renderSheet(app, 'queue');
  body.scrollTop = top;
  const inBody = body.contains(document.activeElement) && activeId && document.activeElement.id === activeId;
  if (focusSel) {
    const el = body.querySelector(focusSel);
    if (el && !el.disabled) { el.focus(); return; }
    (body.querySelector('[data-qplay].current') || body.querySelector('[data-qadd]') || $('#sheet-close'))?.focus();
  } else if (!inBody && !body.contains(document.activeElement) && document.activeElement !== active) {
    // focus was lost by the re-render (e.g. clicked button) — keep it near the queue controls
    $('#sheet-close')?.focus();
  }
}
async function appendQueue(paths) {
  const seen = new Set(S.queue); const add = [];
  for (const p of paths) { if (p && !seen.has(p)) { seen.add(p); add.push(p); } }
  if (add.length) { S.queue.push(...add); await persistQueue(); if (S.sheet === 'queue') refreshQueueSheet(); }
  return add.length;
}
function queuePlay(i) { return playIndex(Number(i)); }
function queueRemove(i) {
  i = Number(i);
  if (!(i >= 0 && i < S.queue.length)) return;
  S.queue.splice(i, 1);
  if (S.route === 'player' && S.index >= 0) {
    if (i < S.index) S.index--;
    else if (i === S.index) S.index = Math.min(i, S.queue.length - 1);
  }
  if (S.index >= S.queue.length) S.index = S.queue.length - 1;
  persistQueue();
  const next = S.queue.length ? `[data-qplay="${Math.min(i, S.queue.length - 1)}"]` : '[data-qadd]';
  refreshQueueSheet(next);
}
function queueReorder(from, to, focusSel) {
  from = Number(from); to = Number(to);
  if (from === to || !(from >= 0 && to >= 0 && from < S.queue.length && to < S.queue.length)) return;
  const cur = S.route === 'player' && S.index >= 0 && S.index < S.queue.length ? S.queue[S.index] : null;
  const [moved] = S.queue.splice(from, 1); S.queue.splice(to, 0, moved);
  if (cur != null) S.index = Math.max(0, S.queue.indexOf(cur));
  persistQueue();
  refreshQueueSheet(focusSel || `[data-qplay="${to}"]`);
}
function queueAdd(kind) {
  if (kind === 'files') return openFilesDialog(true);
  if (kind === 'folder') return openFolderDialog(true);
  if (kind === 'url') return app.openUrlDialog({ append: true });
  if (kind === 'm3u') return openM3uDialog(true);
}
function toggleShuffle() {
  S.shuffle = !S.shuffle;
  toast(S.shuffle ? 'Shuffle on' : 'Shuffle off', 'info', 1400);
  refreshQueueSheet('[data-qact="shuffle"]');
}
async function savePlaylistFromQueue(name) {
  const n = String(name || '').trim();
  if (!n) { toast('Enter a playlist name first', 'error'); $('#queue-playlist-name')?.focus(); return; }
  if (!S.queue.length) { toast('The queue is empty — add media before saving a playlist', 'error'); return; }
  try {
    await call('playlists.save', { name: n, items: S.queue });
    await refreshPlaylists(); renderLibrary(app);
    refreshQueueSheet('[data-qact="save-playlist"]');
    toast(`Playlist saved: ${n}`, 'success', 2200);
  } catch (e) { toast('Playlist could not be saved: ' + errMsg(e), 'error'); }
}

// ---------- bookmarks ----------
async function bookmarkAdd(label = '') {
  if (S.route !== 'player' || !S.target || !S.info) return false;
  const key = itemPath(); const t = player.time();
  try {
    const r = await call('bookmarks.add', { path: key, at: t, label: String(label || '').trim().slice(0, 80), note: '', thumb: String(Math.floor(t)) });
    if (r && r.item) {
      S.bookmarks = [...S.bookmarks, r.item].sort((a, b) => a.at - b.at);
      S.bookmarkTotal++;
      toast(`Bookmark added at ${formatTime(t)}`, 'success', 2000);
      if (S.sheet === 'bookmarks') { renderSheet(app, 'bookmarks'); $('#bm-label')?.focus(); }
    }
    return true;
  } catch (e) { toast('Bookmark could not be added: ' + errMsg(e), 'error'); return false; }
}
function bookmarkJump(b) {
  if (!b || !S.info) return;
  if (!(S.duration > 0)) return;
  jumpTo(clamp(Number(b.at) || 0, 0, Math.max(0, S.duration - 0.1)));
}
async function bookmarkRemove(id) {
  id = Number(id);
  if (!S.bookmarks.some((x) => x.id === id)) return;
  try {
    await call('bookmarks.remove', { id });
    S.bookmarks = S.bookmarks.filter((x) => x.id !== id);
    S.bookmarkTotal = Math.max(0, S.bookmarkTotal - 1);
    if (S.editingBookmark === id) S.editingBookmark = null;
    if (S.sheet === 'bookmarks') { renderSheet(app, 'bookmarks'); ($('#sheet-body [data-bmjump]') || $('#bm-label') || $('#sheet-close'))?.focus(); }
  } catch (e) { toast('Bookmark could not be deleted: ' + errMsg(e), 'error'); }
}
function setEditingBookmark(id) {
  S.editingBookmark = id == null ? null : Number(id);
  if (S.sheet === 'bookmarks') renderSheet(app, 'bookmarks');
  else if (S.sheetEscapeOverride) setSheetEscapeOverride(null);
}
async function bookmarkRename(id, label) {
  id = Number(id);
  const n = String(label || '').trim().slice(0, 80);
  try {
    const r = await call('bookmarks.update', { id, patch: { label: n } });
    if (r && r.item) S.bookmarks = S.bookmarks.map((x) => (x.id === id ? r.item : x));
    S.editingBookmark = null;
    if (S.sheet === 'bookmarks') { renderSheet(app, 'bookmarks'); $(`#sheet-body [data-bmeditbtn="${id}"]`)?.focus(); }
  } catch (e) { toast('Bookmark could not be renamed: ' + errMsg(e), 'error'); }
}

// ---------- EQ ----------
function setEqPreset(name) {
  const key = EQ_KEY_BY_NAME[name] || String(name || 'flat').toLowerCase();
  const bands = EQ_PRESETS[presetNameFromKey(key)] || EQ_PRESETS.Flat;
  setSetting({ eqEnabled: true, eqPreset: key, eqBands: [...bands] });
}
function setEqBand(i, v) {
  const bands = currentEqBands();
  bands[i] = clamp(Number(v) || 0, -12, 12);
  setSetting({ eqPreset: 'custom', eqBands: bands });
}

// ---------- context menus ----------
function menuItemsFor(path, opts = {}) {
  const local = !isUrl(path);
  const fromPlaylist = !!(opts.fromPlaylist && opts.playlistId != null);
  return [
    { id: 'play', label: 'Play' },
    { id: 'play-start', label: 'Play from start' },
    { id: 'queue-add', label: 'Add to queue' },
    { separator: true },
    { id: 'copy-path', label: 'Copy path' },
    { id: 'reveal', label: 'Show in folder', enabled: local },
    { separator: true },
    ...(fromPlaylist ? [{ id: 'pl-remove', label: 'Remove from playlist' }] : []),
    { id: 'history-remove', label: 'Remove from history' },
  ];
}
async function cardMenu(path, opts = {}) {
  if (!path) return;
  S.menuCtx = { path, opts: opts || {} };
  try { await call('contextMenu.show', { items: menuItemsFor(path, opts) }); } catch (e) { toast(errMsg(e), 'error'); }
}
function playerMenuItems() {
  const audioOn = !!(S.info && !S.info.isAudioOnly);
  const ab = player.ab || {};
  return [
    { id: 'p-snapshot', label: 'Save snapshot', enabled: audioOn },
    { id: 'p-copyframe', label: 'Copy frame to clipboard', enabled: audioOn },
    { id: 'p-snapshot-dir', label: 'Open snapshot folder' },
    { separator: true },
    { id: 'p-pip', label: 'Picture in picture', enabled: audioOn && pipAvailable() },
    { id: 'p-float', label: 'Float window on top', checked: !!S.settings.floatOnTop },
    { separator: true },
    { id: 'p-fit-contain', label: 'Fit: contain', checked: S.viewFit === 'contain' },
    { id: 'p-fit-cover', label: 'Fit: cover', checked: S.viewFit === 'cover' },
    { id: 'p-fit-fill', label: 'Fit: fill', checked: S.viewFit === 'fill' },
    { id: 'p-aspect', label: `Aspect override: ${S.aspect === 'auto' ? 'Auto' : S.aspect}` },
    { separator: true },
    { id: 'p-fx-none', label: 'Effect: Normal', checked: S.fx === 'none' },
    { id: 'p-fx-vivid', label: 'Effect: Vivid', checked: S.fx === 'vivid' },
    { id: 'p-fx-warm', label: 'Effect: Warm', checked: S.fx === 'warm' },
    { id: 'p-fx-cool', label: 'Effect: Cool', checked: S.fx === 'cool' },
    { id: 'p-fx-night', label: 'Effect: Night', checked: S.fx === 'night' },
    { id: 'p-fx-mono', label: 'Effect: Mono', checked: S.fx === 'mono' },
    { separator: true },
    { id: 'p-rotate', label: 'Rotate right 90°' },
    { id: 'p-flip', label: 'Flip horizontally', checked: !!S.flip },
    { separator: true },
    { id: 'p-speed-reset', label: 'Reset speed to 1×', enabled: Math.abs(S.speed - 1) > 0.001 },
    { id: 'p-ab-clear', label: 'Clear A–B loop', enabled: ab.a != null || ab.b != null },
  ];
}
async function playerMenu() {
  if (S.route !== 'player' || !S.info) return;
  S.menuCtx = { path: null, opts: { player: true } };
  try { await call('contextMenu.show', { items: playerMenuItems().slice(0, 24) }); } catch (e) { toast(errMsg(e), 'error'); }
}
const ASPECTS = ['auto', '16:9', '4:3', '1:1', '21:9'];
async function onMenuAction(id) {
  if (!id) return;
  const ctx = S.menuCtx || {}; const path = ctx.path; const opts = ctx.opts || {};
  if (id === 'p-snapshot') return snapshot();
  if (id === 'p-copyframe') return copyFrame();
  if (id === 'p-snapshot-dir') return openSnapshotFolder();
  if (id === 'p-pip') return togglePip();
  if (id === 'p-float') {
    const on = !S.settings.floatOnTop;
    try { await call('window.setAlwaysOnTop', { on }); setSetting({ floatOnTop: on }); toast(on ? 'Window will stay on top' : 'Window is no longer on top', 'info', 1800); }
    catch (e) { toast(errMsg(e), 'error'); }
    return;
  }
  if (id.startsWith('p-fit-')) { S.viewFit = id.slice(6); applyStageTransforms(); toast(`Fit: ${S.viewFit}`, 'info', 1200); return; }
  if (id === 'p-aspect') { S.aspect = ASPECTS[(ASPECTS.indexOf(S.aspect) + 1) % ASPECTS.length]; applyStageTransforms(); toast(`Aspect: ${S.aspect === 'auto' ? 'Auto' : S.aspect}`, 'info', 1400); return; }
  if (id === 'p-rotate') { S.rotate = (S.rotate + 90) % 360; applyStageTransforms(); toast(S.rotate ? `Rotated ${S.rotate}°` : 'Rotation reset', 'info', 1200); return; }
  if (id === 'p-flip') { S.flip = !S.flip; applyStageTransforms(); toast(S.flip ? 'Flipped horizontally' : 'Flip off', 'info', 1200); return; }
  if (id.startsWith('p-fx-')) { S.fx = id.slice(5); applyStageTransforms(); toast(`Effect: ${S.fx}`, 'info', 1200); return; }
  if (id === 'p-speed-reset') { setSpeed(1); toast('Speed 1×', 'info', 1200); return; }
  if (id === 'p-ab-clear') return clearAb();

  if (!path) return;
  const inPlaylist = !!(opts.fromPlaylist && opts.playlistId != null);
  if (id === 'play') return inPlaylist ? playPlaylistItem(opts.playlistId, opts.index) : playFromHistory(path);
  if (id === 'play-start') return inPlaylist ? playPlaylistItem(opts.playlistId, opts.index, { startAt: 0 }) : playFromHistory(path, { startAt: 0 });
  if (id === 'queue-add') { const n = await appendQueue([path]); toast(n ? 'Added to queue' : 'Already in the queue', n ? 'success' : 'info', 1800); return; }
  if (id === 'copy-path') return copyText(path, 'Path copied');
  if (id === 'reveal') return revealTarget(path);
  if (id === 'pl-remove') {
    const pl = S.playlists.find((p) => p.id === Number(opts.playlistId)); if (!pl) return;
    try {
      await call('playlists.save', { name: pl.name, items: pl.items.filter((_, i) => i !== Number(opts.index)) });
      await refreshPlaylists(); renderLibrary(app); toast('Removed from playlist', 'info', 1800);
    } catch (e) { toast('Could not remove from playlist: ' + errMsg(e), 'error'); }
    return;
  }
  if (id === 'history-remove') {
    try { await call('history.remove', { path }); await refreshHistory(); renderLibrary(app); toast('Removed from history', 'info', 1800); }
    catch (e) { toast('Could not remove from history: ' + errMsg(e), 'error'); }
  }
}

// ---------- keyboard ----------
function onKeyDown(e) {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key;
  const t = e.target;
  if (S.modal) {
    if (key === 'Escape') { e.preventDefault(); closeModal(); }
    return;
  }
  if (mod) {
    if (e.altKey) return;
    if (key.toLowerCase() === 'o') { e.preventDefault(); openFilesDialog(false); }
    else if (key === ',') { e.preventDefault(); openSettings(app, S.settingsTab || 'appearance'); }
    return;
  }
  const typing = isTyping(t);
  const isRange = t && t.tagName === 'INPUT' && t.type === 'range';
  if (typing) {
    if (key === 'Escape' && S.sheet && S.sheetEscapeOverride && S.sheetEscapeOverride()) e.preventDefault();
    return;
  }
  if (isRange && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(key)) return;
  if (key === ' ' || key === 'Enter') {
    if (t && ['BUTTON', 'A', 'SUMMARY', 'SELECT', 'INPUT'].includes(t.tagName)) return;
  }
  if (key === 'Escape') {
    if (S.sheet) { e.preventDefault(); if (S.sheetEscapeOverride && S.sheetEscapeOverride()) return; closeSheet(); return; }
    if (S.route === 'player' && playerEl.classList.contains('is-fullscreen')) { e.preventDefault(); call('window.setFullscreen', { on: false }).catch(() => {}); return; }
    if (S.route === 'player') { e.preventDefault(); backToLibrary(); return; }
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    return;
  }
  if (key === '?' || (key === '/' && S.route !== 'player')) { e.preventDefault(); openShortcuts(app); return; }
  if (S.route !== 'player') return;
  const shift = e.shiftKey;
  const alt = e.altKey;
  const ctrl = e.ctrlKey || e.metaKey;
  const k = key.length === 1 ? key.toLowerCase() : key;
  const step = Number(S.settings.skipStep) || 10;
  if (key === ' ' || k === 'k') { e.preventDefault(); togglePlay(); }
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    e.preventDefault();
    const dir = key === 'ArrowRight' ? 1 : -1;
    if (shift) jumpChapter(dir);
    else if (alt) seekBy(3 * dir);
    else if (ctrl) seekBy(60 * dir);
    else seekBy(step * dir);
  }
  else if (k === 'j') { e.preventDefault(); seekBy(-30); }
  else if (k === 'l') { e.preventDefault(); cycleLoop(); }
  else if (k === 'n') { e.preventDefault(); nextTrack(shift ? -1 : 1); }
  else if (k === 'b' && shift) { e.preventDefault(); bookmarkAdd(''); }
  else if (k === 'b') { e.preventDefault(); openSheet('bookmarks'); }
  else if (key === 'ArrowUp') { e.preventDefault(); nudgeVolume(0.05); }
  else if (key === 'ArrowDown') { e.preventDefault(); nudgeVolume(-0.05); }
  else if (k === 'm') { e.preventDefault(); toggleMute(); }
  else if (k === 'c') { e.preventDefault(); toggleSubtitles(); }
  else if (k === 't') { e.preventDefault(); openSheet('tracks'); }
  else if (key === '[') { e.preventDefault(); setAbPoint('a'); }
  else if (key === ']') { e.preventDefault(); setAbPoint('b'); }
  else if (key === '\\') { e.preventDefault(); clearAb(); }
  else if (k === 'f') { e.preventDefault(); toggleFullscreen(); }
  else if (k === 's' && shift) { e.preventDefault(); snapshot(); }
  else if (k === 's') { e.preventDefault(); backToLibrary(); }
  else if (k === 'q') { e.preventDefault(); openSheet('queue'); }
  else if (k === 'i') { e.preventDefault(); openSheet('info'); }
  else if (key === 'Home') { e.preventDefault(); jumpTo(0); }
  else if (key === 'End') { e.preventDefault(); if (S.duration > 0) jumpTo(S.duration); }
  else if (key === ',' || key === '<') { e.preventDefault(); speedStep(-0.25); }
  else if (key === '.' || key === '>') { e.preventDefault(); speedStep(0.25); }
  else if (k === '+') { e.preventDefault(); speedStep(0.25); }
  else if (k === '-') { e.preventDefault(); speedStep(-0.25); }
  else if (k === '=') { e.preventDefault(); setSpeed(1); }
  else if (k === 'e' && shift) { e.preventDefault(); player.frameStep(-1).catch(() => {}); }
  else if (k === 'e') { e.preventDefault(); player.frameStep(1).catch(() => {}); }
  else if (k === 'v') { e.preventDefault(); cycleSubtitles(); }
  else if (k === 'g') { e.preventDefault(); nudgeSubOffset(-0.05); }
  else if (k === 'h') { e.preventDefault(); nudgeSubOffset(0.05); }
  else if (k === 'p' && shift) { e.preventDefault(); togglePip(); }
  else if (k === 'p') { e.preventDefault(); nextTrack(-1); }
  else if (key === '?' || key === '/') { e.preventDefault(); openShortcuts(app); }
}

// ---------- events ----------
function hasFiles(e) { const dt = e.dataTransfer; return !!(dt && Array.from(dt.types || []).includes('Files')); }
function wireUi() {
  $('#btn-play').addEventListener('click', togglePlay);
  $('#btn-skip-back').addEventListener('click', () => seekBy(-(Number(S.settings.skipStep) || 10)));
  $('#btn-skip-fwd').addEventListener('click', () => seekBy(Number(S.settings.skipStep) || 10));
  $('#btn-mute').addEventListener('click', toggleMute);
  const vol = $('#vol');
  vol.addEventListener('input', () => setVolume(Number(vol.value) / 100));
  $('#btn-speed').addEventListener('click', cycleSpeed);
  $('#btn-speed').addEventListener('contextmenu', (e) => { e.preventDefault(); setSpeed(1); });
  $('#btn-loop').addEventListener('click', () => cycleLoop());
  $('#btn-ab').addEventListener('click', () => {
    const ab = player.ab || {};
    if (ab.a == null) setAbPoint('a'); else if (ab.b == null) setAbPoint('b'); else clearAb();
  });
  $('#btn-subs').addEventListener('click', toggleSubtitles);
  $('#btn-pip').addEventListener('click', togglePip);
  $('#btn-fullscreen').addEventListener('click', toggleFullscreen);
  $('#btn-back').addEventListener('click', backToLibrary);
  for (const [kind, id] of Object.entries(SHEET_BTNS)) { const b = $(id); if (b) { b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-controls', 'sheet'); b.addEventListener('click', () => openSheet(kind)); } }
  $('#btn-more').addEventListener('click', playerMenu);
  $('#sheet-close').addEventListener('click', () => closeSheet());
  $('#btn-error-retry').addEventListener('click', retryCurrent);
  $('#btn-error-back').addEventListener('click', backToLibrary);
  $('#btn-shortcuts').addEventListener('click', () => openShortcuts(app));
  $('#btn-settings').addEventListener('click', () => openSettings(app, S.settingsTab || 'appearance'));

  // stage: single click toggles play, double click toggles fullscreen
  const stage = $('#stage'); let clickTimer = 0;
  stage.addEventListener('click', (e) => {
    if (e.target.closest('#player-error') || e.target.closest('button')) return;
    const detail = e.detail;
    if (detail >= 2) { clearTimeout(clickTimer); clickTimer = 0; return; }
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => { clickTimer = 0; togglePlay(); }, 230);
  });
  stage.addEventListener('dblclick', (e) => {
    if (e.target.closest('#player-error')) return;
    clearTimeout(clickTimer); clickTimer = 0;
    toggleFullscreen();
  });
  stage.addEventListener('wheel', (e) => {
    if (!S.info) return;
    e.preventDefault();
    nudgeVolume(e.deltaY < 0 ? 0.05 : -0.05);
  }, { passive: false });

  // idle / wake
  playerEl.addEventListener('pointermove', wake);
  playerEl.addEventListener('pointerdown', wake);
  controlsEl.addEventListener('pointerleave', scheduleIdle);
  topbarEl.addEventListener('pointerleave', scheduleIdle);
  controlsEl.addEventListener('focusin', wake);
  controlsEl.addEventListener('focusout', () => setTimeout(scheduleIdle, 0));
  topbarEl.addEventListener('focusin', wake);
  topbarEl.addEventListener('focusout', () => setTimeout(scheduleIdle, 0));

  // drag & drop
  let dragDepth = 0; const dropOverlay = $('#drop-overlay');
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; dropOverlay.hidden = false; });
  window.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dropOverlay.hidden = true; });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); dragDepth = 0; dropOverlay.hidden = true;
    const paths = Array.from(e.dataTransfer.files || []).map((f) => { try { return window.saral.getPathForFile(f); } catch { return ''; } }).filter(Boolean);
    if (paths.length) openPaths(paths);
  });

  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', () => { if (S.route === 'player') { if (S.aspect !== 'auto') applyStageTransforms(); scheduleIdle(); } });
  window.addEventListener('pagehide', () => { clearTimeout(settingsTimer); settingsTimer = 0; call('settings.save', S.settings).catch(() => {}); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveProgress(); });
}

function wireEvents() {
  window.saral.on('fullscreen', (p) => {
    const on = !!(p && p.fullscreen);
    applyFullscreen(on); updateAbMarker();
    if (S.aspect !== 'auto') applyStageTransforms();
  });
  window.saral.on('open-files', (p) => { if (p && p.paths && p.paths.length) openPaths(p.paths); });
  window.saral.on('menu-action', (p) => { if (p && p.id) onMenuAction(p.id); });
  window.saral.on('asr-progress', (p) => {
    if (!S.asr.busy || !p) return;
    S.asr.progress = { ...p };
    if (S.asr.mode === 'download' && p.stage === 'done') { S.asr.progress = { stage: 'done', percent: 100 }; asrRefreshUi(); return; }
    asrRefreshUi(false);
  });
  window.saral.on('ytdlp-progress', (p) => { if (p) S.ytdlpProgress = { ...p }; });
}

// ---------- boot ----------
const DEFAULT_SETTINGS = {
  theme: 'dark', reduceMotion: false, resume: true, autoplayNext: true, skipStep: 10, defaultSpeed: 1,
  sidecarSubs: true, subtitleLang: '', snapshotDir: '', snapshotFormat: 'png',
  volume: 1, muted: false, eqEnabled: false, eqPreset: 'flat', eqBands: null,
  normalize: false, nightMode: false, boost: 100, loopMode: 'off', floatOnTop: false, liveSource: 'in', hwEncode: true,
  subStyle: { ...DEFAULT_STYLE },
};

async function boot() {
  const safe = async (action, body) => { try { return await call(action, body); } catch { return null; } };
  wireUi();
  wireEvents();
  S.meta = (await safe('app.meta')) || {};
  const [st, tl, pr, hs, pl, q, bm] = await Promise.all([
    safe('settings.load'), call('tools.status').catch(() => null), safe('protocols'), safe('history.list', { limit: 100 }),
    safe('playlists.list'), safe('queue.get'), safe('bookmarks.list'),
  ]);
  S.settings = { ...DEFAULT_SETTINGS, ...(st || {}) };
  S.subStyle = { ...DEFAULT_STYLE, ...(S.settings.subStyle || {}) };
  S.settings.subStyle = { ...S.subStyle };
  S.tools = (await safe('tools.status')) || { ffmpeg: S.meta.ffmpeg || '', ffprobe: S.meta.ffprobe || '', asr: null };
  S.asr.status = S.tools.asr || null;
  S.protocols = (pr && pr.protocols) || [];
  S.history = (hs && hs.items) || [];
  S.playlists = (pl && pl.items) || [];
  S.queue = (q && q.paths) || [];
  S.bookmarkTotal = ((bm && bm.items) || []).length;
  S.loopMode = ['off', 'all', 'one'].includes(S.settings.loopMode) ? S.settings.loopMode : 'off';
  applyTheme(); applyReduceMotion();
  subs.applyStyle(S.subStyle);
  syncDsp(); updateSkipUi(); updateLoopUi(); updateVolumeUi();
  player.setSpeed(Number(S.settings.defaultSpeed) || 1);
  if (S.settings.floatOnTop) call('window.setAlwaysOnTop', { on: true }).catch(() => {});
  initLibrary(app);
  applyRoute();
  renderLibrary(app);
  booted = true;
  if (S.meta.test) {
    document.documentElement.dataset.test = '1';
    window.__test = {
      ready, app, S, call,
      open: openPaths, playIndex: (i, o) => playIndex(i, o), back: backToLibrary, retry: retryCurrent,
      menu: onMenuAction, menuItems: menuItemsFor, playerMenuItems, cardMenu, playerMenu,
      openSheet, closeSheet, openSettings: (tab) => openSettings(app, tab), openShortcuts: () => openShortcuts(app), openUrlDialog: () => openUrlDialog(app),
      confirmDialog, snapshot, copyFrame, toggleFullscreen, setSpeed, cycleSpeed, jumpTo, seekBy, togglePlay, toggleSubtitles,
      setSubtitle, setSubOffset, setSubStyle, loadSubtitlePath, measureLoudness, transcribe, cancelAsr, downloadAsr,
      queueAdd, appendQueue, refreshQueueSheet, saveProgress, onEnded, undoResume: () => jumpTo(0),
      setView, ensureLive: (o) => ensureLive(app, o), playLiveChannel: (i) => playLiveChannel(app, i), downloadYtdlp,
      wait: (ms) => new Promise((r) => setTimeout(r, ms)), toast,
    };
  }
  readyResolve(true);
}

boot().catch((e) => {
  // Never leave an empty window without a hint of what failed.
  try { toast('Saral Player could not finish starting: ' + errMsg(e), 'error', 8000); } catch {}
  console.error(e);
  readyResolve(false);
});
