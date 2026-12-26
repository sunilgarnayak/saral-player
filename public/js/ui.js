// Tiny DOM + formatting helpers for the renderer.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function icon(name, cls = '') {
  return `<svg class="icon ${cls}" aria-hidden="true"><use href="/assets/icons.svg#i-${name}"></use></svg>`;
}

export function formatTime(sec) {
  if (!Number.isFinite(sec)) return '--:--';
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function formatBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let x = v;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i++; }
  return `${x >= 100 || i === 0 ? Math.round(x) : x.toFixed(1)} ${units[i]}`;
}

export function formatRate(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return '';
  if (bps >= 1e6) return (bps / 1e6).toFixed(1) + ' Mbps';
  return Math.round(bps / 1000) + ' kbps';
}

export function titleFromPath(target) {
  if (!target) return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) {
    try {
      const u = new URL(target.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]*@/i, '$1'));
      const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
      return last ? `${u.hostname}/${last}` : u.hostname;
    } catch { return target; }
  }
  const base = target.split(/[\\/]/).pop() || target;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

export function isAudioExt(target) {
  return /\.(mp3|m4a|aac|flac|wav|ogg|oga|opus|wma|mka)$/i.test(String(target || ''));
}

export function isUrl(target) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(String(target || ''));
}

export function toast(msg, kind = 'info', ms = 3200, action = null) {
  const host = $('#toasts');
  if (!host) return;
  while (host.children.length >= 3) host.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  const glyph = kind === 'error' ? 'warning-circle' : kind === 'success' ? 'check-circle' : '';
  el.innerHTML = (glyph ? icon(glyph) : '') + `<span>${esc(msg)}</span>`;
  host.appendChild(el);
  const dismiss = () => {
    if (el.classList.contains('out')) return;
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  };
  let timer = 0;
  if (action && action.label) {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'toast-action'; btn.textContent = action.label;
    btn.addEventListener('click', () => {
      clearTimeout(timer);
      try { if (typeof action.onClick === 'function') action.onClick(); } finally { dismiss(); }
    });
    el.appendChild(btn);
  }
  timer = setTimeout(dismiss, ms);
}

// Restrict Tab focus to a container; returns a release function.
export function trapFocus(container, { initial = null } = {}) {
  const previous = document.activeElement;
  const selector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const focusables = () => $$(selector, container).filter((el) => el.offsetParent !== null || el === document.activeElement);
  const onKey = (e) => {
    if (e.key !== 'Tab') return;
    const list = focusables();
    if (!list.length) { e.preventDefault(); return; }
    const first = list[0];
    const last = list[list.length - 1];
    if (e.shiftKey && (document.activeElement === first || !container.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !container.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
  };
  container.addEventListener('keydown', onKey);
  const target = initial || focusables()[0] || container;
  if (target && target.focus) target.focus();
  return () => {
    container.removeEventListener('keydown', onKey);
    if (previous && previous.focus && document.contains(previous)) { try { previous.focus(); } catch {} }
  };
}

export function debounce(fn, ms = 200) {
  let t = 0;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
