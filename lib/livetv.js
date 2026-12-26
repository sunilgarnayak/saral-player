// Live TV lineups from the public iptv-org/iptv GitHub project (Unlicense): fetch, cache, parse.
import fs from 'node:fs';
import path from 'node:path';

export const LIVE_BASE = 'https://iptv-org.github.io/iptv/';
export const LIVE_ATTRIBUTION = 'Lineups come from the public iptv-org/iptv project on GitHub (Unlicense). Streams are community-listed: some are geo-blocked, offline, or only play with a specific user agent.';
export const LIVE_SOURCES = [
  { id: 'in', label: 'India', kind: 'Country', file: 'countries/in.m3u' },
  { id: 'us', label: 'United States', kind: 'Country', file: 'countries/us.m3u' },
  { id: 'uk', label: 'United Kingdom', kind: 'Country', file: 'countries/uk.m3u' },
  { id: 'news', label: 'News', kind: 'Category', file: 'categories/news.m3u' },
  { id: 'sports', label: 'Sports', kind: 'Category', file: 'categories/sports.m3u' },
  { id: 'movies', label: 'Movies', kind: 'Category', file: 'categories/movies.m3u' },
  { id: 'music', label: 'Music', kind: 'Category', file: 'categories/music.m3u' },
  { id: 'kids', label: 'Kids', kind: 'Category', file: 'categories/kids.m3u' },
  { id: 'documentary', label: 'Documentary', kind: 'Category', file: 'categories/documentary.m3u' },
  { id: 'religious', label: 'Religious', kind: 'Category', file: 'categories/religious.m3u' },
  { id: 'all', label: 'All channels (worldwide)', kind: 'Everything', file: 'index.m3u' },
];
export const LIVE_MAX_CHANNELS = 5000;
export const LIVE_MAX_BYTES = 12 * 1024 * 1024;
export const LIVE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function sanitizeHeaderValue(v) {
  return String(v ?? '').replace(/[\r\n\0]/g, '').trim().slice(0, 400);
}

// EXTINF attribute + name parsing; #EXTVLCOPT carries per-channel user agent / referrer.
export function parseLiveM3u(text) {
  const out = [];
  const seen = new Set();
  let pending = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const attrs = {};
      const re = /([A-Za-z0-9_-]+)="([^"]*)"/g;
      let m;
      while ((m = re.exec(line))) attrs[m[1].toLowerCase()] = m[2];
      let name = '';
      const close = line.lastIndexOf('",');
      if (close >= 0) name = line.slice(close + 2);
      else { const c = line.indexOf(','); name = c >= 0 ? line.slice(c + 1) : ''; }
      const logo = attrs['tvg-logo'] || '';
      pending = {
        name: name.trim() || 'Unnamed channel', logo: /^https?:\/\//i.test(logo) ? logo : '',
        group: (attrs['group-title'] || '').trim(), id: (attrs['tvg-id'] || '').trim(), ua: '', referer: '',
      };
      continue;
    }
    if (line.startsWith('#')) {
      if (!pending) continue;
      const opt = /^#EXTVLCOPT:(.+)$/i.exec(line);
      if (opt) {
        const eq = opt[1].indexOf('=');
        if (eq > 0) {
          const key = opt[1].slice(0, eq).trim().toLowerCase();
          const val = opt[1].slice(eq + 1);
          if (key === 'http-user-agent') pending.ua = sanitizeHeaderValue(val);
          else if (key === 'http-referrer' || key === 'http-referer') pending.referer = sanitizeHeaderValue(val);
        }
      } else if (/^#EXTGRP:/i.test(line)) {
        const g = line.slice(8).trim();
        if (g) pending.group = g;
      }
      continue;
    }
    if (/^https?:\/\//i.test(line)) {
      if (pending && !seen.has(line)) {
        seen.add(line);
        const ch = { name: pending.name, url: line, logo: pending.logo, group: pending.group || 'Other' };
        if (pending.id) ch.id = pending.id;
        if (pending.ua) ch.ua = pending.ua;
        if (pending.referer && /^https?:\/\//i.test(pending.referer)) ch.referer = pending.referer;
        out.push(ch);
        if (out.length >= LIVE_MAX_CHANNELS) break;
      }
      pending = null;
    }
  }
  return out;
}

export function liveHeadersFrom(channels) {
  const map = new Map();
  for (const c of channels || []) {
    if (c && c.url && (c.ua || c.referer)) map.set(c.url, { userAgent: c.ua || '', referer: c.referer || '' });
  }
  return map;
}

function cacheDir(userDataDir) { return path.join(userDataDir, 'livetv'); }
function cacheFile(userDataDir, id) { return path.join(cacheDir(userDataDir), id + '.json'); }

export function readLiveCache(userDataDir, id) {
  try {
    const j = JSON.parse(fs.readFileSync(cacheFile(userDataDir, id), 'utf8'));
    if (j && Array.isArray(j.channels) && j.channels.length) return j;
  } catch {}
  return null;
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
}

export function liveSources(userDataDir) {
  return LIVE_SOURCES.map((s) => {
    const c = readLiveCache(userDataDir, s.id);
    return { id: s.id, label: s.label, kind: s.kind, count: c ? c.channels.length : 0, fetchedAt: c ? c.fetchedAt || 0 : 0 };
  });
}

// Cached list is served immediately; `force` re-downloads. `stale` reports age past LIVE_MAX_AGE_MS.
export async function fetchLiveSource(userDataDir, id, { fetchFn = fetch, force = false, timeoutMs = 25000 } = {}) {
  const src = LIVE_SOURCES.find((s) => s.id === id);
  if (!src) throw new Error('Unknown Live TV lineup');
  const cached = readLiveCache(userDataDir, src.id);
  const age = cached ? Date.now() - (cached.fetchedAt || 0) : Infinity;
  if (cached && (!force || age < 60000)) {
    return { source: src.id, channels: cached.channels, fetchedAt: cached.fetchedAt || 0, cached: true, stale: age > LIVE_MAX_AGE_MS };
  }
  const url = LIVE_BASE + src.file;
  let res;
  try {
    res = await fetchFn(url, {
      redirect: 'follow',
      headers: { 'user-agent': 'SaralPlayer/0.1 (+https://github.com/iptv-org/iptv)' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const why = e && e.name === 'TimeoutError' ? 'timed out' : ((e && e.message) || String(e));
    throw new Error('Could not reach the Live TV list on GitHub: ' + why);
  }
  if (!res.ok) throw new Error(`Live TV list download failed (HTTP ${res.status})`);
  if (Number(res.headers.get('content-length') || 0) > LIVE_MAX_BYTES) throw new Error('Live TV list is larger than expected');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > LIVE_MAX_BYTES) throw new Error('Live TV list is larger than expected');
  const channels = parseLiveM3u(buf.toString('utf8'));
  if (!channels.length) throw new Error('The Live TV list had no playable http(s) channels');
  const data = { source: src.id, channels, fetchedAt: Date.now() };
  try { writeJsonAtomic(cacheFile(userDataDir, src.id), data); } catch {}
  return { ...data, cached: false, stale: false };
}
