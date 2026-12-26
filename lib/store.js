// Persistent history, bookmarks, queue, playlists and loudness cache.
// SQLite via node:sqlite (WAL) with an identical JSON fallback.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function loadSqlite() {
  try {
    const { DatabaseSync } = require('node:sqlite');
    return DatabaseSync || null;
  } catch {
    return null;
  }
}

function rowToHistory(r) {
  return r ? {
    path: r.path, title: r.title || '', duration: Number(r.duration) || 0, position: Number(r.position) || 0,
    playedAt: Number(r.played_at ?? r.playedAt) || 0, playCount: Number(r.play_count ?? r.playCount) || 0,
    completed: !!(r.completed), thumb: r.thumb || null,
  } : null;
}

function rowToBookmark(r) {
  return {
    id: Number(r.id), path: r.path, at: Number(r.at) || 0, label: r.label || '', note: r.note || '',
    thumb: r.thumb || null, createdAt: Number(r.created_at ?? r.createdAt) || 0,
  };
}

function createSqliteStore(dir, file) {
  const DatabaseSync = loadSqlite();
  if (!DatabaseSync) return null;
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS history(path TEXT PRIMARY KEY, title TEXT, duration REAL, position REAL, played_at INTEGER, play_count INTEGER, completed INTEGER, thumb TEXT);
    CREATE TABLE IF NOT EXISTS bookmarks(id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT, at REAL, label TEXT, note TEXT, thumb TEXT, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS queue(pos INTEGER PRIMARY KEY, path TEXT);
    CREATE TABLE IF NOT EXISTS playlists(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS playlist_items(playlist_id INTEGER, pos INTEGER, path TEXT, PRIMARY KEY(playlist_id, pos));
    CREATE TABLE IF NOT EXISTS loudness(path TEXT PRIMARY KEY, lufs REAL);
  `);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const get = (sql, ...a) => db.prepare(sql).get(...a);
  return {
    backend: 'sqlite',
    historyList(limit = 100) { return all('SELECT * FROM history ORDER BY played_at DESC LIMIT ?', limit).map(rowToHistory); },
    historyGet(p) { return rowToHistory(get('SELECT * FROM history WHERE path = ?', p)); },
    historySave(entry, { newPlay = false } = {}) {
      const prev = get('SELECT * FROM history WHERE path = ?', entry.path);
      const now = entry.playedAt ?? Date.now();
      if (!prev) {
        const completed = entry.completed ? 1 : 0;
        run('INSERT INTO history(path,title,duration,position,played_at,play_count,completed,thumb) VALUES(?,?,?,?,?,?,?,?)',
          entry.path, entry.title || '', Number(entry.duration) || 0, completed ? 0 : (Number(entry.position) || 0), now, 1, completed, entry.thumb ?? null);
      } else {
        const completed = entry.completed !== undefined ? (entry.completed ? 1 : 0) : (newPlay ? 0 : prev.completed);
        const position = completed ? 0 : (entry.position !== undefined && entry.position !== null ? Number(entry.position) || 0 : prev.position);
        run('UPDATE history SET title=?, duration=?, position=?, played_at=?, play_count=?, completed=?, thumb=? WHERE path=?',
          entry.title || prev.title || '', entry.duration !== undefined ? Number(entry.duration) || 0 : prev.duration,
          position, now, prev.play_count + (newPlay ? 1 : 0), completed, entry.thumb !== undefined ? entry.thumb : prev.thumb, entry.path);
      }
    },
    historyRemove(p) { run('DELETE FROM history WHERE path = ?', p); },
    historyClear() { run('DELETE FROM history'); },
    bookmarkList(p) {
      const rows = p ? all('SELECT * FROM bookmarks WHERE path = ? ORDER BY at ASC', p) : all('SELECT * FROM bookmarks ORDER BY created_at DESC, at ASC');
      return rows.map(rowToBookmark);
    },
    bookmarkAdd(b) {
      const info = run('INSERT INTO bookmarks(path,at,label,note,thumb,created_at) VALUES(?,?,?,?,?,?)',
        b.path, Number(b.at) || 0, b.label || '', b.note || '', b.thumb ?? null, b.createdAt ?? Date.now());
      return rowToBookmark(get('SELECT * FROM bookmarks WHERE id = ?', Number(info.lastInsertRowid)));
    },
    bookmarkUpdate(id, patch) {
      const cur = get('SELECT * FROM bookmarks WHERE id = ?', id);
      if (!cur) return null;
      run('UPDATE bookmarks SET label = ?, note = ? WHERE id = ?',
        patch.label !== undefined ? String(patch.label) : cur.label, patch.note !== undefined ? String(patch.note) : cur.note, id);
      return rowToBookmark(get('SELECT * FROM bookmarks WHERE id = ?', id));
    },
    bookmarkRemove(id) { run('DELETE FROM bookmarks WHERE id = ?', id); },
    queueGet() { return all('SELECT path FROM queue ORDER BY pos ASC').map((r) => r.path); },
    queueSave(paths) {
      db.exec('BEGIN');
      try {
        run('DELETE FROM queue');
        (paths || []).forEach((p, i) => run('INSERT INTO queue(pos,path) VALUES(?,?)', i, p));
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    playlistList() {
      return all('SELECT * FROM playlists ORDER BY updated_at DESC, id DESC').map((pl) => ({
        id: pl.id, name: pl.name, updatedAt: pl.updated_at,
        items: all('SELECT path FROM playlist_items WHERE playlist_id = ? ORDER BY pos ASC', pl.id).map((r) => r.path),
      }));
    },
    playlistSave(name, items) {
      db.exec('BEGIN');
      try {
        let row = get('SELECT * FROM playlists WHERE name = ?', name);
        if (!row) {
          const info = run('INSERT INTO playlists(name, updated_at) VALUES(?,?)', name, Date.now());
          row = { id: Number(info.lastInsertRowid) };
        } else {
          run('UPDATE playlists SET updated_at = ? WHERE id = ?', Date.now(), row.id);
          run('DELETE FROM playlist_items WHERE playlist_id = ?', row.id);
        }
        (items || []).forEach((p, i) => run('INSERT INTO playlist_items(playlist_id,pos,path) VALUES(?,?,?)', row.id, i, p));
        db.exec('COMMIT');
        return row.id;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    playlistDelete(id) {
      db.exec('BEGIN');
      try { run('DELETE FROM playlist_items WHERE playlist_id = ?', id); run('DELETE FROM playlists WHERE id = ?', id); db.exec('COMMIT'); }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    loudnessGet(p) { const r = get('SELECT lufs FROM loudness WHERE path = ?', p); return r ? Number(r.lufs) : null; },
    loudnessSet(p, lufs) { run('INSERT INTO loudness(path,lufs) VALUES(?,?) ON CONFLICT(path) DO UPDATE SET lufs = excluded.lufs', p, Number(lufs)); },
    close() { try { db.close(); } catch {} },
  };
}

function createJsonStore(dir, file) {
  const empty = () => ({ history: {}, bookmarks: [], nextBookmarkId: 1, queue: [], playlists: [], nextPlaylistId: 1, loudness: {} });
  let data = empty();
  if (fs.existsSync(file)) {
    try { data = { ...empty(), ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { data = empty(); }
  }
  const write = () => {
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  };
  const clone = (v) => JSON.parse(JSON.stringify(v));
  return {
    backend: 'json',
    historyList(limit = 100) { return Object.values(data.history).sort((a, b) => b.playedAt - a.playedAt).slice(0, limit).map(clone); },
    historyGet(p) { return data.history[p] ? clone(data.history[p]) : null; },
    historySave(entry, { newPlay = false } = {}) {
      const prev = data.history[entry.path];
      const now = entry.playedAt ?? Date.now();
      if (!prev) {
        const completed = !!entry.completed;
        data.history[entry.path] = { path: entry.path, title: entry.title || '', duration: Number(entry.duration) || 0, position: completed ? 0 : Number(entry.position) || 0, playedAt: now, playCount: 1, completed, thumb: entry.thumb ?? null };
      } else {
        const completed = entry.completed !== undefined ? !!entry.completed : (newPlay ? false : prev.completed);
        prev.title = entry.title || prev.title || '';
        if (entry.duration !== undefined) prev.duration = Number(entry.duration) || 0;
        prev.position = completed ? 0 : (entry.position !== undefined && entry.position !== null ? Number(entry.position) || 0 : prev.position);
        prev.playedAt = now;
        prev.playCount += newPlay ? 1 : 0;
        prev.completed = completed;
        prev.thumb = entry.thumb !== undefined ? entry.thumb : prev.thumb;
      }
      write();
    },
    historyRemove(p) { delete data.history[p]; write(); },
    historyClear() { data.history = {}; write(); },
    bookmarkList(p) {
      const list = p ? data.bookmarks.filter((b) => b.path === p).sort((a, b) => a.at - b.at) : [...data.bookmarks].sort((a, b) => b.createdAt - a.createdAt || a.at - b.at);
      return list.map(clone);
    },
    bookmarkAdd(b) {
      const row = { id: data.nextBookmarkId++, path: b.path, at: Number(b.at) || 0, label: b.label || '', note: b.note || '', thumb: b.thumb ?? null, createdAt: b.createdAt ?? Date.now() };
      data.bookmarks.push(row); write(); return clone(row);
    },
    bookmarkUpdate(id, patch) {
      const cur = data.bookmarks.find((b) => b.id === id);
      if (!cur) return null;
      if (patch.label !== undefined) cur.label = String(patch.label);
      if (patch.note !== undefined) cur.note = String(patch.note);
      write(); return clone(cur);
    },
    bookmarkRemove(id) { data.bookmarks = data.bookmarks.filter((b) => b.id !== id); write(); },
    queueGet() { return [...data.queue]; },
    queueSave(paths) { data.queue = [...(paths || [])]; write(); },
    playlistList() {
      return [...data.playlists].sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id).map(clone);
    },
    playlistSave(name, items) {
      let pl = data.playlists.find((p) => p.name === name);
      if (!pl) { pl = { id: data.nextPlaylistId++, name, items: [], updatedAt: 0 }; data.playlists.push(pl); }
      pl.items = [...(items || [])]; pl.updatedAt = Date.now(); write(); return pl.id;
    },
    playlistDelete(id) { data.playlists = data.playlists.filter((p) => p.id !== id); write(); },
    loudnessGet(p) { return data.loudness[p] !== undefined ? Number(data.loudness[p]) : null; },
    loudnessSet(p, lufs) { data.loudness[p] = Number(lufs); write(); },
    close() {},
  };
}

export function createStore(dir, { sqlite = true, jsonFile = 'state.json', dbFile = 'saral-player.db' } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  if (sqlite) {
    try {
      const s = createSqliteStore(dir, path.join(dir, dbFile));
      if (s) return s;
    } catch (e) {
      console.warn('[store] sqlite unavailable, using JSON:', e.message);
    }
  }
  return createJsonStore(dir, path.join(dir, jsonFile));
}
