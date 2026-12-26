// Subtitle parsing (SRT, WebVTT, ASS/SSA) and cue lookup. Pure, no fs.
import path from 'node:path';

const SUB_EXTS = ['.srt', '.vtt', '.ass', '.ssa'];

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&amp;/gi, '&');
}

function cleanCueText(text, kind) {
  let t = text;
  if (kind === 'ass') {
    t = t.replace(/\{[^}]*\}/g, '');
    t = t.replace(/\\N/g, '\n').replace(/\\n/g, '\n').replace(/\\h/g, ' ');
  } else {
    t = t.replace(/<br\s*\/?>/gi, '\n');
    t = t.replace(/<[^>]+>/g, '');
    t = decodeEntities(t);
  }
  return t.split('\n').map((l) => l.replace(/\s+$/g, '')).join('\n').replace(/^\n+|\n+$/g, '').trim();
}

function parseClock(str) {
  const m = String(str).trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (!m) return NaN;
  const h = m[1] ? Number(m[1]) : 0;
  const ms = m[4] ? Number(m[4].padEnd(3, '0')) / 1000 : 0;
  return h * 3600 + Number(m[2]) * 60 + Number(m[3]) + ms;
}

function parseSrtOrVtt(text, kind) {
  const cues = [];
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) { i++; continue; }
    if (kind === 'vtt' && /^WEBVTT/i.test(line)) { i++; continue; }
    if (kind === 'vtt' && /^(NOTE|STYLE|REGION)\b/i.test(line)) {
      while (i < lines.length && lines[i].trim() !== '') i++;
      continue;
    }
    const timing = line.match(/^(\S+)\s*-->\s*(\S+)/);
    if (timing) {
      const start = parseClock(timing[1]);
      const end = parseClock(timing[2]);
      i++;
      const body = [];
      while (i < lines.length && lines[i].trim() !== '') { body.push(lines[i]); i++; }
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        cues.push({ start, end, text: cleanCueText(body.join('\n'), kind) });
      }
      continue;
    }
    // Plain SRT cue line without the arrow (e.g. bare index line): skip it.
    i++;
  }
  return cues.sort((a, b) => a.start - b.start);
}

function parseAss(text) {
  const cues = [];
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  let inEvents = false;
  let format = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^\[.*\]$/.test(line)) { inEvents = /^\[events\]$/i.test(line); continue; }
    if (!inEvents) continue;
    if (/^format:/i.test(line)) { format = line.slice(7).split(',').map((s) => s.trim().toLowerCase()); continue; }
    if (!/^dialogue:/i.test(line)) continue;
    const fields = line.slice(9).split(',');
    const n = format ? format.length : 10;
    const head = fields.slice(0, n - 1).map((s) => s.trim());
    const textPart = fields.slice(n - 1).join(',');
    const get = (name, fallbackIdx) => {
      const idx = format ? format.indexOf(name) : fallbackIdx;
      return idx >= 0 ? head[idx] : head[fallbackIdx];
    };
    const start = parseClock(get('start', 1));
    const end = parseClock(get('end', 2));
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      const text = cleanCueText(textPart, 'ass');
      if (text) cues.push({ start, end, text });
    }
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function parseSubtitle(text, ext = '') {
  const e = String(ext).replace(/^\./, '').toLowerCase();
  const src = String(text ?? '');
  let cues;
  if (e === 'ass' || e === 'ssa') cues = parseAss(src);
  else if (e === 'vtt') cues = parseSrtOrVtt(src, 'vtt');
  else cues = parseSrtOrVtt(src, 'srt');
  return { cues };
}

function pad(n, w = 2) { return String(n).padStart(w, '0'); }
function srtTime(t) {
  const msTotal = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(msTotal / 3600000);
  const m = Math.floor((msTotal % 3600000) / 60000);
  const s = Math.floor((msTotal % 60000) / 1000);
  const ms = msTotal % 1000;
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

export function toSrt(cues) {
  return (cues || []).map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join('\n');
}

// Active cues at logical time t for a track whose cues are delayed by `offset` seconds.
export function cueAt(cues, t, offset = 0) {
  if (!cues || !cues.length) return [];
  const x = t - offset;
  const out = [];
  for (const c of cues) {
    if (c.start <= x && x < c.end) out.push(c);
    else if (c.start > x && out.length) break;
  }
  return out;
}

// Given the video's basename stem and a directory listing, pick sidecar subtitle files.
export function matchSidecars(stem, files) {
  const s = String(stem).toLowerCase();
  const out = [];
  for (const f of files || []) {
    const ext = path.extname(f).toLowerCase();
    if (!SUB_EXTS.includes(ext)) continue;
    const base = path.basename(f, path.extname(f)).toLowerCase();
    if (base === s || base.startsWith(s + '.') || base.startsWith(s + '_') || base.startsWith(s + ' - ')) out.push(f);
  }
  const rank = (f) => {
    const base = path.basename(f, path.extname(f)).toLowerCase();
    if (base === s) return 0;
    const tag = langFromFilename(path.basename(f), stem).toLowerCase();
    return /^(en|eng|english)$/.test(tag) ? 1 : 2;
  };
  return out.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function langFromFilename(file, stem) {
  const base = path.basename(file, path.extname(file));
  if (!stem) return '';
  const rest = base.slice(Math.min(base.length, stem.length));
  const tag = rest.replace(/^[._\-\s]+/, '').trim();
  return tag.length <= 3 ? tag.toUpperCase() : tag;
}
