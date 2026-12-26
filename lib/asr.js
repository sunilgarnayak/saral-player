// Offline speech-to-subtitles using whisper.cpp (downloaded on demand).
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { extractWavArgs } from './ffargs.js';
import { asrStatus } from './tools.js';

function wavToWhisperCli({ ffmpeg, target, wavPath, timeoutMs = 30 * 60 * 1000 }) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(ffmpeg, extractWavArgs(target, wavPath), { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); }
    catch (e) { reject(e); return; }
    let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.stderr.on('data', (d) => { err = (err + d.toString('utf8')).slice(-4000); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && fs.existsSync(wavPath)) resolve();
      else reject(new Error('Could not extract audio: ' + (err.trim().split(/\r?\n/).pop() || code)));
    });
  });
}

export async function transcribe({ userDataDir, target, outBase, ffmpeg, onProgress, signal }) {
  const st = asrStatus(userDataDir);
  if (!st.ready) throw Object.assign(new Error('Speech tool is not downloaded yet'), { code: 'ASR_NOT_READY' });
  const tmpDir = path.join(userDataDir, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  if (!outBase) outBase = path.join(tmpDir, 'asr-' + crypto.randomBytes(6).toString('hex'));
  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  const wavPath = path.join(tmpDir, 'asr-' + crypto.randomBytes(6).toString('hex') + '.wav');
  onProgress?.({ stage: 'extract', percent: 0 });
  await wavToWhisperCli({ ffmpeg, target, wavPath });
  const srtPath = outBase + '.srt';
  try {
    await new Promise((resolve, reject) => {
      const args = ['-m', st.model, '-f', wavPath, '-l', 'auto', '-osrt', '-of', outBase, '-np', '-pp'];
      let child;
      try { child = spawn(st.exe, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); }
      catch (e) { reject(e); return; }
      let err = '';
      let lastPercent = 0;
      const onAbort = () => { try { child.kill(); } catch {} reject(new Error('Cancelled')); };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
      child.stderr.on('data', (d) => {
        const s = d.toString('utf8');
        err = (err + s).slice(-6000);
        for (const m of s.matchAll(/progress\s*=\s*(\d+)%/g)) {
          lastPercent = Number(m[1]);
          onProgress?.({ stage: 'transcribe', percent: lastPercent });
        }
      });
      child.on('error', (e) => { signal?.removeEventListener('abort', onAbort); reject(new Error('Could not start speech tool: ' + e.message)); });
      child.on('close', (code) => {
        signal?.removeEventListener('abort', onAbort);
        if (code === 0 && fs.existsSync(srtPath)) resolve();
        else reject(new Error('Transcription failed: ' + (err.trim().split(/\r?\n/).slice(-2).join(' ') || 'exit ' + code)));
      });
    });
    onProgress?.({ stage: 'done', percent: 100 });
    return { srtPath };
  } finally {
    fs.rmSync(wavPath, { force: true });
  }
}
