// Token-guarded local HTTP server: static renderer + JSON API + media/thumb/stream.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.webp': 'image/webp',
};

// img-src allows https: only for Live TV channel logos loaded from their remote hosts.
const CSP = "default-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; "
  + "script-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

const SESSION_COOKIE = 'saral_t';

export function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m) return { invalid: true };
  const [, a, b] = m;
  if (a === '' && b === '') return { invalid: true };
  if (a === '') {
    const n = Number(b);
    if (!Number.isFinite(n) || n <= 0) return { invalid: true };
    const start = Math.max(0, size - n);
    return { start, end: size - 1 };
  }
  const start = Number(a);
  const end = b === '' ? size - 1 : Math.min(Number(b), size - 1);
  if (!Number.isFinite(start) || start >= size || end < start) return { invalid: true };
  return { start, end };
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': body.length });
  res.end(body);
}

function readBody(req, limit = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let len = 0;
    req.on('data', (d) => {
      len += d.length;
      if (len > limit) { reject(new Error('Request too large')); req.destroy(); return; }
      chunks.push(d);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(v && typeof v === 'object' ? v : {});
      } catch { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function createAppServer({ rootDir, token, handlers = {}, streamManager = null, tokenFromQuery = true }) {
  const root = path.resolve(rootDir);
  const handler = (name) => handlers[name] || (async () => { throw Object.assign(new Error('Unknown action: ' + name), { status: 404 }); });

  function checkToken(req, url, allowCookie = false) {
    const q = tokenFromQuery ? url.searchParams.get('t') : null;
    if (q && q === token) return true;
    const h = req.headers['x-saral-token'];
    if (h && h === token) return true;
    if (allowCookie && parseCookies(req)[SESSION_COOKIE] === token) return true;
    return false;
  }

  async function serveStatic(req, res, pathname) {
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { res.writeHead(400); res.end('Bad path'); return; }
    if (rel === '/' || rel === '') rel = '/index.html';
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(root, '.' + rel);
    if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403); res.end('Forbidden'); return; }
    let st;
    try { st = fs.statSync(file); } catch { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return; }
    if (!st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(file).toLowerCase();
    const headers = {
      'content-type': MIME[ext] || 'application/octet-stream',
      'content-length': st.size,
      'cache-control': ext === '.html' ? 'no-store' : 'no-cache',
      'x-content-type-options': 'nosniff',
    };
    if (ext === '.html') {
      headers['content-security-policy'] = CSP;
      headers['set-cookie'] = `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict`;
    }
    if (req.method === 'HEAD') { res.writeHead(200, headers); res.end(); return; }
    res.writeHead(200, headers);
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }

  async function serveMedia(req, res, url) {
    if (!checkToken(req, url)) { res.writeHead(403); res.end('Forbidden'); return; }
    const enc = url.searchParams.get('p') || '';
    let target;
    try { target = Buffer.from(enc, 'base64url').toString('utf8'); } catch { res.writeHead(400); res.end('Bad path'); return; }
    let st;
    try { st = fs.statSync(target); } catch { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('File not found'); return; }
    if (!st.isFile()) { res.writeHead(404); res.end('File not found'); return; }
    const ext = path.extname(target).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const size = st.size;
    const range = parseRange(req.headers.range, size);
    if (range && range.invalid) {
      res.writeHead(416, { 'content-range': `bytes */${size}` });
      res.end();
      return;
    }
    const start = range ? range.start : 0;
    const end = range ? range.end : size - 1;
    const headers = {
      'content-type': type, 'accept-ranges': 'bytes', 'content-length': end - start + 1,
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    };
    if (range) headers['content-range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = fs.createReadStream(target, { start, end });
    stream.on('error', () => { if (!res.writableEnded) res.destroy(); });
    stream.pipe(res);
  }

  async function serveThumb(req, res, url) {
    if (!checkToken(req, url)) { res.writeHead(403); res.end('Forbidden'); return; }
    const enc = url.searchParams.get('p') || '';
    const at = Number(url.searchParams.get('at')) || 0;
    const w = Number(url.searchParams.get('w')) || 320;
    const target = Buffer.from(enc, 'base64url').toString('utf8');
    try {
      const r = await handler('thumb.get')({ target, at, width: w });
      res.writeHead(200, {
        'content-type': 'image/jpeg', 'content-length': r.buffer.length,
        'cache-control': 'private, max-age=86400', 'x-saral-cache': r.cached ? 'hit' : 'miss',
      });
      res.end(r.buffer);
    } catch (e) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end(String(e.message || 'No thumbnail'));
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (pathname === '/media') return await serveMedia(req, res, url);
        if (pathname === '/thumb') return await serveThumb(req, res, url);
        if (pathname.startsWith('/stream/')) {
          if (!checkToken(req, url)) { res.writeHead(403); res.end('Forbidden'); return; }
          const sid = pathname.slice('/stream/'.length);
          if (streamManager) { streamManager.attach(sid, req, res); return; }
          res.writeHead(404); res.end('No stream'); return;
        }
        return await serveStatic(req, res, pathname);
      }
      if (req.method === 'POST' && pathname.startsWith('/api/')) {
        const origin = req.headers.origin;
        if (origin && origin !== `http://127.0.0.1:${server.address().port}`) {
          return sendJson(res, 403, { error: 'Bad origin' });
        }
        if (!checkToken(req, url, true)) return sendJson(res, 403, { error: 'Forbidden' });
        const action = pathname.slice('/api/'.length);
        let body;
        try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: e.message }); }
        try {
          const result = await handler(action)(body, { req, res });
          if (res.writableEnded) return;
          return sendJson(res, 200, result ?? { ok: true });
        } catch (e) {
          const status = e.status || 400;
          return sendJson(res, status, { error: e.message || String(e) });
        }
      }
      res.writeHead(405, { 'content-type': 'text/plain' });
      res.end('Method not allowed');
    } catch (e) {
      if (!res.headersSent) sendJson(res, 500, { error: e.message || String(e) });
      else if (!res.writableEnded) res.end();
    }
  });

  return {
    server,
    token,
    async listen(port = 0, host = '127.0.0.1') {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.off('error', reject); resolve(); });
      });
      return server.address().port;
    },
    async close() {
      if (streamManager) streamManager.killAll();
      await new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
    },
  };
}
