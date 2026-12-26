// Builds public/assets/icons.svg from @phosphor-icons/core SVGs (MIT).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'node_modules', '@phosphor-icons', 'core', 'assets');
const out = path.join(root, 'public', 'assets', 'icons.svg');
fs.mkdirSync(path.dirname(out), { recursive: true });

const ICONS = [
  'play', 'pause', 'skip-back', 'skip-forward', 'rewind', 'fast-forward', 'speaker-high', 'speaker-low', 'speaker-slash', 'speaker-x',
  'repeat', 'repeat-once', 'shuffle', 'list-bullets', 'queue', 'subtitles', 'closed-captioning', 'picture-in-picture',
  'arrows-out', 'arrows-in', 'push-pin', 'gear-six', 'bookmark-simple', 'info', 'film-strip', 'music-notes', 'x',
  'caret-down', 'caret-up', 'caret-left', 'caret-right', 'caret-double-left', 'caret-double-right', 'magnifying-glass',
  'plus', 'minus', 'trash', 'folder-open', 'folder-simple', 'file', 'upload-simple', 'check', 'clock', 'sun', 'moon', 'monitor',
  'copy', 'camera', 'arrows-clockwise', 'flip-horizontal', 'crop', 'sliders-horizontal', 'text-aa', 'microphone', 'download-simple',
  'warning-circle', 'warning', 'play-circle', 'pause-circle', 'arrow-left', 'arrow-up', 'arrow-down', 'arrow-square-out',
  'dots-three', 'dots-three-vertical', 'monitor-play', 'waveform', 'keyboard', 'palette', 'list-checks', 'link', 'globe', 'eye',
  'check-circle', 'scan', 'image', 'hourglass', 'timer', 'film-slate', 'cards', 'pencil-simple', 'speaker-none', 'monitor-arrow-up',
  'stack', 'bookmark', 'circle', 'record', 'frame-corners', 'skip-back', 'skip-forward', 'list', 'arrows-left-right',
];
const FILL = ['play', 'pause', 'bookmark-simple', 'push-pin', 'speaker-high', 'closed-captioning', 'subtitles', 'gear-six', 'film-strip',
  'music-notes', 'check-circle', 'warning-circle', 'info', 'x', 'check', 'folder-simple', 'clock', 'play-circle', 'pause-circle', 'bookmark', 'star'];

const read = (dir, name) => {
  const p = path.join(src, dir, name + '.svg');
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
};
const inner = (svg) => (svg.match(/<svg[^>]*>([\s\S]*)<\/svg>/) || [])[1].replace(/\s*\n\s*/g, '').trim();

const symbols = [];
const missing = [];
const seen = new Set();
for (const name of ICONS) {
  if (seen.has(name)) continue;
  seen.add(name);
  const svg = read('regular', name);
  if (!svg) { missing.push(name); continue; }
  symbols.push(`<symbol id="i-${name}" viewBox="0 0 256 256" fill="currentColor">${inner(svg)}</symbol>`);
}
for (const name of FILL) {
  const svg = read('fill', name + '-fill');
  if (!svg) continue;
  symbols.push(`<symbol id="i-${name}-fill" viewBox="0 0 256 256" fill="currentColor">${inner(svg)}</symbol>`);
}
fs.writeFileSync(out, `<svg xmlns="http://www.w3.org/2000/svg" style="display:none">${symbols.join('')}</svg>\n`);
console.log(`icons: ${symbols.length} symbols -> ${out}${missing.length ? ' (missing: ' + missing.join(', ') + ')' : ''}`);
