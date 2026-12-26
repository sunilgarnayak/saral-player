// Optional yt-dlp integration (Unlicense): on-demand download of the official Windows build,
// then URL extraction for sites FFmpeg cannot open directly (YouTube, VK, Twitter, ...).
// The video still plays through the same local FFmpeg pipeline; yt-dlp only resolves it.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { downloadFile } from './tools.js';

export const YTDLP_MIN_BYTES = 12 * 1024 * 1024;
const LATEST_API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const VERSION_RE = /^\d{4}\.\d{2}\.\d{2}$/;

function exePath(userDataDir) { return path.join(userDataDir, 'tools', 'yt-dlp.exe'); }

export function ytdlpStatus(userDataDir) {
  const p = exePath(userDataDir);
  const ok = fs.existsSync(p) && fs.statSync(p).size >= YTDLP_MIN_BYTES;
  return { ready: ok, path: ok ? p : '', minBytes: YTDLP_MIN_BYTES };
}

let ensurePromise = null;
export async function ensureYtdlp(userDataDir, onProgress) {
  const st = ytdlpStatus(userDataDir);
  if (st.ready) return st;
  if (ensurePromise) return ensurePromise;
  ensurePromise = (async () => {
    const dest = exePath(userDataDir);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const report = (o) => { try { onProgress && onProgress(o); } catch {} };
    report({ stage: 'resolve', received: 0, total: 0 });
    const res = await fetch(LATEST_API, {
      headers: { 'user-agent': 'SaralPlayer', accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`Could not look up the yt-dlp release (HTTP ${res.status})`);
    const rel = await res.json();
    const asset = (rel.assets || []).find((a) => a.name === 'yt-dlp.exe');
    if (!asset || (asset.size || 0) < YTDLP_MIN_BYTES) throw new Error('yt-dlp.exe was not found in the latest release');
    report({ stage: 'download', received: 0, total: asset.size });
    await downloadFile(asset.browser_download_url, dest, {
      minBytes: YTDLP_MIN_BYTES,
      onProgress: (p) => report({ stage: 'download', ...p }),
    });
    const v = await runYtdlp(dest, ['--version'], { timeoutMs: 20000 });
    if (!VERSION_RE.test(v.trim())) throw new Error(`Downloaded yt-dlp reported an unexpected version: ${v.trim().slice(0, 40)}`);
    report({ stage: 'done', received: asset.size, total: asset.size, version: v.trim() });
    const now = ytdlpStatus(userDataDir);
    ensurePromise = null;
    return now;
  })();
  try { return await ensurePromise; } finally { ensurePromise = null; }
}

export function cancelYtdlpDownload() { ensurePromise = null; }

function runYtdlp(exe, args, { timeoutMs = 45000, maxBytes = 24 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = ''; let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; try { proc.kill(); } catch {} reject(new Error('yt-dlp timed out')); } }, timeoutMs);
    proc.stdout.on('data', (d) => { if (out.length < maxBytes) out += d.toString('utf8'); });
    proc.stderr.on('data', (d) => { if (err.length < 8000) err += d.toString('utf8'); });
    proc.on('error', (e) => { if (!done) { done = true; clearTimeout(timer); reject(new Error('yt-dlp failed to run: ' + (e.message || e))); } });
    proc.on('close', (code) => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error((err || 'yt-dlp failed').trim().split(/\r?\n/).filter(Boolean).pop() || 'yt-dlp failed'));
    });
  });
}

// Pick a progressive http(s) video format FFmpeg can open directly (fall back to any http url).
export function pickFormat(info) {
  const formats = (info && Array.isArray(info.formats)) ? info.formats : [];
  const direct = formats.filter((f) => f && typeof f.url === 'string' && /^https?:\/\//i.test(f.url)
    && !/\.m3u8|\.mpd/i.test(f.url || '') && !['m3u8', 'm3u8_native', 'dash'].includes(String(f.protocol || '')));
  if (!direct.length) return null;
  const score = (f) => {
    const hasVideo = f.vcodec && f.vcodec !== 'none';
    const hasAudio = f.acodec && f.acodec !== 'none';
    const h = hasVideo && hasAudio ? 2e12 : hasVideo ? 1e12 : 0;
    return h + (Number(f.height) || 0) * 1e6 + (Number(f.tbr) || 0) * 1e3 + (Number(f.filesize) || Number(f.filesize_approx) || 0) / 1e6;
  };
  const best = direct.sort((a, b) => score(b) - score(a))[0];
  return { url: best.url, headers: best.http_headers || null, formatId: best.format_id || '' };
}

export async function extractUrl(userDataDir, url) {
  const st = ytdlpStatus(userDataDir);
  if (!st.ready) return { needDownload: true };
  const raw = await runYtdlp(st.path, ['-J', '--no-warnings', '--no-playlist', '--socket-timeout', '20', String(url)], { timeoutMs: 60000 });
  let info;
  try { info = JSON.parse(raw); } catch { throw new Error('yt-dlp returned unreadable data for this link'); }
  const pick = pickFormat(info);
  if (!pick || !/^https?:\/\//i.test(pick.url)) throw new Error('No directly playable stream found for this link');
  return {
    target: pick.url,
    headers: pick.headers || null,
    title: typeof info.title === 'string' ? info.title.slice(0, 200) : '',
    extractor: info.extractor_key || '',
  };
}
