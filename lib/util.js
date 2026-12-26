// Small pure helpers shared by main, server and tests.
import path from 'node:path';

export function formatTime(sec, { hours = 'auto' } = {}) {
  if (!Number.isFinite(sec)) return '--:--';
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  if (h > 0 || hours === true) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

export function parseTime(str) {
  if (typeof str !== 'string') return NaN;
  const t = str.trim();
  if (!t) return NaN;
  const parts = t.split(':');
  if (parts.length > 3) return NaN;
  let sec = 0;
  for (const p of parts) {
    if (!/^\d+(\.\d+)?$/.test(p)) return NaN;
    sec = sec * 60 + Number(p);
  }
  return sec;
}

export function isUrl(target) {
  return typeof target === 'string' && /^[a-z][a-z0-9+.-]*:\/\//i.test(target);
}

export function stripUserinfo(url) {
  if (!isUrl(url)) return url;
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]*@/i, '$1');
}

export function encodeTarget(target) {
  return Buffer.from(String(target), 'utf8').toString('base64url');
}

export function decodeTarget(b64) {
  return Buffer.from(String(b64), 'base64url').toString('utf8');
}

export function titleFromPath(target) {
  if (isUrl(target)) {
    const clean = stripUserinfo(target);
    try {
      const u = new URL(clean);
      const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
      return last ? `${u.hostname}/${last}` : u.hostname;
    } catch {
      return clean;
    }
  }
  return path.basename(target, path.extname(target));
}

export function sanitizeFilename(name, fallback = 'untitled') {
  const s = String(name ?? '').replace(/[<>:"/\\|?*\u0000-\u001F]+/g, '_').replace(/[. ]+$/g, '').trim();
  return s || fallback;
}

export function clamp(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}
