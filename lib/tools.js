// Binary resolution (ffmpeg/ffprobe/whisper), process capture helpers, ASR downloads.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import AdmZip from 'adm-zip';
import { probeArgs } from './ffargs.js';
import { normalizeProbe } from './probe.js';
import { isUrl, stripUserinfo } from './util.js';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const WHISPER_RELEASE = 'b5907';
export const WHISPER_ZIP_URL = `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_RELEASE}/whisper-bin-x64.zip`;
export const WHISPER_MODEL_FILE = 'ggml-base-q5_1.bin';
export const WHISPER_MODEL_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${WHISPER_MODEL_FILE}`;
export const WHISPER_MIN = { zip: 1_000_000, model: 50_000_000 };
// SHA-256 of the pinned assets; empty disables hash check (size check still applies).
export const WHISPER_SHA = { model: '' };

export function appRoot() { return ROOT; }

export function resolveFfmpeg() {
  const local = path.join(ROOT, 'bin', 'ffmpeg.exe');
  if (fs.existsSync(local)) return local;
  try { const p = require('ffmpeg-static'); if (p && fs.existsSync(p)) return p; } catch {}
  return 'ffmpeg';
}

export function resolveFfprobe() {
  const local = path.join(ROOT, 'bin', 'ffprobe.exe');
  if (fs.existsSync(local)) return local;
  try { const p = require('ffprobe-static').path; if (p && fs.existsSync(p)) return p; } catch {}
  return 'ffprobe';
}

export function runCapture(bin, args, { timeoutMs = 30000, maxBytes = 8 * 1024 * 1024, cwd } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { windowsHide: true, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { reject(e); return; }
    const out = [];
    let outLen = 0;
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on('data', (d) => {
      if (outLen < maxBytes) { out.push(d); outLen += d.length; }
    });
    child.stderr.on('data', (d) => { err = (err + d.toString('utf8')).slice(-8000); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out), stderr: err, timedOut });
    });
  });
}

export async function ffmpegVersion(ffmpeg = resolveFfmpeg()) {
  const r = await runCapture(ffmpeg, ['-hide_banner', '-version'], { timeoutMs: 8000 });
  return (r.stdout.toString('utf8').split(/\r?\n/)[0] || '').trim();
}

let protocolsCache = null;
export async function ffmpegProtocols(ffmpeg = resolveFfmpeg()) {
  if (protocolsCache) return protocolsCache;
  const r = await runCapture(ffmpeg, ['-hide_banner', '-protocols'], { timeoutMs: 8000 });
  const text = r.stdout.toString('utf8');
  const inputPart = text.split(/Input:\s*/)[1]?.split(/Output:/)[0] || '';
  protocolsCache = inputPart.split(/\s+/).map((s) => s.trim()).filter(Boolean);
  return protocolsCache;
}

export function validateTarget(target) {
  if (typeof target !== 'string' || !target.trim()) throw new Error('Invalid target');
  const t = target.trim();
  if (isUrl(t)) {
    if (!/^(https?|rtsp|rtsps|rtmp|rtmps|smb|mms|mmsh):\/\//i.test(t)) throw new Error('Unsupported URL scheme');
    return t;
  }
  if (!/^[a-z]:[\\/]/i.test(t) && /^[a-z][a-z0-9+.-]*:/i.test(t)) throw new Error('Unsupported URL scheme');
  const abs = path.resolve(t);
  let st;
  try { st = fs.statSync(abs); } catch { throw new Error('File not found: ' + t); }
  if (!st.isFile()) throw new Error('File not found: ' + t);
  return abs;
}

export async function probeTarget(target, { ffprobe = resolveFfprobe(), timeoutMs, headers = null } = {}) {
  const abs = validateTarget(target);
  const ms = timeoutMs ?? (isUrl(abs) ? 30000 : 20000);
  const r = await runCapture(ffprobe, probeArgs(abs, isUrl(abs) ? headers : null), { timeoutMs: ms, maxBytes: 4 * 1024 * 1024 });
  if (r.timedOut) throw new Error('Probe timed out');
  if (r.code !== 0) {
    const msg = r.stderr.replace(/^\[[^\]]+\]\s*/gm, '').trim().split(/\r?\n/).slice(-3).join(' ');
    throw new Error('Could not read media: ' + (msg || `ffprobe exited with ${r.code}`));
  }
  let json;
  try { json = JSON.parse(r.stdout.toString('utf8')); } catch { throw new Error('Could not parse media info'); }
  const info = normalizeProbe(json, abs);
  if (!info.video.length && !info.audio.length) throw new Error('No playable video or audio stream found');
  return info;
}

// ---------- Speech-to-text tooling (optional, on demand) ----------

export function asrPaths(userDataDir) {
  const dir = path.join(userDataDir, 'tools', 'whisper');
  const pick = () => {
    for (const n of ['whisper-cli.exe', 'whisper.exe']) {
      const p = path.join(dir, n);
      if (fs.existsSync(p) && fs.statSync(p).size > 100000) return p;
    }
    return null;
  };
  return {
    dir,
    exe: pick(),
    model: fs.existsSync(path.join(dir, WHISPER_MODEL_FILE)) ? path.join(dir, WHISPER_MODEL_FILE) : null,
    get exePath() { return pick(); },
  };
}

export function asrStatus(userDataDir) {
  const p = asrPaths(userDataDir);
  const exe = p.exePath;
  const model = p.model;
  const exeOk = !!exe, modelOk = !!model && fs.statSync(model).size >= WHISPER_MIN.model;
  return { ready: exeOk && modelOk, exeOk, modelOk, exe: exe || null, model: model || null, dir: p.dir, modelName: WHISPER_MODEL_FILE, release: WHISPER_RELEASE };
}

// Detect a working hardware H.264 encoder by actually initialising one frame on the GPU.
// Listing in `-encoders` proves nothing — nvenc/qsv/amf need the vendor runtime + GPU.
const HW_CANDIDATES = [
  { enc: 'h264_nvenc', args: ['-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-b:v', '0'] },
  { enc: 'h264_qsv', args: ['-global_quality', '23'] },
  { enc: 'h264_amf', args: ['-quality', 'balanced', '-rc', 'cqp', '-qp_i', '23', '-qp_p', '23'] },
];
let hwCache = null;
export async function hwEncode(ffmpegBin = resolveFfmpeg()) {
  if (hwCache !== null) return hwCache;
  hwCache = null;
  for (const { enc, args } of HW_CANDIDATES) {
    const r = await runCapture(ffmpegBin,
      ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:r=30:d=0.3',
        '-frames:v', '6', '-c:v', enc, ...args, '-f', 'null', '-'],
      { timeoutMs: 15000, maxBytes: 64 * 1024 }).catch(() => null);
    if (r && r.code === 0) { hwCache = { encoder: enc, args }; break; }
  }
  return hwCache;
}

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

export async function downloadFile(url, dest, { onProgress, signal, minBytes = 0 } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + '.part';
  const res = await fetch(url, { redirect: 'follow', signal });
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${stripUserinfo(url)}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const chunks = [];
  let received = 0;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const fd = fs.openSync(part, 'w');
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        fs.writeSync(fd, Buffer.from(value));
        received += value.length;
        if (onProgress) onProgress({ received, total });
        if (signal?.aborted) throw new Error('Cancelled');
      }
    } finally { fs.closeSync(fd); }
  } else {
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(part, buf);
    received = buf.length;
  }
  if (received < minBytes) { fs.rmSync(part, { force: true }); throw new Error(`Download incomplete (${received} bytes)`); }
  fs.renameSync(part, dest);
  return received;
}

let asrDownloadPromise = null;
export async function ensureAsr(userDataDir, onProgress) {
  if (asrStatus(userDataDir).ready) return asrStatus(userDataDir);
  if (asrDownloadPromise) return asrDownloadPromise;
  asrDownloadPromise = (async () => {
    const dir = path.join(userDataDir, 'tools', 'whisper');
    fs.mkdirSync(dir, { recursive: true });
    const report = (o) => { try { onProgress && onProgress(o); } catch {} };
    if (!asrStatus(userDataDir).exeOk) {
      report({ stage: 'binary', received: 0, total: 0 });
      const zipPath = path.join(dir, 'whisper-bin-x64.zip');
      await downloadFile(WHISPER_ZIP_URL, zipPath, {
        minBytes: WHISPER_MIN.zip,
        onProgress: (p) => report({ stage: 'binary', ...p }),
      });
      const zip = new AdmZip(zipPath);
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        const base = path.basename(entry.entryName);
        if (!base || base.startsWith('.')) continue;
        fs.writeFileSync(path.join(dir, base), entry.getData());
      }
      fs.rmSync(zipPath, { force: true });
      if (!asrStatus(userDataDir).exeOk) throw new Error('Speech tool download did not contain whisper-cli.exe');
    }
    if (!asrStatus(userDataDir).modelOk) {
      report({ stage: 'model', received: 0, total: 0 });
      const modelPath = path.join(dir, WHISPER_MODEL_FILE);
      const part = modelPath + '.fetching';
      await downloadFile(WHISPER_MODEL_URL, part, { minBytes: WHISPER_MIN.model, onProgress: (p) => report({ stage: 'model', ...p }) });
      if (WHISPER_SHA.model) {
        const h = await sha256File(part);
        if (h !== WHISPER_SHA.model) { fs.rmSync(part, { force: true }); throw new Error('Speech model failed integrity check'); }
      }
      fs.renameSync(part, modelPath);
    }
    report({ stage: 'done' });
    return asrStatus(userDataDir);
  })();
  try { return await asrDownloadPromise; }
  finally { asrDownloadPromise = null; }
}
