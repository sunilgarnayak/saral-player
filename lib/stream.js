// FFmpeg fMP4 stream sessions for remux/transcode playback. One active session.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { buildPlayArgs } from './ffargs.js';

export function createStreamManager({ ffmpeg }) {
  const sessions = new Map();
  let activeSid = null;

  function kill(sid) {
    const s = sessions.get(sid);
    if (!s) return false;
    clearTimeout(s.attachTimer);
    if (s.proc && !s.exited) {
      if (s.status !== 'error') s.status = 'killed';
      try { s.proc.kill(); } catch {}
    }
    if (s.res && !s.res.writableEnded) { try { s.res.destroy(); } catch {} }
    if (activeSid === sid) activeSid = null;
    return true;
  }

  function killAll() { for (const sid of [...sessions.keys()]) kill(sid); }

  function play(opts) {
    if (opts.mode !== 'remux' && opts.mode !== 'transcode') throw new Error('Invalid stream mode');
    killAll();
    const sid = crypto.randomBytes(9).toString('hex');
    const args = buildPlayArgs(opts);
    const session = {
      sid, args, status: 'pending', stderr: '', res: null, proc: null, exited: false,
      mode: opts.mode, baseTime: Math.max(0, Number(opts.start) || 0), createdAt: Date.now(),
    };
    sessions.set(sid, session);
    activeSid = sid;
    // Sessions that are never attached are cleaned up after 60 s.
    session.attachTimer = setTimeout(() => { if (session.status === 'pending') kill(sid); }, 60000);
    if (session.attachTimer.unref) session.attachTimer.unref();
    return { sid, mode: opts.mode, baseTime: session.baseTime };
  }

  function attach(sid, req, res) {
    const s = sessions.get(sid);
    if (!s) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Session not found'); return; }
    if (s.proc) { res.writeHead(409, { 'content-type': 'text/plain' }); res.end('Session already attached'); return; }
    clearTimeout(s.attachTimer);
    s.res = res;
    s.status = 'starting';
    let proc;
    try {
      proc = spawn(ffmpeg, s.args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      s.status = 'error'; s.exited = true; s.stderr = String(e.message || e);
      res.writeHead(500, { 'content-type': 'text/plain' }); res.end('ffmpeg failed to start'); return;
    }
    s.proc = proc;
    let headersSent = false;
    proc.stdout.on('data', (chunk) => {
      if (s.status === 'killed') return;
      if (!headersSent) {
        headersSent = true;
        s.status = 'streaming';
        res.writeHead(200, { 'content-type': 'video/mp4', 'cache-control': 'no-store' });
      }
      if (!res.write(chunk)) proc.stdout.pause();
    });
    res.on('drain', () => { if (proc.stdout && !proc.stdout.destroyed) proc.stdout.resume(); });
    proc.stderr.on('data', (d) => { s.stderr = (s.stderr + d.toString('utf8')).slice(-4000); });
    proc.on('error', (e) => {
      s.stderr = (s.stderr + '\n' + (e.message || e)).slice(-4000);
      if (s.status !== 'killed') s.status = 'error';
      s.exited = true;
      if (!res.writableEnded) {
        if (!headersSent) { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('ffmpeg unavailable'); }
        else res.end();
      }
    });
    proc.on('close', (code) => {
      s.exited = true;
      if (s.status !== 'killed') s.status = code === 0 || s.status === 'ended' ? 'ended' : 'error';
      if (!res.writableEnded) {
        if (!headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end((s.stderr || 'Stream failed').trim()); }
        else res.end();
      }
      if (activeSid === sid) activeSid = null;
    });
    res.on('close', () => {
      if (s.proc && !s.exited) {
        if (s.status === 'starting' || s.status === 'streaming') s.status = 'ended';
        try { s.proc.kill(); } catch {}
      }
    });
  }

  function status(sid) {
    const s = sessions.get(sid);
    if (!s) return { status: 'unknown', stderr: '' };
    return { status: s.status, stderr: s.stderr, mode: s.mode, baseTime: s.baseTime };
  }

  function dispose(sid) {
    const s = sessions.get(sid);
    if (!s) return false;
    if (!s.exited) return false;
    sessions.delete(sid);
    return true;
  }

  return { play, attach, kill, killAll, status, dispose, _sessions: sessions };
}
