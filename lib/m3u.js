// M3U read/write (EXTM3U with EXTINF titles).
export function toM3u(items) {
  const lines = ['#EXTM3U'];
  for (const it of items || []) {
    const target = typeof it === 'string' ? it : it.path;
    const title = typeof it === 'string' ? '' : (it.title || '');
    lines.push(`#EXTINF:-1,${String(title).replace(/[\r\n]+/g, ' ')}`);
    lines.push(target);
  }
  return lines.join('\n') + '\n';
}

export function parseM3u(text) {
  const out = [];
  for (const raw of String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    out.push(line);
  }
  return out;
}
