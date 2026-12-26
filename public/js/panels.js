// Panels (tracks, queue, bookmarks, info), settings modal, shortcuts and URL dialog.
import { $, esc, icon, formatTime, formatBytes, formatRate, titleFromPath } from './ui.js';
import { EQ_FREQS, EQ_PRESETS } from './dsp.js';
import { renderChannelsSheet } from './live.js';

const STYLE_FAMILIES = ['Inter', 'Serif', 'Mono', 'Rounded'];

export const EQ_KEY_BY_NAME = { Flat: 'flat', 'Bass Boost': 'bass', Rock: 'rock', Pop: 'pop', Jazz: 'jazz', Classical: 'classical', Vocal: 'vocal', Cinema: 'cinema' };
export function presetNameFromKey(key) {
  const k = String(key || 'flat').toLowerCase();
  return Object.keys(EQ_KEY_BY_NAME).find((n) => EQ_KEY_BY_NAME[n] === k) || 'Flat';
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fmtOffset = (v) => `${v > 0 ? '+' : ''}${round2(v).toFixed(2)} s`;
const fmtLufs = (v) => (Number.isFinite(v) ? `${v.toFixed(1)} LUFS` : 'Not measured');

// ---------- shared style controls (sheet + settings) ----------
function styleControlsHtml(app) {
  const st = app.S.subStyle || {};
  return `<div class="style-grid">
    <label class="style-row"><span class="style-name">Font</span>
      <select class="field field-sm" data-style="family" aria-label="Subtitle font family">
        ${STYLE_FAMILIES.map((f) => `<option value="${f}"${(st.family || 'Inter') === f ? ' selected' : ''}>${f}</option>`).join('')}
      </select></label>
    <label class="style-row"><span class="style-name">Size</span>
      <input class="range" type="range" min="60" max="200" step="5" value="${Number(st.size) || 100}" data-style="size" aria-label="Subtitle size">
      <output>${Number(st.size) || 100}%</output></label>
    <label class="style-row"><span class="style-name">Colour</span>
      <input class="swatch" type="color" value="${esc(st.color || '#FFFFFF')}" data-style="color" aria-label="Subtitle colour">
      <span class="style-spacer"></span></label>
    <label class="style-row"><span class="style-name">Outline</span>
      <input class="range" type="range" min="0" max="3" step="0.25" value="${Number(st.outline ?? 1)}" data-style="outline" aria-label="Subtitle outline strength">
      <output>${Number(st.outline ?? 1).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}</output></label>
    <label class="style-row"><span class="style-name">Backdrop</span>
      <input class="range" type="range" min="0" max="100" step="1" value="${Math.round((st.bgOpacity ?? 0.55) * 100)}" data-style="bgOpacity" aria-label="Subtitle background opacity">
      <output>${Math.round((st.bgOpacity ?? 0.55) * 100)}%</output></label>
    <label class="style-row"><span class="style-name">Bottom inset</span>
      <input class="range" type="range" min="0" max="40" step="1" value="${Number(st.position ?? 12)}" data-style="position" aria-label="Subtitle bottom inset">
      <output>${Number(st.position ?? 12)}</output></label>
  </div>`;
}

function styleOut(key, val) {
  if (key === 'size') return `${Math.round(val)}%`;
  if (key === 'bgOpacity') return `${Math.round(val * 100)}%`;
  if (key === 'outline') return Number(val).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return String(val);
}

function bindStyleControls(root, app) {
  root.querySelectorAll('[data-style]').forEach((el) => {
    const key = el.dataset.style;
    const handler = () => {
      let val = el.type === 'range' ? Number(el.value) : el.value;
      if (key === 'bgOpacity') val = Number(val) / 100;
      app.setSubStyle({ [key]: val });
      const out = el.closest('.style-row')?.querySelector('output');
      if (out) out.textContent = styleOut(key, val);
      document.querySelectorAll(`[data-style="${key}"]`).forEach((other) => {
        if (other !== el) other.value = String(el.value);
      });
    };
    el.addEventListener('input', handler);
    el.addEventListener('change', handler);
  });
}

// ---------- ASR block (sheet + settings) ----------
function asrBlockHtml(app) {
  const a = app.S.asr || {};
  const p = a.progress || {};
  let status;
  if (a.busy) {
    const pct = Math.max(0, Math.min(100, Number(p.percent) || 0));
    let label = 'Working…';
    let indeterminate = false;
    if (a.mode === 'download') {
      if (p.total > 0) label = `Downloading ${p.stage === 'model' ? 'speech model' : 'speech tool'} · ${Math.round((p.received / p.total) * 100)}%`;
      else { label = `Downloading ${p.stage === 'model' ? 'speech model' : 'speech tool'}…`; indeterminate = true; }
    } else if (p.stage === 'extract') label = 'Extracting audio…';
    else if (p.stage === 'transcribe') label = `Transcribing… ${pct}%`;
    else label = 'Finishing transcript…';
    status = `<div class="panel-progress" role="progressbar" aria-label="Speech to subtitles progress" aria-valuemin="0" aria-valuemax="100" ${indeterminate ? '' : `aria-valuenow="${pct}"`}>
        <div class="bar${indeterminate ? ' indeterminate' : ''}"><i style="width:${indeterminate ? 35 : pct}%"></i></div>
        <span>${esc(label)}</span>
      </div>
      ${a.mode === 'transcribe' ? `<button class="btn sm" type="button" data-asr="cancel">Cancel transcription</button>` : `<p class="panel-note">The download runs once and cannot be paused.</p>`}`;
  } else {
    const ready = !!(a.status && a.status.ready);
    status = ready
      ? `<button class="btn sm" type="button" data-asr="transcribe">${icon('microphone')}Transcribe audio to subtitles</button>
         <p class="panel-note">Whisper runs on this PC (CPU). The transcript appears as a subtitle track and is saved beside the video as <code>&lt;name&gt;.saral.srt</code>.</p>`
      : `<button class="btn sm" type="button" data-asr="download">${icon('download-simple')}Download speech tool (~70 MB)</button>
         <p class="panel-note">Optional and on demand: downloads whisper.cpp (release b5907) and the <code>ggml-base-q5_1</code> model once, then works offline. No audio leaves this PC.</p>`;
  }
  return `${status}${a.error ? `<p class="panel-note error" role="alert">${esc(a.error)}</p>` : ''}`;
}

// =====================================================================
// Sheet panels
// =====================================================================
export function renderSheet(app, kind) {
  const title = $('#sheet-title');
  const body = $('#sheet-body');
  const foot = $('#sheet-foot');
  foot.hidden = true;
  foot.innerHTML = '';
  body.scrollTop = 0;
  const fn = kind === 'tracks' ? renderTracks : kind === 'queue' ? renderQueue : kind === 'bookmarks' ? renderBookmarks : kind === 'channels' ? renderChannelsSheet : renderInfo;
  fn(app, title, body, foot);
}

// ---------- Tracks & Subtitles ----------
function subSelectHtml(app, slot) {
  const selected = (app.S.subSlots && app.S.subSlots[slot]) || '';
  const S = app.S;
  const opts = [`<option value=""${!selected ? ' selected' : ''}>Off</option>`];
  (S.sidecars || []).forEach((sc, i) => {
    const key = 'sc:' + i;
    const label = `Sidecar · ${sc.file}${sc.lang ? ` (${sc.lang})` : ''}`;
    opts.push(`<option value="${key}"${key === selected ? ' selected' : ''}>${esc(label)}</option>`);
  });
  ((S.info && S.info.subtitle) || []).forEach((st) => {
    const key = 'em:' + st.rel;
    const nm = `${st.lang || 'Embedded'}${st.title ? ' · ' + st.title : ''} · ${st.codec}`;
    if (st.bitmap) opts.push(`<option value="${key}" disabled>Bitmap (burn-in only) · ${esc(nm)}</option>`);
    else opts.push(`<option value="${key}"${key === selected ? ' selected' : ''}>Embedded · ${esc(nm)}</option>`);
  });
  Object.entries(S.subExtra || {}).forEach(([key, t]) => {
    opts.push(`<option value="${key}"${key === selected ? ' selected' : ''}>${t.kind === 'asr' ? 'Transcript' : 'File'} · ${esc(t.name)}</option>`);
  });
  return opts.join('');
}

function offsetHtml(app, slot, label) {
  const v = Number(app.S.subOffsets?.[slot]) || 0;
  return `<div class="offset-row">
    <span class="offset-label">Offset</span>
    <div class="stepper">
      <button type="button" data-offset-step="${slot}" data-delta="-0.5" aria-label="Shift ${label.toLowerCase()} subtitles 0.5 seconds earlier" title="−0.5 s">${icon('minus', 'icon-sm')}</button>
      <input class="offset-input" type="number" step="0.05" inputmode="decimal" value="${v.toFixed(2)}" data-offset-input="${slot}" aria-label="${label} subtitle offset in seconds" title="Positive values delay subtitles">
      <button type="button" data-offset-step="${slot}" data-delta="0.5" aria-label="Shift ${label.toLowerCase()} subtitles 0.5 seconds later" title="+0.5 s">${icon('plus', 'icon-sm')}</button>
    </div>
    <span class="offset-unit">s</span>
    <span class="offset-hint">${round2(v) > 0 ? 'delayed' : round2(v) < 0 ? 'earlier' : 'in sync'}</span>
  </div>`;
}

function cueCount(app, slot) {
  const t = app.S.subTracks && app.S.subTracks[slot];
  const key = app.S.subSlots && app.S.subSlots[slot];
  if (!key) return 'Off';
  if (!t) return 'Loading…';
  return `${t.cues ? t.cues.length : 0} cues`;
}

function renderTracks(app, title, body) {
  const S = app.S;
  const info = S.info;
  title.textContent = 'Tracks & subtitles';
  const audios = (info && info.audio) || [];
  const audioHtml = audios.length
    ? `<div class="option-list" role="radiogroup" aria-label="Audio tracks">${audios.map((a, i) => {
      const on = i === (S.audioIndex || 0);
      const nm = a.title || (a.lang ? `Audio ${a.lang.toUpperCase()}` : `Audio ${i + 1}`);
      const sub = [a.lang, a.codec, a.channels ? `${a.channels} ch` : '', a.sampleRate ? `${Math.round(a.sampleRate / 1000)} kHz` : ''].filter(Boolean).join(' · ');
      return `<button class="option" type="button" role="radio" aria-checked="${on}" data-audio="${i}">
        ${icon('speaker-high')}
        <span class="opt-main"><span class="opt-title">${esc(nm)}</span><span class="opt-sub">${esc(sub)}</span></span>
        ${on ? `<span class="chip accent">Playing</span>` : ''}
      </button>`;
    }).join('')}</div>`
    : `<p class="panel-empty">This file has no audio tracks.</p>`;

  const hasTextSubs = (S.sidecars || []).length > 0 || ((info && info.subtitle) || []).length > 0 || Object.keys(S.subExtra || {}).length > 0;
  body.innerHTML = `
    <section class="panel-group" aria-labelledby="h-audio">
      <h3 class="panel-label" id="h-audio">Audio</h3>
      ${audioHtml}
    </section>
    <section class="panel-group" aria-labelledby="h-subs">
      <h3 class="panel-label" id="h-subs">Subtitles</h3>
      <div class="sub-slot">
        <div class="panel-row between"><label class="slot-label" for="sub-primary-select">Primary</label><span class="chip" id="sub-primary-state">${esc(cueCount(app, 'primary'))}</span></div>
        <select class="field field-sm" id="sub-primary-select" data-sub-select="primary">${subSelectHtml(app, 'primary')}</select>
        ${offsetHtml(app, 'primary', 'Primary')}
      </div>
      <div class="sub-slot">
        <div class="panel-row between"><label class="slot-label" for="sub-secondary-select">Secondary</label><span class="chip" id="sub-secondary-state">${esc(cueCount(app, 'secondary'))}</span></div>
        <select class="field field-sm" id="sub-secondary-select" data-sub-select="secondary">${subSelectHtml(app, 'secondary')}</select>
        ${offsetHtml(app, 'secondary', 'Secondary')}
      </div>
      <div class="panel-row">
        <button class="btn sm" type="button" data-subs-load>${icon('folder-open')}Load subtitle…</button>
        <span class="panel-note">.srt · .vtt · .ass</span>
      </div>
      ${!hasTextSubs ? `<p class="panel-note">No subtitle files found beside this video. Load one, or transcribe the audio below.</p>` : ''}
      <details class="style-details">
        <summary>Subtitle style</summary>
        ${styleControlsHtml(app)}
      </details>
    </section>
    <section class="panel-group" aria-labelledby="h-asr">
      <h3 class="panel-label" id="h-asr">Speech to subtitles</h3>
      <div id="sheet-asr">${asrBlockHtml(app)}</div>
    </section>`;

  // bindings
  body.querySelectorAll('[data-audio]').forEach((btn) => btn.addEventListener('click', () => {
    body.querySelectorAll('[data-audio]').forEach((b) => b.setAttribute('aria-checked', String(b === btn)));
    app.setAudio(Number(btn.dataset.audio));
  }));
  body.querySelectorAll('[data-sub-select]').forEach((sel) => sel.addEventListener('change', () => app.setSubtitle(sel.dataset.subSelect, sel.value)));
  body.querySelectorAll('[data-offset-step]').forEach((btn) => btn.addEventListener('click', () => {
    const slot = btn.dataset.offsetStep;
    adjustOffset(app, body, slot, (Number(app.S.subOffsets[slot]) || 0) + Number(btn.dataset.delta));
  }));
  body.querySelectorAll('[data-offset-input]').forEach((inp) => {
    const commit = () => adjustOffset(app, body, inp.dataset.offsetInput, Number(inp.value) || 0);
    inp.addEventListener('change', commit);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
  });
  body.querySelector('[data-subs-load]')?.addEventListener('click', () => app.loadSubtitleFile('primary'));
  bindStyleControls(body, app);
  const refresh = () => { const el = $('#sheet-asr'); if (el) { el.innerHTML = asrBlockHtml(app); bindAsr(el, app, refresh); } };
  app.setAsrUi(refresh);
  bindAsr($('#sheet-asr'), app, refresh);
}

function adjustOffset(app, root, slot, value) {
  const v = Math.max(-3600, Math.min(3600, round2(Number.isFinite(value) ? value : 0)));
  app.setSubOffset(slot, v);
  const inp = root.querySelector(`[data-offset-input="${slot}"]`);
  if (inp) inp.value = v.toFixed(2);
  const hint = inp?.closest('.offset-row')?.querySelector('.offset-hint');
  if (hint) hint.textContent = v > 0 ? 'delayed' : v < 0 ? 'earlier' : 'in sync';
}

function bindAsr(root, app, refreshLocal) {
  if (!root) return;
  root.querySelectorAll('[data-asr]').forEach((btn) => {
    btn.onclick = () => {
      const act = btn.dataset.asr;
      if (act === 'download') app.downloadAsr(refreshLocal);
      else if (act === 'transcribe') app.transcribe(refreshLocal, btn.closest('#settings-asr') ? 'settings' : 'player');
      else if (act === 'cancel') app.cancelAsr(refreshLocal);
    };
  });
}

// ---------- Queue ----------
function renderQueue(app, title, body, foot) {
  const S = app.S;
  title.textContent = 'Queue';
  const items = S.queue || [];
  const rows = items.length ? items.map((p, i) => {
    const current = S.route === 'player' && i === S.index && S.target === p;
    const hist = S.history.find((h) => h.path === p);
    const nm = (current && S.info && S.info.title) || (hist && hist.title) || app.liveName(p) || titleFromPath(p);
    const sub = current ? 'Now playing' : (hist && hist.duration ? formatTime(hist.duration) : (i + 1) + ' in queue');
    return `<li class="queue-item${current ? ' current' : ''}" draggable="true" data-qindex="${i}">
      <span class="drag-handle" aria-hidden="true">${icon('dots-three-vertical', 'icon-sm')}</span>
      <button class="option queue-main" type="button" data-qplay="${i}" ${current ? 'data-current="true"' : ''} aria-label="Play ${esc(nm)}${current ? ' (now playing)' : ''}">
        ${icon(current ? 'waveform' : (items.length && /\.(mp3|m4a|aac|flac|wav|ogg|oga|opus|wma)$/i.test(p) ? 'music-notes' : 'play'))}
        <span class="opt-main"><span class="opt-title">${esc(nm)}</span><span class="opt-sub">${esc(sub)}</span></span>
      </button>
      <span class="opt-actions">
        <button class="icon-btn sm" type="button" data-qmove="${i}" data-dir="-1" aria-label="Move ${esc(nm)} up" title="Move up" ${i === 0 ? 'disabled' : ''}>${icon('arrow-up', 'icon-sm')}</button>
        <button class="icon-btn sm" type="button" data-qmove="${i}" data-dir="1" aria-label="Move ${esc(nm)} down" title="Move down" ${i === items.length - 1 ? 'disabled' : ''}>${icon('arrow-down', 'icon-sm')}</button>
        <button class="icon-btn sm" type="button" data-qremove="${i}" aria-label="Remove ${esc(nm)} from queue" title="Remove">${icon('x', 'icon-sm')}</button>
      </span>
    </li>`;
  }).join('') : `<li class="panel-empty">The queue is empty. Add files, a folder, or a URL below.</li>`;

  body.innerHTML = `
    <div class="panel-row between">
      <span class="panel-note" id="queue-summary">${items.length} item${items.length === 1 ? '' : 's'}${S.index >= 0 && items.length ? ` · playing ${S.index + 1} of ${items.length}` : ''}</span>
      <div class="panel-row">
        <button class="btn sm${S.shuffle ? ' is-on' : ''}" type="button" data-qact="shuffle" aria-pressed="${!!S.shuffle}" title="Shuffle play order">${icon('shuffle')}Shuffle${S.shuffle ? ' on' : ''}</button>
        <button class="btn sm" type="button" data-qact="loop" title="Cycle repeat mode">${icon(S.loopMode === 'one' ? 'repeat-once' : 'repeat')}${S.loopMode === 'off' ? 'Repeat off' : S.loopMode === 'all' ? 'Repeat all' : 'Repeat one'}</button>
      </div>
    </div>
    <ol class="queue-list" id="queue-list" aria-label="Play queue">${rows}</ol>
    <div class="panel-group">
      <h3 class="panel-label">Add to queue</h3>
      <div class="panel-row wrap">
        <button class="btn sm" type="button" data-qadd="files">${icon('plus')}Files</button>
        <button class="btn sm" type="button" data-qadd="folder">${icon('folder-open')}Folder</button>
        <button class="btn sm" type="button" data-qadd="url">${icon('globe')}URL</button>
        <button class="btn sm" type="button" data-qadd="m3u">${icon('list-bullets')}Open M3U</button>
      </div>
    </div>
    <div class="panel-group">
      <h3 class="panel-label">Save the queue</h3>
      <div class="panel-row">
        <input class="field field-sm grow" id="queue-playlist-name" type="text" maxlength="120" placeholder="Playlist name" aria-label="Playlist name" autocomplete="off">
        <button class="btn sm primary" type="button" data-qact="save-playlist">Save</button>
      </div>
      <div class="panel-row wrap">
        <button class="btn sm" type="button" data-qact="export-m3u">${icon('download-simple')}Export M3U</button>
      </div>
    </div>`;

  // bindings
  const list = body.querySelector('#queue-list');
  body.querySelectorAll('[data-qplay]').forEach((btn) => btn.addEventListener('click', () => app.queuePlay(Number(btn.dataset.qplay))));
  body.querySelectorAll('[data-qremove]').forEach((btn) => btn.addEventListener('click', () => app.queueRemove(Number(btn.dataset.qremove))));
  body.querySelectorAll('[data-qmove]').forEach((btn) => btn.addEventListener('click', () => {
    const i = Number(btn.dataset.qmove); const j = i + Number(btn.dataset.dir);
    app.queueReorder(i, j, `[data-qmove="${j}"][data-dir="${btn.dataset.dir}"]`);
  }));
  body.querySelectorAll('[data-qadd]').forEach((btn) => btn.addEventListener('click', () => app.queueAdd(btn.dataset.qadd)));
  body.querySelectorAll('[data-qact]').forEach((btn) => btn.addEventListener('click', () => {
    const act = btn.dataset.qact;
    if (act === 'shuffle') app.toggleShuffle();
    else if (act === 'loop') app.cycleLoop();
    else if (act === 'save-playlist') {
      const inp = $('#queue-playlist-name');
      app.savePlaylistFromQueue(inp ? inp.value : '');
    } else if (act === 'export-m3u') app.exportM3uFromQueue();
  }));
  const nameInput = body.querySelector('#queue-playlist-name');
  nameInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); app.savePlaylistFromQueue(nameInput.value); } });

  // drag reorder
  if (list) {
    let dragFrom = -1;
    list.addEventListener('dragstart', (e) => { const li = e.target.closest('.queue-item'); if (!li) return; dragFrom = Number(li.dataset.qindex); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(dragFrom)); } catch {} li.classList.add('dragging'); });
    list.addEventListener('dragend', (e) => { e.target.closest?.('.queue-item')?.classList.remove('dragging'); list.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target')); });
    list.addEventListener('dragover', (e) => {
      if (dragFrom < 0) return;
      const li = e.target.closest('.queue-item'); if (!li) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      list.querySelectorAll('.drop-target').forEach((el) => { if (el !== li) el.classList.remove('drop-target'); });
      li.classList.add('drop-target');
    });
    list.addEventListener('drop', (e) => {
      if (dragFrom < 0) return;
      const li = e.target.closest('.queue-item'); if (!li) return;
      e.preventDefault();
      const to = Number(li.dataset.qindex); const from = dragFrom; dragFrom = -1;
      if (to !== from) app.queueReorder(from, to, `[data-qplay="${to}"]`);
    });
  }
}

// ---------- Bookmarks ----------
function renderBookmarks(app, title, body) {
  const S = app.S;
  title.textContent = 'Bookmarks';
  const list = S.bookmarks || [];
  const t = app.currentTime();
  const rows = list.length ? list.map((b) => {
    const editing = S.editingBookmark === b.id;
    const at = Math.max(0, Math.min(Number(b.thumb) || 0, Math.max(0, (S.duration || b.at + 1) - 0.5)));
    const thumb = app.thumbUrl(b.path, Number(b.thumb) >= 0 && b.thumb !== null ? at : b.at, 200);
    const nm = b.label || formatTime(b.at);
    return `<li class="bm-item" data-bm="${b.id}">
      <button class="bm-jump" type="button" data-bmjump="${b.id}" aria-label="Jump to bookmark ${esc(nm)} at ${formatTime(b.at)}">
        <span class="bm-thumb">${icon('bookmark-simple')}<img src="${thumb}" alt="" loading="lazy" draggable="false"></span>
        <span class="opt-main">
          ${editing
    ? `<input class="field field-sm" type="text" maxlength="80" value="${esc(b.label || '')}" data-bmedit="${b.id}" aria-label="Bookmark label" placeholder="Label">`
    : `<span class="opt-title">${esc(nm)}</span>`}
          <span class="opt-sub">${formatTime(b.at)}${b.note ? ' · ' + esc(b.note) : ''}</span>
        </span>
      </button>
      <span class="opt-actions">
        ${editing
    ? `<button class="btn sm primary" type="button" data-bmsave="${b.id}">Save</button>`
    : `<button class="icon-btn sm" type="button" data-bmeditbtn="${b.id}" aria-label="Rename bookmark ${esc(nm)}" title="Rename">${icon('pencil-simple', 'icon-sm')}</button>`}
        <button class="icon-btn sm" type="button" data-bmdel="${b.id}" aria-label="Delete bookmark ${esc(nm)}" title="Delete">${icon('trash', 'icon-sm')}</button>
      </span>
    </li>`;
  }).join('') : `<li class="panel-empty">No bookmarks for this file yet. Add one above, or press Shift+B while watching.</li>`;

  body.innerHTML = `
    <section class="panel-group" aria-labelledby="h-bm-add">
      <h3 class="panel-label" id="h-bm-add">Add bookmark at ${formatTime(t)}</h3>
      <div class="panel-row">
        <input class="field field-sm grow" id="bm-label" type="text" maxlength="80" placeholder="Label (optional)" aria-label="New bookmark label" autocomplete="off">
        <button class="btn sm primary" type="button" id="bm-add">${icon('bookmark-simple')}Add</button>
      </div>
    </section>
    <section class="panel-group" aria-labelledby="h-bm-list">
      <h3 class="panel-label" id="h-bm-list">${list.length} bookmark${list.length === 1 ? '' : 's'} in this file</h3>
      <ul class="bm-list">${rows}</ul>
      ${list.length > 1 ? `<button class="btn sm ghost" type="button" data-bmstartover">${icon('clock')}Start over from the beginning</button>` : ''}
    </section>`;

  const add = () => {
    const inp = $('#bm-label');
    const label = inp ? inp.value.trim() : '';
    app.bookmarkAdd(label).then((ok) => { if (ok) { const next = $('#bm-label'); if (next) next.value = ''; } });
  };
  $('#bm-add')?.addEventListener('click', add);
  $('#bm-label')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  body.querySelectorAll('[data-bmjump]').forEach((btn) => btn.addEventListener('click', () => { const b = S.bookmarks.find((x) => x.id === Number(btn.dataset.bmjump)); if (b) app.bookmarkJump(b); }));
  body.querySelectorAll('[data-bmdel]').forEach((btn) => btn.addEventListener('click', () => app.bookmarkRemove(Number(btn.dataset.bmdel))));
  body.querySelectorAll('[data-bmeditbtn]').forEach((btn) => btn.addEventListener('click', () => app.setEditingBookmark(Number(btn.dataset.bmeditbtn))));
  body.querySelectorAll('[data-bmsave]').forEach((btn) => btn.addEventListener('click', () => {
    const id = Number(btn.dataset.bmsave); const inp = body.querySelector(`[data-bmedit="${id}"]`);
    app.bookmarkRename(id, inp ? inp.value.trim() : '');
  }));
  const editInput = body.querySelector('[data-bmedit]');
  if (editInput) {
    editInput.focus(); editInput.select();
    editInput.addEventListener('keydown', (e) => {
      const id = Number(editInput.dataset.bmedit);
      if (e.key === 'Enter') { e.preventDefault(); app.bookmarkRename(id, editInput.value.trim()); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); app.setEditingBookmark(null); }
    });
  }
  body.querySelector('[data-bmstartover]')?.addEventListener('click', () => app.bookmarkJump({ at: 0 }));
  app.setSheetEscapeOverride(editInput ? () => { app.setEditingBookmark(null); return true; } : null);
}

// ---------- Info ----------
function renderInfo(app, title, body) {
  const S = app.S;
  const info = S.info;
  title.textContent = 'Media info';
  if (!info) { body.innerHTML = '<p class="panel-empty">Nothing is playing.</p>'; return; }
  const v = info.video || []; const a = info.audio || []; const s = info.subtitle || [];
  const dec = S.decision || {};
  const modeLabel = dec.mode === 'direct' ? 'Direct play' : dec.mode === 'remux' ? 'Remux (video copied, audio AAC)' : 'Transcode (H.264 + AAC)';
  const loud = S.loudness || {};
  const lufsText = loud.state === 'loading' ? 'Measuring…' : loud.error ? `Not available (${loud.error})` : fmtLufs(loud.lufs);
  const st = S.tools || {};
  const rows = [
    ['Title', info.title || titleFromPath(info.displayTarget || S.target || '')],
    ['File', info.displayTarget || S.target || ''],
    ['Container', [info.formatLong || info.formatName, info.ext ? info.ext.toUpperCase() : ''].filter(Boolean).join(' · ')],
    ['Duration', info.isLive ? 'Live / unknown' : formatTime(info.duration)],
    ['Bitrate', formatRate(info.bitrate) || '—'],
    ['Size', info.size ? formatBytes(info.size) : (info.isUrl ? 'Network stream' : '—')],
    ['Playback', modeLabel + (dec.reason ? ` · ${dec.reason}` : '')],
    ['Loudness', lufsText],
  ];
  const vHtml = v.length ? v.map((x, i) => `<li><strong>Video ${i + 1}</strong> · ${esc([x.codec, x.width && x.height ? `${x.width}×${x.height}` : '', x.fps ? `${x.fps} fps` : '', x.pixFmt, x.bitrate ? formatRate(x.bitrate) : '', x.lang].filter(Boolean).join(' · '))}</li>`).join('') : '<li class="panel-note">No video stream (audio only).</li>';
  const aHtml = a.length ? a.map((x, i) => `<li><strong>Audio ${i + 1}${i === (S.audioIndex || 0) ? ' (playing)' : ''}</strong> · ${esc([x.title, x.lang, x.codec, x.channels ? `${x.channels} ch` : '', x.sampleRate ? `${x.sampleRate} Hz` : '', x.bitrate ? formatRate(x.bitrate) : ''].filter(Boolean).join(' · '))}</li>`).join('') : '<li class="panel-note">No audio stream.</li>';
  const sHtml = s.length ? s.map((x, i) => `<li><strong>Subtitle ${i + 1}</strong> · ${esc([x.lang, x.title, x.codec, x.bitmap ? 'bitmap (not text-renderable)' : 'text', x.forced ? 'forced' : '', x.default ? 'default' : ''].filter(Boolean).join(' · '))}</li>`).join('') : '<li class="panel-note">No embedded subtitle streams.</li>';
  const chapters = info.chapters || [];
  const chHtml = chapters.length
    ? `<ol class="chapter-list">${chapters.map((c, i) => `<li><button class="option" type="button" data-chapter="${i}">${icon('clock')}<span class="opt-main"><span class="opt-title">${esc(c.title || `Chapter ${i + 1}`)}</span><span class="opt-sub">${formatTime(c.start)} – ${formatTime(c.end)}</span></span></button></li>`).join('')}</ol>`
    : '<p class="panel-note">No chapters in this file.</p>';
  body.innerHTML = `
    <dl class="info-list">${rows.map(([k, val]) => `<dt>${esc(k)}</dt><dd>${esc(val)}</dd>`).join('')}</dl>
    <section class="panel-group" aria-labelledby="h-info-video"><h3 class="panel-label" id="h-info-video">Video</h3><ul class="info-streams">${vHtml}</ul></section>
    <section class="panel-group" aria-labelledby="h-info-audio"><h3 class="panel-label" id="h-info-audio">Audio</h3><ul class="info-streams">${aHtml}</ul></section>
    <section class="panel-group" aria-labelledby="h-info-subs"><h3 class="panel-label" id="h-info-subs">Subtitles</h3><ul class="info-streams">${sHtml}</ul></section>
    <section class="panel-group" aria-labelledby="h-info-chapters"><h3 class="panel-label" id="h-info-chapters">Chapters</h3>${chHtml}</section>
    <div class="panel-row wrap">
      <button class="btn sm" type="button" data-info="copy-path">${icon('copy')}Copy path</button>
      ${info.isUrl ? '' : `<button class="btn sm" type="button" data-info="reveal">${icon('folder-open')}Show in folder</button>`}
      <button class="btn sm" type="button" data-info="measure" ${!a.length ? 'disabled' : ''}>${icon('waveform')}${loud.lufs != null ? 'Measure again' : 'Measure loudness'}</button>
    </div>
    ${st.ffmpeg ? `<p class="panel-note">Engine: ${esc(String(st.ffmpeg).split(/[\\/]/).pop() || 'ffmpeg')} · ${esc(modeLabel)}</p>` : ''}`;

  body.querySelectorAll('[data-chapter]').forEach((btn) => btn.addEventListener('click', () => {
    const ch = chapters[Number(btn.dataset.chapter)]; if (ch) app.jumpTo(ch.start);
  }));
  body.querySelector('[data-info="copy-path"]')?.addEventListener('click', () => app.copyText(info.displayTarget || S.target || '', 'Path copied'));
  body.querySelector('[data-info="reveal"]')?.addEventListener('click', () => app.revealTarget(S.target));
  body.querySelector('[data-info="measure"]')?.addEventListener('click', () => app.measureLoudness(true));
}

// =====================================================================
// Settings modal
// =====================================================================
const SETTINGS_TABS = [
  ['appearance', 'Appearance', 'sun'],
  ['playback', 'Playback', 'play-circle'],
  ['subtitles', 'Subtitles', 'closed-captioning'],
  ['audio', 'Audio', 'sliders-horizontal'],
  ['snapshots', 'Snapshots', 'camera'],
  ['tools', 'Speech & tools', 'waveform'],
  ['history', 'History', 'clock'],
];

const sw = (name, label, desc, checked, extra = '') => `<div class="setting-row"><span class="setting-text"><span class="setting-name" id="lbl-${name}">${label}</span>${desc ? `<span class="setting-desc">${desc}</span>` : ''}</span><input class="switch" type="checkbox" role="switch" data-setting="${name}" aria-labelledby="lbl-${name}" ${checked ? 'checked' : ''} ${extra}></div>`;
const sel = (name, label, desc, value, options) => `<div class="form-row"><span class="form-text"><label class="form-name" for="set-${name}">${label}</label>${desc ? `<span class="form-desc">${desc}</span>` : ''}</span><span class="form-control"><select class="field field-sm" id="set-${name}" data-setting="${name}">${options.map(([v, t]) => `<option value="${v}"${String(v) === String(value) ? ' selected' : ''}>${t}</option>`).join('')}</select></span></div>`;

function settingsTabHtml(app, tab) {
  const S = app.S; const s = S.settings;
  if (tab === 'appearance') {
    const theme = s.theme || 'dark';
    return `<div class="form-grid">
      <div class="form-row"><span class="form-text"><span class="form-name" id="lbl-theme">Theme</span><span class="form-desc">Dark is tuned for cinema; Light for daylight. System follows Windows.</span></span>
        <span class="form-control"><span class="seg" role="group" aria-labelledby="lbl-theme">
          ${[['dark', 'Dark', 'moon'], ['light', 'Light', 'sun'], ['system', 'System', 'monitor']].map(([v, t, ic]) => `<button type="button" data-theme-choice="${v}" aria-pressed="${theme === v}">${icon(ic, 'icon-sm')}${t}</button>`).join('')}
        </span></span></div>
      ${sw('reduceMotion', 'Reduce motion', 'Turn off slide, lift and spring animations.', !!s.reduceMotion)}
      <div class="form-divider"></div>
      <div class="form-section-title">Preview</div>
      <div class="theme-preview" aria-hidden="true">
        <div class="tp-bar"><span></span><span></span><span></span></div>
        <div class="tp-card"><div class="tp-thumb"></div><div class="tp-lines"><i></i><i></i></div></div>
        <div class="tp-card"><div class="tp-thumb"></div><div class="tp-lines"><i></i><i></i></div></div>
      </div>
    </div>`;
  }
  if (tab === 'playback') {
    return `<div class="form-grid">
      ${sw('resume', 'Resume where you left off', 'Files with a saved position open at that point.', !!s.resume)}
      ${sw('autoplayNext', 'Autoplay next in queue', 'Continue to the next item when a file ends.', !!s.autoplayNext)}
      ${sw('sidecarSubs', 'Load matching subtitle files', 'Pick up .srt / .vtt / .ass files stored beside the video.', !!s.sidecarSubs)}
      ${sel('skipStep', 'Skip step', 'Used by the transport skip buttons and Left / Right arrows.', s.skipStep, [[5, '5 seconds'], [10, '10 seconds'], [15, '15 seconds'], [30, '30 seconds'], [60, '60 seconds']])}
      ${sel('defaultSpeed', 'Default speed', 'Pitch stays locked between 0.25× and 4×.', s.defaultSpeed, [[0.5, '0.5×'], [0.75, '0.75×'], [1, '1× (normal)'], [1.25, '1.25×'], [1.5, '1.5×'], [2, '2×']])}
      <div class="form-row"><span class="form-text"><label class="form-name" for="set-subtitleLang">Preferred subtitle language</label><span class="form-desc">Language tag such as en, hi or spa. Blank picks the first sidecar.</span></span>
        <span class="form-control"><input class="field field-sm" id="set-subtitleLang" type="text" maxlength="12" placeholder="Any" value="${esc(s.subtitleLang || '')}" data-setting="subtitleLang" autocomplete="off" spellcheck="false"></span></div>
    </div>`;
  }
  if (tab === 'subtitles') {
    return `<div class="form-grid">
      <p class="form-desc">Style applies to both subtitle slots on every file. Positive offsets delay subtitles.</p>
      ${styleControlsHtml(app)}
    </div>`;
  }
  if (tab === 'audio') {
    const enabled = !!s.eqEnabled;
    const presetKey = String(s.eqPreset || 'flat').toLowerCase();
    const presetOpts = Object.entries(EQ_KEY_BY_NAME).map(([name, key]) => [key, name]);
    if (presetKey === 'custom') presetOpts.push(['custom', 'Custom']);
    return `<div class="form-grid">
      ${sw('eqEnabled', 'Equalizer', '10-band graphic EQ in front of loudness and dynamics.', enabled)}
      <div class="form-row"><span class="form-text"><label class="form-name" for="set-eqPreset">Preset</label><span class="form-desc">Choosing a preset replaces the band values.</span></span>
        <span class="form-control"><select class="field field-sm" id="set-eqPreset" data-eq-preset ${enabled ? '' : 'disabled'}>${presetOpts.map(([k, n]) => `<option value="${k}"${k === presetKey ? ' selected' : ''}>${n}</option>`).join('')}</select></span></div>
      <div class="eq-bands" role="group" aria-label="Equalizer bands" aria-disabled="${!enabled}">
        ${EQ_FREQS.map((f, i) => {
    const raw = Array.isArray(s.eqBands) ? Number(s.eqBands[i]) || 0 : 0;
    const val = enabled ? raw : 0;
    const lbl = f >= 1000 ? `${f / 1000}k` : String(f);
    return `<label class="eq-band"><output>${val > 0 ? '+' : ''}${Number(val).toFixed(1)}</output><input class="eq-range" type="range" min="-12" max="12" step="0.5" value="${val}" data-eq-band="${i}" aria-label="${lbl} hertz gain in decibels" ${enabled ? '' : 'disabled'}><span class="eq-freq">${lbl}</span></label>`;
  }).join('')}
      </div>
      <div class="form-row"><span class="form-text"><span class="form-desc">Bands: ±12 dB around 31 Hz – 16 kHz. Flat is 0 dB on every band.</span></span>
        <span class="form-control"><button class="btn sm" type="button" data-eq-reset ${enabled ? '' : 'disabled'}>Reset to flat</button></span></div>
      <div class="form-divider"></div>
      ${sw('normalize', 'Normalize loudness', 'Measure EBU R128 loudness once per file and trim toward −16 LUFS (max ±12 dB).', !!s.normalize)}
      ${sw('nightMode', 'Night mode', 'Strong compression for quiet listening: raises quiet dialogue, tames peaks.', !!s.nightMode)}
      <div class="form-row"><span class="form-text"><label class="form-name" for="set-boost">Volume boost</label><span class="form-desc">Extra gain above 100% for very quiet files. The limiter protects against clipping.</span></span>
        <span class="form-control"><input class="range" id="set-boost" type="range" min="100" max="200" step="5" value="${Number(s.boost) || 100}" data-setting="boost" aria-describedby="boost-out"><output id="boost-out">${Number(s.boost) || 100}%</output></span></div>
    </div>`;
  }
  if (tab === 'snapshots') {
    const fmt = s.snapshotFormat === 'jpg' ? 'jpg' : 'png';
    return `<div class="form-grid">
      <div class="form-row"><span class="form-text"><label class="form-name" for="set-snapshotDir">Snapshot folder</label><span class="form-desc">Leave blank to save in Pictures\\Saral Player (the app data folder if Pictures is unavailable).</span></span>
        <span class="form-control"><input class="field field-sm" id="set-snapshotDir" type="text" value="${esc(s.snapshotDir || '')}" data-setting-commit="snapshotDir" placeholder="Pictures\\Saral Player" autocomplete="off" spellcheck="false"></span></div>
      <div class="form-row"><span class="form-text"><span class="form-desc">Pick an existing folder.</span></span><span class="form-control"><button class="btn sm" type="button" data-act="choose-snapshot-dir">${icon('folder-open')}Choose folder…</button></span></div>
      <div class="form-row"><span class="form-text"><span class="form-name" id="lbl-snapfmt">Format</span><span class="form-desc">PNG is lossless; JPG is smaller.</span></span>
        <span class="form-control"><span class="seg" role="group" aria-labelledby="lbl-snapfmt">
          ${[['png', 'PNG'], ['jpg', 'JPG']].map(([v, t]) => `<button type="button" data-snapfmt="${v}" aria-pressed="${fmt === v}">${t}</button>`).join('')}
        </span></span></div>
      <div class="form-row"><span class="form-text"><span class="form-desc">Snapshots save the clean video frame — no subtitles, effects or controls are burned in.</span></span><span class="form-control"><button class="btn sm" type="button" data-act="open-snapshot-dir">${icon('arrow-square-out')}Open folder</button></span></div>
    </div>`;
  }
  if (tab === 'tools') {
    const st = S.tools || {};
    const asr = st.asr || {};
    return `<div class="form-grid">
      <div class="form-section-title">Speech to subtitles (optional)</div>
      <div id="settings-asr">${asrBlockHtml(app)}</div>
      <div class="form-divider"></div>
      <div class="form-section-title">Tools</div>
      <dl class="about-list">
        <dt>FFmpeg</dt><dd>${esc(st.ffmpeg || '—')}</dd>
        <dt>FFprobe</dt><dd>${esc(st.ffprobe || '—')}</dd>
        <dt>Speech tool</dt><dd>${asr.ready ? 'Ready' : `Not downloaded${asr.exeOk ? ' (binary present, model missing)' : ''}`} · whisper.cpp ${esc(asr.release || 'b5907')} · ${esc(asr.modelName || 'ggml-base-q5_1.bin')}</dd>
        <dt>Stream protocols</dt><dd>${esc((S.protocols || []).join(', ') || '—')}</dd>
      </dl>
      <div class="form-divider"></div>
      <div class="form-section-title">About</div>
      <dl class="about-list">
        <dt>Version</dt><dd>Saral Player ${esc(S.meta.version || '0.3.0')}</dd>
        <dt>Runtime</dt><dd>Electron ${esc(S.meta.electron || '')} · Chromium ${esc(S.meta.chrome || '')}</dd>
        <dt>Window</dt><dd>${esc(window.saral.platform || '')} · ${esc(S.meta.userData || '')}</dd>
      </dl>
      <div class="panel-row"><button class="btn sm" type="button" data-act="copy-diagnostics">${icon('copy')}Copy diagnostics</button></div>
      <p class="license-note">Saral Player is offline-first: no accounts, no telemetry, no ads. Media decoding uses FFmpeg (GPL build from BtbN/FFmpeg-Builds, see THIRD-PARTY.md); speech recognition uses whisper.cpp (MIT) with the ggml-base-q5_1 model; icons are Phosphor (MIT); the interface typeface is Inter (SIL OFL 1.1). Live TV lineups come from iptv-org/iptv (Unlicense); video-site links use the optional yt-dlp helper (Unlicense). Network access happens only for links you open, Live TV lineups, and the optional helper downloads.</p>
    </div>`;
  }
  // history
  const busy = S.confirmClear && S.confirmClear.kind === 'history' ? ' Confirm' : '';
  return `<div class="form-grid">
    <div class="setting-row"><span class="setting-text"><span class="setting-name">Library history</span><span class="setting-desc">${S.history.length} item${S.history.length === 1 ? '' : 's'} with watch progress, resume positions and thumbnails.</span></span>
      <button class="btn sm${S.confirmClear && S.confirmClear.kind === 'history' ? ' danger' : ''}" type="button" data-clear="history" ${S.history.length ? '' : 'disabled'}>${S.confirmClear && S.confirmClear.kind === 'history' ? 'Confirm clear history' : 'Clear history'}</button></div>
    <div class="setting-row"><span class="setting-text"><span class="setting-name">Saved playlists</span><span class="setting-desc">${S.playlists.length} playlist${S.playlists.length === 1 ? '' : 's'} saved from the queue. Media files themselves are never deleted.</span></span>
      <button class="btn sm${S.confirmClear && S.confirmClear.kind === 'playlists' ? ' danger' : ''}" type="button" data-clear="playlists" ${S.playlists.length ? '' : 'disabled'}>${S.confirmClear && S.confirmClear.kind === 'playlists' ? 'Confirm delete playlists' : 'Delete playlists'}</button></div>
    <div class="setting-row"><span class="setting-text"><span class="setting-name">Bookmarks</span><span class="setting-desc">${S.bookmarkTotal || 0} bookmark${S.bookmarkTotal === 1 ? '' : 's'} saved across all files.</span></span>
      <button class="btn sm${S.confirmClear && S.confirmClear.kind === 'bookmarks' ? ' danger' : ''}" type="button" data-clear="bookmarks" ${S.bookmarkTotal ? '' : 'disabled'}>${S.confirmClear && S.confirmClear.kind === 'bookmarks' ? 'Confirm delete bookmarks' : 'Delete bookmarks'}</button></div>
    <div class="form-divider"></div>
    <p class="form-desc">Clearing history keeps your settings, playlists and the files on disk. Thumbnails cached for history are removed with it.</p>
  </div>`;
}

export function openSettings(app, tab = 'appearance') {
  const startTab = SETTINGS_TABS.some((t) => t[0] === tab) ? tab : 'appearance';
  app.S.settingsTab = startTab;
  app.S.confirmClear = null;
  let currentTab = startTab;
  let dialog = null;
  const navHtml = SETTINGS_TABS.map(([id, label, ic]) => `<button class="tab-btn" type="button" role="tab" id="set-tab-${id}" aria-controls="set-panel" aria-selected="${id === startTab}" tabindex="${id === startTab ? 0 : -1}" data-tab="${id}">${icon(ic)}<span>${label}</span></button>`).join('');
  const html = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="settings-h">
    <div class="modal-nav">
      <h2 id="settings-h">Settings</h2>
      <div role="tablist" aria-label="Settings sections" aria-orientation="vertical">${navHtml}</div>
    </div>
    <div class="modal-main">
      <div class="modal-head"><h3 id="set-title">${SETTINGS_TABS.find((t) => t[0] === startTab)[1]}</h3>
        <button class="icon-btn" type="button" data-close aria-label="Close settings" title="Close (Esc)">${icon('x')}</button></div>
      <div class="modal-body" id="set-panel" role="tabpanel" aria-labelledby="set-tab-${startTab}" tabindex="0"></div>
    </div>
  </div>`;
  dialog = app.showModal({ kind: 'settings', html, initial: '#set-tab-' + startTab });
  if (!dialog) return;
  const panel = dialog.querySelector('#set-panel');

  let asrRefresh = null;
  app.setAsrUi(() => { if (dialog && dialog.isConnected) asrRefresh?.(); });

  function select(id, focusPanel = false) {
    currentTab = id; app.S.settingsTab = id; app.S.confirmClear = null;
    dialog.querySelectorAll('.tab-btn').forEach((b) => {
      const on = b.dataset.tab === id;
      b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
      if (on && focusPanel) b.focus();
    });
    dialog.querySelector('#set-title').textContent = SETTINGS_TABS.find((t) => t[0] === id)[1];
    panel.setAttribute('aria-labelledby', 'set-tab-' + id);
    panel.innerHTML = settingsTabHtml(app, id);
    panel.scrollTop = 0;
    asrRefresh = null;
    bindPanel(id);
  }

  function bindPanel(id) {
    bindStyleControls(panel, app);
    panel.querySelectorAll('[data-setting]').forEach((el) => {
      const key = el.dataset.setting;
      const evt = el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input';
      el.addEventListener(evt, () => {
        let val;
        if (el.type === 'checkbox') val = el.checked;
        else if (el.type === 'range' || el.type === 'number') val = Number(el.value);
        else if (key === 'skipStep' || key === 'defaultSpeed') val = Number(el.value);
        else val = el.value;
        app.setSetting({ [key]: val });
        if (key === 'boost') { const out = panel.querySelector('#boost-out'); if (out) out.textContent = `${val}%`; }
        if (key === 'eqEnabled' || key === 'normalize') select(id);
        if (key === 'eqEnabled') dialog.querySelector(`#set-tab-${id}`)?.focus();
        if (key === 'eqPreset' && val === 'custom') { /* handled below */ }
      });
    });
    panel.querySelectorAll('[data-setting-commit]').forEach((el) => {
      el.addEventListener('change', () => app.setSetting({ [el.dataset.settingCommit]: el.value.trim() }));
    });
    panel.querySelectorAll('[data-theme-choice]').forEach((btn) => btn.addEventListener('click', () => {
      app.setTheme(btn.dataset.themeChoice);
      panel.querySelectorAll('[data-theme-choice]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    }));
    panel.querySelectorAll('[data-snapfmt]').forEach((btn) => btn.addEventListener('click', () => {
      app.setSetting({ snapshotFormat: btn.dataset.snapfmt });
      panel.querySelectorAll('[data-snapfmt]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    }));
    // EQ
    const presetSel = panel.querySelector('[data-eq-preset]');
    presetSel?.addEventListener('change', () => {
      const key = presetSel.value;
      if (key === 'custom') return;
      const name = presetNameFromKey(key);
      app.setEqPreset(name);
      select(id);
      dialog.querySelector('#set-eqPreset')?.focus();
    });
    panel.querySelectorAll('[data-eq-band]').forEach((range) => {
      range.addEventListener('input', () => {
        const i = Number(range.dataset.eqBand); const v = Number(range.value);
        const out = range.closest('.eq-band')?.querySelector('output');
        if (out) out.textContent = `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
        app.setEqBand(i, v);
        if (presetSel && presetSel.value !== 'custom') {
          presetSel.add(new Option('Custom', 'custom'));
          presetSel.value = 'custom';
        }
      });
    });
    panel.querySelector('[data-eq-reset]')?.addEventListener('click', () => { app.setEqPreset('Flat'); select(id); dialog.querySelector('#set-eqPreset')?.focus(); });
    // snapshots actions
    panel.querySelector('[data-act="choose-snapshot-dir"]')?.addEventListener('click', async () => {
      const r = await app.call('dialog.openFolder', {}).catch(() => ({ paths: [] }));
      if (r.paths && r.paths[0]) {
        app.setSetting({ snapshotDir: r.paths[0] });
        const inp = panel.querySelector('#set-snapshotDir'); if (inp) inp.value = r.paths[0];
      }
    });
    panel.querySelector('[data-act="open-snapshot-dir"]')?.addEventListener('click', () => app.openSnapshotFolder());
    panel.querySelector('[data-act="copy-diagnostics"]')?.addEventListener('click', () => app.copyDiagnostics());
    // asr (tools tab)
    if (id === 'tools') {
      asrRefresh = () => {
        const root = panel.querySelector('#settings-asr');
        if (root) { root.innerHTML = asrBlockHtml(app); bindAsr(root, app, asrRefresh); }
      };
      bindAsr(panel.querySelector('#settings-asr'), app, asrRefresh);
    }
    // history clears
    panel.querySelectorAll('[data-clear]').forEach((btn) => btn.addEventListener('click', async () => {
      const kind = btn.dataset.clear;
      if (!app.S.confirmClear || app.S.confirmClear.kind !== kind) { app.S.confirmClear = { kind }; select(id); dialog.querySelector(`#set-tab-${id}`)?.focus(); const b = dialog.querySelector(`[data-clear="${kind}"]`); if (b) b.focus(); return; }
      await app.clearHistoryPart(kind);
      select(id);
      dialog.querySelector(`#set-tab-${id}`)?.focus();
    }));
  }

  dialog.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('.tab-btn');
    if (tabBtn) { select(tabBtn.dataset.tab); return; }
    if (e.target.closest('[data-close]')) app.closeModal();
  });
  dialog.querySelector('.modal-nav').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const ids = SETTINGS_TABS.map((t) => t[0]);
    let i = ids.indexOf(currentTab);
    if (e.key === 'ArrowDown') i = (i + 1) % ids.length;
    else if (e.key === 'ArrowUp') i = (i - 1 + ids.length) % ids.length;
    else if (e.key === 'Home') i = 0; else i = ids.length - 1;
    e.preventDefault();
    select(ids[i], true);
  });
  select(startTab);
}

// =====================================================================
// Shortcuts dialog
// =====================================================================
export function openShortcuts(app) {
  const groups = [
    ['Playback', [
      ['Space or K', 'Play / pause'],
      ['← / →', 'Skip back / forward (setting, default 10 s)'],
      ['Shift + ← / →', 'Previous / next chapter'],
      ['Alt + ← / →', 'Skip 3 seconds'],
      ['Ctrl + ← / →', 'Skip 60 seconds'],
      ['J', 'Skip back 30 seconds'],
      ['E / Shift + E', 'Frame step forward / back'],
      ['. or >', 'Speed up'],
      [', or <', 'Slow down'],
      ['- / + / =', 'Slower / faster / normal 1x'],
      ['L', 'Repeat: off → all → one'],
      ['N / Shift + N', 'Next / previous in queue'],
      ['P', 'Previous in queue'],
      ['S', 'Stop and return to the library'],
    ]],
    ['Audio & subtitles', [
      ['↑ / ↓', 'Volume up / down'],
      ['M', 'Mute / unmute'],
      ['V', 'Cycle subtitle tracks'],
      ['H / G', 'Subtitle delay + / − 50 ms'],
      ['C', 'Subtitles on / off'],
      ['T', 'Tracks & subtitles panel'],
      ['[ / ]', 'Set A–B loop start / end'],
      ['\\', 'Clear A–B loop'],
      ['B / Shift + B', 'Bookmarks panel / add bookmark'],
    ]],
    ['View & library', [
      ['F', 'Fullscreen'],
      ['Shift + P', 'Picture in picture'],
      ['Shift + S', 'Save snapshot of the frame'],
      ['Q / I', 'Queue / media info panel'],
      ['Home / End', 'Start / end of file'],
      ['Esc', 'Leave fullscreen → close panel → back to library'],
      ['? or /', 'This shortcut list'],
      ['Ctrl + O', 'Open media files'],
    ]],
  ];
  const tables = groups.map(([g, rows]) => `<table class="key-table"><tbody>
    <tr><td class="key-group" colspan="2">${esc(g)}</td></tr>
    ${rows.map(([k, d]) => `<tr><td>${esc(d)}</td><td><span class="key-cap">${k.split(' ').map((part) => (/^(\+|\/|or|→)$/.test(part) ? `<span>${esc(part)}</span>` : `<kbd>${esc(part)}</kbd>`)).join('')}</span></td></tr>`).join('')}
  </tbody></table>`).join('');
  const html = `<div class="modal narrow" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
    <div class="modal-main">
      <div class="modal-head"><h3 id="shortcuts-title">Keyboard shortcuts</h3>
        <button class="icon-btn" type="button" data-close aria-label="Close keyboard shortcuts" title="Close (Esc)">${icon('x')}</button></div>
      <div class="modal-body"><p class="form-desc">Shortcuts are paused while you type in a field. With a slider focused, arrow keys adjust that slider.</p>${tables}</div>
    </div>
  </div>`;
  const dialog = app.showModal({ kind: 'shortcuts', html, initial: '#shortcuts-title' });
  if (!dialog) return;
  dialog.setAttribute('tabindex', '-1');
  dialog.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) app.closeModal(); });
}

// =====================================================================
// Open URL dialog
// =====================================================================
export function openUrlDialog(app, opts = {}) {
  const html = `<div class="modal small" role="dialog" aria-modal="true" aria-labelledby="url-title">
    <div class="modal-main">
      <div class="modal-head"><h3 id="url-title">Open URL</h3>
        <button class="icon-btn" type="button" data-close aria-label="Close open URL dialog" title="Close (Esc)">${icon('x')}</button></div>
      <div class="modal-body">
        <form class="form-grid" id="url-form" novalidate>
          <div class="panel-group">
            <label class="panel-label" for="url-input">Media URL</label>
            <input class="field" id="url-input" type="text" inputmode="url" placeholder="https://example.com/stream.m3u8" spellcheck="false" autocomplete="off" autocapitalize="off" aria-describedby="url-hint url-error" list="url-history">
            <datalist id="url-history">${(app.S.settings.urlHistory || []).map((u) => `<option value="${esc(u)}"></option>`).join('')}</datalist>
            <p class="panel-note" id="url-hint">http, https (HLS/DASH), rtsp, rtmp and srt links play through the bundled FFmpeg engine. SMB/NAS files open as Windows UNC paths (\\server\share\file.mkv). Links from video sites (YouTube and 1000+ others) are resolved with the optional free yt-dlp helper — it downloads once and runs locally. Live streams cannot be seeked. Credentials in a URL are never saved to history.</p>
            <p class="panel-note error" id="url-error" role="alert" hidden></p>
          </div>
          <div class="panel-row" style="justify-content:flex-end; gap:8px">
            <button class="btn" type="button" data-close>Cancel</button>
            <button class="btn primary" type="submit">Open</button>
          </div>
        </form>
      </div>
    </div>
  </div>`;
  const dialog = app.showModal({ kind: 'url', html, initial: '#url-input' });
  if (!dialog) return;
  const form = dialog.querySelector('#url-form');
  const input = dialog.querySelector('#url-input');
  const error = dialog.querySelector('#url-error');
  const showError = (msg) => { error.textContent = msg; error.hidden = false; input.setAttribute('aria-invalid', 'true'); input.focus(); };
  input.addEventListener('input', () => { error.hidden = true; input.removeAttribute('aria-invalid'); });
  dialog.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) app.closeModal(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = input.value.trim();
    if (!url) { showError('Enter a URL to open.'); return; }
    if (!/^(https?|rtsp|rtsps|rtmp|rtmps|smb|mms|mmsh):\/\/\S+$/i.test(url)) {
      showError('That does not look like a valid media URL. Start with http://, https://, rtmp://, rtsp:// or smb://.');
      return;
    }
    const r = await app.call('url.detect', { text: url }).catch(() => ({ valid: false }));
    if (!r.valid) { showError('That does not look like a valid media URL. Start with http://, https://, rtsp://, rtmp:// or smb://.'); return; }
    // Remember recent URLs (credentials stripped); never persisted anywhere else.
    const clean = url.replace(/^[a-z][a-z0-9+.-]*:\/\/([^/@]+)@/i, '');
    const hist = [clean, ...(app.S.settings.urlHistory || []).filter((u) => u !== clean)].slice(0, 6);
    app.setSetting({ urlHistory: hist });
    app.closeModal();
    app.openPaths([url], { append: !!opts.append });
  });
}
