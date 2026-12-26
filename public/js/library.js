// Library surface: sidebar counts, continue watching, recents, music and saved playlists.
import { $, $$, esc, icon, formatTime, titleFromPath, isAudioExt } from './ui.js';
import { renderLive, initLive } from './live.js';

const SUB_RE = /\.(srt|vtt|ass|ssa)$/i;

function inProgress(item) {
  const d = Number(item.duration) || 0; const p = Number(item.position) || 0;
  return !item.completed && d > 0 && p > 5 && p < d * 0.95;
}

function thumbAt(item) {
  const d = Math.max(0, Number(item.duration) || 0);
  const p = Number(item.position) || 0;
  const raw = item.thumb !== null && item.thumb !== undefined && item.thumb !== '' && Number.isFinite(Number(item.thumb)) ? Number(item.thumb) : p;
  return d > 0 ? Math.max(0, Math.min(raw, d - 0.5)) : Math.max(0, raw);
}

function matches(item, q) {
  if (!q) return true;
  const hay = `${item.title || ''} ${item.path || ''}`.toLowerCase();
  return hay.includes(q);
}

function cardHtml(app, item, { variant = 'recent', playlistId = null, pidx = -1 } = {}) {
  const S = app.S;
  const audio = isAudioExt(item.path);
  const title = item.title || titleFromPath(item.path);
  const dur = Number(item.duration) || 0;
  const pos = Number(item.position) || 0;
  const progress = variant === 'continue';
  const pct = progress && dur > 0 ? Math.max(1, Math.min(100, Math.round((pos / dur) * 100))) : 0;
  let meta;
  if (progress) meta = `${formatTime(pos)} · ${Math.max(1, Math.round((dur - pos) / 60))} min left`;
  else if (item.meta) meta = item.meta;
  else if (audio) meta = dur > 0 ? `Audio · ${formatTime(dur)}` : 'Audio';
  else if (dur > 0) meta = `${formatTime(dur)} · ${item.playCount > 1 ? `${item.playCount} plays` : 'Played'}`;
  else meta = 'Media';
  const showImg = !audio;
  const img = showImg ? `<img src="${app.thumbUrl(item.path, thumbAt(item), 480)}" alt="" loading="lazy" draggable="false">` : '';
  const glyph = audio ? 'music-notes' : 'film-strip';
  const label = progress ? `Resume ${title} at ${formatTime(pos)}` : `Play ${title}`;
  const dataAttrs = playlistId !== null ? `data-playlist-id="${playlistId}" data-pidx="${pidx}"` : `data-path="${esc(item.path)}"`;
  return `<article class="card" ${dataAttrs}>
    <button class="card-main" type="button" data-act="play" ${dataAttrs} aria-label="${esc(label)}">
      <span class="card-thumb${showImg ? ' has-img' : ''}">
        ${img}
        <svg class="icon fallback" aria-hidden="true"><use href="/assets/icons.svg#i-${glyph}"></use></svg>
        ${progress ? `<span class="card-progress"><i style="width:${pct}%"></i></span>` : ''}
        <span class="card-play" aria-hidden="true"><svg class="icon" aria-hidden="true"><use href="/assets/icons.svg#i-play-fill"></use></svg></span>
      </span>
      <span class="card-body">
        <span class="card-title">${esc(title)}</span>
        <span class="card-meta">${esc(meta)}</span>
      </span>
    </button>
    <button class="card-more" type="button" data-act="more" ${dataAttrs} aria-label="More options for ${esc(title)}" aria-haspopup="menu" title="More options">
      <svg class="icon icon-sm" aria-hidden="true"><use href="/assets/icons.svg#i-dots-three"></use></svg>
    </button>
  </article>`;
}

export function renderLibrary(app) {
  const S = app.S;
  const hist = S.history || [];
  const q = (S.query || '').trim().toLowerCase();
  let view = S.view || 'all';
  const playlist = view === 'playlist' ? (S.playlists || []).find((p) => p.id === S.activePlaylistId) : null;
  if (view === 'playlist' && !playlist) view = 'all';

  // sidebar
  const continueAll = hist.filter(inProgress);
  $$('.side-nav .nav-item').forEach((btn) => btn.removeAttribute('aria-current'));
  const navId = view === 'all' ? '#nav-all' : view === 'continue' ? '#nav-continue' : view === 'audio' ? '#nav-audio' : view === 'live' ? '#nav-live' : null;
  if (navId) $(navId)?.setAttribute('aria-current', 'true');
  const counts = [['#count-all', hist.length], ['#count-continue', continueAll.length], ['#count-audio', hist.filter((h) => isAudioExt(h.path)).length]];
  for (const [sel, n] of counts) { const el = $(sel); if (el) { el.textContent = String(n); el.hidden = n === 0; } }
  const sideList = $('#side-playlist-list');
  if (sideList) {
    sideList.innerHTML = (S.playlists || []).map((pl) => `<button class="nav-item" type="button" data-side-playlist="${pl.id}" aria-current="${view === 'playlist' && pl.id === S.activePlaylistId}">
      ${icon('list-bullets')}<span class="nav-label">${esc(pl.name)}</span><span class="nav-count">${pl.items.length}</span>
    </button>`).join('');
  }

  // content
  const titleEl = $('#lib-title');
  const secContinue = $('#section-continue'); const secRecents = $('#section-recents');
  const contCards = $('#continue-cards'); const recCards = $('#recents-cards');
  const empty = $('#empty-state'); const noRes = $('#no-results');
  const noResTitle = $('#no-results-title'); const noResText = $('#no-results-text'); const clearBtn = $('#btn-clear-search');
  const toolbar = $('#playlist-toolbar');
  const hContinue = $('#h-continue'); const hRecents = $('#h-recents');
  const contCount = $('#continue-count'); const recCount = $('#recents-count');
  const secLive = $('#section-live');
  const show = (el, on) => { if (el) el.hidden = !on; };
  show(empty, false); show(noRes, false); show(secContinue, false); show(secRecents, false); show(toolbar, false); show(secLive, false);

  const setNoRes = (t, text, withClear) => {
    if (noResTitle) noResTitle.textContent = t;
    if (noResText) noResText.textContent = text;
    show(clearBtn, withClear);
    show(noRes, true);
  };

  if (titleEl) titleEl.textContent = view === 'all' ? (q ? 'Search' : 'Library') : view === 'continue' ? 'Continue watching' : view === 'audio' ? 'Music' : view === 'live' ? 'Live TV' : (playlist ? playlist.name : 'Playlist');

  if (view === 'live') {
    show(secLive, true);
    renderLive(app);
  } else if (view === 'playlist' && playlist) {
    const items = playlist.items || [];
    if (toolbar) {
      toolbar.innerHTML = `<button class="btn primary sm" type="button" data-pl-act="playall" ${items.length ? '' : 'disabled'}>${icon('play-fill')}Play all</button>
        <button class="btn sm" type="button" data-pl-act="export" ${items.length ? '' : 'disabled'}>${icon('download-simple')}Export M3U</button>
        <button class="btn sm danger" type="button" data-pl-act="delete">${icon('trash')}Delete playlist</button>`;
      show(toolbar, true);
    }
    const histMap = new Map(hist.map((h) => [h.path, h]));
    const rows = [];
    items.forEach((p, idx) => {
      const h = histMap.get(p);
      const item = h ? { ...h, path: p } : { path: p, title: titleFromPath(p), meta: 'Saved playlist item' };
      if (q && !matches({ title: item.title, path: p }, q)) return;
      rows.push(cardHtml(app, item, { variant: 'recent', playlistId: playlist.id, pidx: idx }));
    });
    if (!items.length) setNoRes('This playlist is empty', 'Add media to the queue and save it as a playlist from the Queue panel.', false);
    else if (!rows.length) setNoRes('No matches', 'No item in this playlist matches that search.', true);
    else {
      hRecents.textContent = q ? 'Results' : 'In this playlist';
      recCount.textContent = `${rows.length} item${rows.length === 1 ? '' : 's'}`;
      recCards.className = 'cards';
      recCards.innerHTML = rows.join('');
      show(secRecents, true);
    }
  } else if (view === 'all' && !q) {
    if (!hist.length) { show(empty, true); }
    else {
      const cont = continueAll;
      if (cont.length) {
        hContinue.textContent = 'Continue watching';
        contCount.textContent = `${cont.length} in progress`;
        contCards.className = 'cards';
        contCards.innerHTML = cont.map((h) => cardHtml(app, h, { variant: 'continue' })).join('');
        show(secContinue, true);
      }
      hRecents.textContent = 'Recents';
      recCount.textContent = `${hist.length} item${hist.length === 1 ? '' : 's'}`;
      recCards.className = 'cards compact';
      recCards.innerHTML = hist.map((h) => cardHtml(app, h, { variant: 'recent' })).join('');
      show(secRecents, true);
    }
  } else if (view === 'continue') {
    const items = continueAll.filter((h) => matches(h, q));
    if (!items.length) {
      if (q) setNoRes('No matches', 'Nothing in Continue watching matches that search.', true);
      else setNoRes('Nothing in progress', 'Start watching a video and your place — with a thumbnail — will show up here.', false);
    } else {
      hContinue.textContent = q ? 'Results' : 'Pick up where you left off';
      contCount.textContent = `${items.length} in progress`;
      contCards.className = 'cards';
      contCards.innerHTML = items.map((h) => cardHtml(app, h, { variant: 'continue' })).join('');
      show(secContinue, true);
    }
  } else if (view === 'audio') {
    const items = hist.filter((h) => isAudioExt(h.path) && matches(h, q));
    if (!items.length) {
      if (q) setNoRes('No matches', 'No music in your library matches that search.', true);
      else setNoRes('No music yet', 'Open an MP3, FLAC, WAV, OGG or M4A file and it will appear here.', false);
    } else {
      hRecents.textContent = q ? 'Results' : 'Music';
      recCount.textContent = `${items.length} track${items.length === 1 ? '' : 's'}`;
      recCards.className = 'cards compact';
      recCards.innerHTML = items.map((h) => cardHtml(app, h, { variant: 'recent' })).join('');
      show(secRecents, true);
    }
  } else {
    // all + search
    const items = hist.filter((h) => matches(h, q));
    if (!items.length) setNoRes('No matches', 'Nothing in your library matches that search.', true);
    else {
      hRecents.textContent = 'Results';
      recCount.textContent = `${items.length} item${items.length === 1 ? '' : 's'}`;
      recCards.className = 'cards compact';
      recCards.innerHTML = items.map((h) => cardHtml(app, h, { variant: 'recent' })).join('');
      show(secRecents, true);
    }
  }

  const search = $('#search-input');
  if (search && document.activeElement !== search && search.value !== (S.query || '')) search.value = S.query || '';
}

export function initLibrary(app) {
  const content = $('#lib-content');
  const libEl = $('#library');

  // Sidebar nav sits outside #lib-main, so this must listen on the library shell.
  libEl?.addEventListener('click', (e) => {
    const nav = e.target.closest('.side-nav .nav-item');
    if (nav) {
      const id = nav.id === 'nav-continue' ? 'continue' : nav.id === 'nav-audio' ? 'audio' : nav.id === 'nav-live' ? 'live' : 'all';
      app.setView(id);
    }
  });

  $('#side-playlist-list')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-side-playlist]');
    if (btn) app.setView('playlist', Number(btn.dataset.sidePlaylist));
  });

  content.addEventListener('click', (e) => {
    const plAct = e.target.closest('[data-pl-act]');
    if (plAct) {
      const act = plAct.dataset.plAct;
      if (act === 'playall') app.playPlaylistItem(app.S.activePlaylistId, 0);
      else if (act === 'export') app.exportPlaylist(app.S.activePlaylistId);
      else if (act === 'delete') app.deletePlaylist(app.S.activePlaylistId);
      return;
    }
    const actEl = e.target.closest('[data-act]');
    if (!actEl) return;
    const act = actEl.dataset.act;
    if (actEl.dataset.playlistId != null) {
      const plId = Number(actEl.dataset.playlistId); const idx = Number(actEl.dataset.pidx);
      const pl = app.S.playlists.find((p) => p.id === plId);
      if (!pl) return;
      if (act === 'play') app.playPlaylistItem(plId, idx);
      else if (act === 'more') app.cardMenu(pl.items[idx], { playlistId: plId, index: idx, fromPlaylist: true });
      return;
    }
    const path = actEl.dataset.path;
    if (act === 'play') app.playHistoryItem(path);
    else if (act === 'more') app.cardMenu(path);
  });

  content.addEventListener('contextmenu', (e) => {
    const card = e.target.closest('.card');
    if (!card) return;
    e.preventDefault();
    if (card.dataset.playlistId != null) {
      const plId = Number(card.dataset.playlistId); const idx = Number(card.dataset.pidx);
      const pl = app.S.playlists.find((p) => p.id === plId);
      if (pl && pl.items[idx] !== undefined) app.cardMenu(pl.items[idx], { playlistId: plId, index: idx, fromPlaylist: true });
    } else if (card.dataset.path) app.cardMenu(card.dataset.path);
  });

  // Thumbnail failures fall back to the glyph without leaving a broken image.
  content.addEventListener('error', (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG') return;
    if (img.closest('.bm-thumb')) { img.remove(); return; }
    const wrap = img.closest('.card-thumb');
    if (wrap) { wrap.classList.remove('has-img'); img.remove(); }
  }, true);

  const search = $('#search-input');
  let timer = 0;
  search?.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => app.setQuery(search.value), 120);
  });
  $('#btn-clear-search')?.addEventListener('click', () => {
    if (search) { search.value = ''; search.focus(); }
    app.setQuery('');
  });

  for (const id of ['#btn-open-files', '#btn-empty-open']) $(id)?.addEventListener('click', () => app.openFilesDialog(false));
  for (const id of ['#btn-open-folder', '#btn-empty-folder']) $(id)?.addEventListener('click', () => app.openFolderDialog());
  for (const id of ['#btn-open-url', '#btn-empty-url']) $(id)?.addEventListener('click', () => app.openUrlDialog());
  initLive(app);
}
