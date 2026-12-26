// Frame thumbnails and EBU R128 loudness measurement through ffmpeg.
import { spawn } from 'node:child_process';
import { thumbArgs, loudnessArgs } from './ffargs.js';

function collect(bin, args, { timeoutMs = 30000, maxBytes = 6 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { reject(e); return; }
    const out = [];
    let len = 0;
    let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on('data', (d) => { if (len < maxBytes) { out.push(d); len += d.length; } });
    child.stderr.on('data', (d) => { err = (err + d.toString('utf8')).slice(-6000); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(err.trim().split(/\r?\n/).slice(-2).join(' ') || `ffmpeg exited ${code}`));
      else resolve({ out: Buffer.concat(out), err });
    });
  });
}

export function parseLoudness(stderr) {
  const matches = [...String(stderr).matchAll(/I:\s+(-?\d+(?:\.\d+)?)\s+LUFS/g)];
  if (!matches.length) return null;
  const v = Number(matches[matches.length - 1][1]);
  return Number.isFinite(v) ? v : null;
}

export function createAudioTools({ ffmpeg, thumbsDir, fs, path, crypto }) {
  return {
    async thumbnail(target, at = 0, width = 320) {
      const r = await collect(ffmpeg, thumbArgs(target, at, width), { timeoutMs: 25000 });
      return r.out;
    },
    async loudness(target, audioRel = 0) {
      const r = await collect(ffmpeg, loudnessArgs(target, audioRel), { timeoutMs: 10 * 60 * 1000, maxBytes: 1024 });
      const lufs = parseLoudness(r.err + '\n' + r.out.toString('utf8'));
      if (lufs === null) throw new Error('Could not measure loudness');
      return lufs;
    },
  };
}
