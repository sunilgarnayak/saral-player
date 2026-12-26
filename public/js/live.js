// Live TV: iptv-org lineups (fetched and cached by the main process), channel grid, channel switcher sheet.
import { $, esc, icon, toast } from './ui.js';

const CARD_CAP = 240;
const SHEET_CAP = 150;

function liveErr(e) {
  return String((e && e.message) || e || 'Something went wrong').replace(/^Error invoking remote method '[^']*':\s*(?:[A-Za-z]*Error:\s*)?/, '');
}

export function liveName(app, url) {
  const c = app.S.liveNames.get(url);
  return c && c.name ? c.name : '';
}

export async function ensureLive(app, { force = false } = {}) {
  const S = app.S; const L = S.live;
  const wanted = L.sources.some((s) => s.id === S.settings.liveSource) ? S.settings.liveSource : (L.source || 'in');
  if (!force && L.loaded && L.source === wanted && L.channels.length && !L.error) { renderLive(app); return; }
  if (!force && L.loading && L.pendingSource === wanted) return;
  const my = ++L.seq;
  if (L.source !== wanted) { L.source = wanted; L.channels = []; L.loaded = false; L.group = ''; L.sheetQuery = ''; }
  L.pendingSource = wanted; L.loading = true; L.error = '';
  renderLive(app);
  try {
    if (!L.sources.length) {
      const r = await app.call('livetv.sources');
      if (my !== L.seq) return;
      L.sources = (r && r.sources) || []; L.attribution = (r && r.attribution) || '';
    }
    const r = await app.call('livetv.channels', { source: wanted, force });
    if (my !== L.seq) return;
    L.source = wanted; L.channels = r.channels || []; L.fetchedAt = r.fetchedAt || 0;
    L.cached = !!r.cached; L.stale = !!r.stale; L.loaded = true; L.error = '';
    for (const c of L.channels) S.liveNames.set(c.url, c);
  } catch (e) {
    if (my !== L.seq) return;
    L.error = liveErr(e);
  } finally {
    if (my === L.seq) {
      L.loading = false; L.pendingSource = '';
      renderLive(app);
      if (S.sheet === 'channels') app.refreshSheet();
    }
  }
}

function liveCardHtml(c, i) {
  const logo = c.logo ? `<img src="${esc(c.logo)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" draggable="false">` : '';
  return `<article class="card live-card">
    <button class="card-main" type="button" data-live-idx="${i}" aria-label="Play ${esc(c.name)} — ${esc(c.group)}">
      <span class="card-thumb${c.logo ? ' has-img' : ''}">
        ${logo}
        <span class="fallback">${icon('monitor-play')}</span>
        <span class="card-play" aria-hidden="true">${icon('play-fill')}</span>
      </span>
      <span class="card-body">
        <span class="card-title">${esc(c.name)}</span>
        <span class="card-meta">${esc(c.group)}</span>
      </span>
    </button>
  </article>`;
}

export function renderLive(app) {
  const S = app.S; const L = S.live;
  const section = $('#section-live'); if (!section) return;
  const sel = $('#live-source');
  if (sel) {
    const sig = L.sources.map((s) => s.id + ':' + s.label).join('|');
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.innerHTML = L.sources.length
        ? L.sources.map((s) => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join('')
        : '<option value="">Loading lineups…</option>';
    }
    if (L.source && sel.value !== L.source) sel.value = L.source;
    sel.disabled = !L.sources.length || L.loading;
  }
  const refresh = $('#live-refresh');
  if (refresh) refresh.disabled = L.loading;
  section.setAttribute('aria-busy', String(L.loading));
  const search = $('#search-input'); if (search) search.placeholder = 'Search channels';

  const counts = new Map();
  for (const c of L.channels) counts.set(c.group, (counts.get(c.group) || 0) + 1);
  if (L.group && !counts.has(L.group)) L.group = '';
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 14);
  if (L.group && !groups.some(([g]) => g === L.group)) groups.push([L.group, counts.get(L.group) || 0]);
  const groupsEl = $('#live-groups');
  if (groupsEl) {
    groupsEl.hidden = !L.channels.length;
    groupsEl.innerHTML = L.channels.length ? [
      `<button class="chip-btn" type="button" data-live-group="" aria-pressed="${!L.group}">All <span class="chip-n">${L.channels.length}</span></button>`,
      ...groups.map(([g, n]) => {
        const label = g || 'Other';
        return `<button class="chip-btn" type="button" data-live-group="${esc(g)}" aria-pressed="${L.group === g}" title="${esc(label)}">${esc(label)} <span class="chip-n">${n}</span></button>`;
      }),
    ].join('') : '';
  }

  const q = (S.query || '').trim().toLowerCase();
  const list = L.channels.map((c, i) => ({ c, i })).filter(({ c }) => (!L.group || c.group === L.group)
    && (!q || `${c.name} ${c.group}`.toLowerCase().includes(q)));
  const countEl = $('#live-count');
  if (countEl) countEl.textContent = L.channels.length ? `${list.length} of ${L.channels.length} channel${L.channels.length === 1 ? '' : 's'}${list.length > CARD_CAP ? ` · showing first ${CARD_CAP}` : ''}` : '';
  const cards = $('#live-cards');
  if (cards) {
    cards.innerHTML = list.slice(0, CARD_CAP).map(({ c, i }) => liveCardHtml(c, i)).join('');
    cards.hidden = !list.length;
  }

  const stateEl = $('#live-state'); const stateText = $('#live-state-text'); const retryBtn = $('#live-retry');
  let msg = ''; let retry = false;
  if (L.error && !L.channels.length) { msg = L.error; retry = true; }
  else if (!L.loaded) msg = 'Loading channels from GitHub…';
  else if (!L.channels.length) { msg = 'This lineup has no channels right now.'; retry = true; }
  else if (!list.length) msg = q ? `No channels match “${S.query.trim()}”${L.group ? ` in ${L.group}` : ''}.` : 'No channels in this group.';
  if (stateEl) {
    stateEl.hidden = !msg;
    if (stateText) stateText.textContent = msg;
    if (retryBtn) { retryBtn.hidden = !retry; retryBtn.disabled = L.loading; }
  }

  const note = $('#live-note');
  if (note) {
    let text = L.attribution || '';
    if (L.channels.length && L.fetchedAt) {
      const mins = Math.max(0, Math.round((Date.now() - L.fetchedAt) / 60000));
      const ago = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
      text += ` ${L.cached ? 'Saved list' : 'Updated'} ${ago}${L.stale ? ' (may be out of date)' : ''}.`;
    }
    if (L.error && L.channels.length) text += ` Refresh failed: ${L.error}`;
    note.textContent = text.trim();
    note.hidden = !text.trim();
  }
}

export function playLiveChannel(app, i) {
  const S = app.S; const L = S.live; const ch = L.channels[i]; if (!ch) return;
  S.queue = L.channels.map((c) => c.url); S.index = i; S.shuffle = false;
  app.persistQueue();
  if (!L.hinted) { L.hinted = true; toast('Tip: press N for the next channel and Shift+N for the previous one', 'info', 5000); }
  app.playIndex(i);
}

function playChannelFromSheet(app, i) {
  const S = app.S; const L = S.live; const ch = L.channels[i]; if (!ch) return;
  const at = S.queue.indexOf(ch.url);
  if (at >= 0 && S.queue.length === L.channels.length) app.playIndex(at);
  else playLiveChannel(app, i);
}

export function renderChannelsSheet(app, title, body) {
  const S = app.S; const L = S.live;
  title.textContent = 'Live channels';
  body.innerHTML = `
    <div class="panel-group">
      <input class="field field-sm" id="ch-search" type="search" placeholder="Search channels" aria-label="Search channels" autocomplete="off" spellcheck="false" value="${esc(L.sheetQuery || '')}">
      <div id="ch-list-wrap"></div>
    </div>`;
  const wrap = body.querySelector('#ch-list-wrap');
  const input = body.querySelector('#ch-search');
  const cur = S.target;
  const draw = () => {
    const q = String(L.sheetQuery || '').trim().toLowerCase();
    const all = L.channels || [];
    if (!all.length) { wrap.innerHTML = '<p class="panel-empty">No lineup loaded. Open Live TV in the library to fetch channels.</p>'; return; }
    const curGroup = (S.liveNames.get(cur) || {}).group || '';
    let rows = all.map((c, i) => ({ c, i }));
    if (!q && curGroup) rows.sort((a, b) => (a.c.group === curGroup ? 0 : 1) - (b.c.group === curGroup ? 0 : 1));
    if (q) rows = rows.filter(({ c }) => `${c.name} ${c.group}`.toLowerCase().includes(q));
    wrap.innerHTML = `<p class="panel-note">${rows.length} channel${rows.length === 1 ? '' : 's'}${rows.length > SHEET_CAP ? ` · showing first ${SHEET_CAP}, type to search` : ''}</p>
      <ul class="queue-list" aria-label="Channels">${rows.slice(0, SHEET_CAP).map(({ c, i }) => {
        const on = c.url === cur;
        return `<li class="queue-item${on ? ' current' : ''}">
          <button class="option queue-main" type="button" data-ch-index="${i}" ${on ? 'aria-current="true"' : ''} aria-label="Play ${esc(c.name)}${on ? ' (now playing)' : ''}">
            <span class="ch-logo">${c.logo ? `<img src="${esc(c.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer" draggable="false">` : icon('monitor-play', 'icon-sm')}</span>
            <span class="opt-main"><span class="opt-title">${esc(c.name)}</span><span class="opt-sub">${esc(on ? `Now playing · ${c.group}` : c.group)}</span></span>
          </button>
        </li>`;
      }).join('')}</ul>`;
  };
  draw();
  input.addEventListener('input', () => { L.sheetQuery = input.value; draw(); });
  wrap.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ch-index]');
    if (b) playChannelFromSheet(app, Number(b.dataset.chIndex));
  });
  wrap.addEventListener('error', (e) => { if (e.target && e.target.tagName === 'IMG') e.target.remove(); }, true);
}

export function initLive(app) {
  $('#live-source')?.addEventListener('change', (e) => {
    const id = e.target.value;
    app.setSetting({ liveSource: id });
    const L = app.S.live;
    L.seq++; L.loading = false; L.loaded = false; L.channels = []; L.error = '';
    ensureLive(app);
  });
  $('#live-refresh')?.addEventListener('click', () => ensureLive(app, { force: true }));
  $('#live-retry')?.addEventListener('click', () => ensureLive(app, { force: true }));
  $('#live-groups')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-live-group]'); if (!b) return;
    const g = b.dataset.liveGroup || '';
    app.S.live.group = g;
    renderLive(app);
    const again = [...document.querySelectorAll('#live-groups [data-live-group]')].find((x) => (x.dataset.liveGroup || '') === g);
    again?.focus();
  });
  $('#live-cards')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-live-idx]'); if (!b) return;
    playLiveChannel(app, Number(b.dataset.liveIdx));
  });
}
