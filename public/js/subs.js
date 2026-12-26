// Dual-track subtitle overlay renderer (custom DOM, no native ::cue).
const lookup = (cues, t, offset) => {
  if (!cues || !cues.length) return [];
  const x = t - offset;
  const out = [];
  for (const c of cues) {
    if (c.start > x) break;
    if (x < c.end) out.push(c);
  }
  return out;
};

export class SubsRenderer {
  constructor({ primaryEl, secondaryEl, overlayEl }) {
    this.overlay = overlayEl;
    this.slots = {
      primary: { el: primaryEl, track: null, offset: 0, last: null },
      secondary: { el: secondaryEl, track: null, offset: 0, last: null },
    };
  }

  setTrack(slot, track) {
    const s = this.slots[slot];
    if (!s) return;
    s.track = track || null;
    s.last = null;
    if (!track) { s.el.textContent = ''; s.el.hidden = true; }
    else s.el.hidden = false;
  }

  setOffset(slot, offset) {
    const s = this.slots[slot];
    if (s) s.offset = Number(offset) || 0;
  }

  hasCues(slot) { return !!(this.slots[slot].track && this.slots[slot].track.cues?.length); }

  applyStyle(style = {}) {
    const o = this.overlay.style;
    o.setProperty('--sub-family', style.family || 'Inter');
    o.setProperty('--sub-font', style.family === 'Serif' ? 'Georgia, "Times New Roman", serif'
      : style.family === 'Mono' ? 'var(--font-mono)'
        : style.family === 'Rounded' ? '"Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif' : 'var(--font)');
    o.setProperty('--sub-size', String(style.size ?? 100));
    o.setProperty('--sub-color', style.color || '#FFFFFF');
    o.setProperty('--sub-bg', String(style.bgOpacity ?? 0.55));
    o.setProperty('--sub-outline', String(style.outline ?? 1));
    o.setProperty('--sub-position', String(style.position ?? 12));
  }

  render(t) {
    for (const key of ['primary', 'secondary']) {
      const s = this.slots[key];
      if (!s.track || !s.track.cues) {
        if (s.last !== '') { s.el.textContent = ''; s.last = ''; }
        continue;
      }
      const active = lookup(s.track.cues, t, s.offset);
      const text = active.map((c) => c.text).join('\n');
      if (text !== s.last) {
        s.last = text;
        s.el.textContent = text;
        s.el.hidden = !text;
      }
    }
  }
}
