// Playback controller: probe → direct / remux / transcode sessions, seek, tracks, A-B loop.
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function mediaErrorText(err) {
  switch (err && err.code) {
    case 1: return 'Playback was aborted.';
    case 2: return 'A network error interrupted playback.';
    case 3: return 'The video could not be decoded.';
    case 4: return 'This format could not be played by the player engine.';
    default: return 'The video could not be played.';
  }
}

export class Player {
  constructor({ video, dsp, call, hooks = {} }) {
    this.v = video;
    this.dsp = dsp;
    this.call = call;
    this.hooks = hooks;
    this._opSeq = 0;
    this.gen = 0;
    this.target = null;
    this.info = null;
    this.decision = null;
    this.session = null;
    this.mode = 'direct';
    this.baseTime = 0;
    this.audioIndex = 0;
    this.speed = 1;
    this.wantPlay = false;
    this.loading = false;
    this.ab = { a: null, b: null };
    this.headers = null;
    this.hw = true;
    this.forceTranscode = false;
    this._abSeeking = false;
    this._hevc = null;
    this.sidecars = [];
    this._wire();
  }

  get duration() {
    const d = this.info && this.info.duration;
    return Number.isFinite(d) && d > 0 ? d : Infinity;
  }
  get live() { return !Number.isFinite(this.duration) || this.duration <= 0; }
  get paused() { return this.v.paused; }
  get ended() { return this.v.ended; }

  time() {
    const raw = (Number.isFinite(this.v.currentTime) ? this.v.currentTime : 0) + (this.baseTime || 0);
    return Math.max(0, Number.isFinite(this.duration) ? Math.min(this.duration, raw) : raw);
  }

  hevcOk() {
    if (this._hevc === null) {
      try {
        this._hevc = this.v.canPlayType('video/mp4; codecs="hvc1"') !== '' || this.v.canPlayType('video/mp4; codecs="hev1"') !== '';
      } catch { this._hevc = false; }
    }
    return this._hevc;
  }

  _wire() {
    const v = this.v;
    v.preservesPitch = true;
    v.addEventListener('play', () => { this.wantPlay = true; this.hooks.state?.(this.paused ? 'paused' : 'playing'); });
    v.addEventListener('pause', () => {
      if (this.loading) return;
      this.wantPlay = false;
      this.hooks.state?.('paused');
    });
    v.addEventListener('playing', () => { this.loading = false; this.hooks.buffering?.(false); this.hooks.state?.('playing'); });
    v.addEventListener('waiting', () => { if (!this.loading) this.hooks.buffering?.(true); });
    v.addEventListener('canplay', () => { this.hooks.buffering?.(false); });
    v.addEventListener('timeupdate', () => {
      const t = this.time();
      this._enforceAb(t);
      this.hooks.time?.(t, this.v.buffered);
    });
    v.addEventListener('progress', () => this.hooks.time?.(this.time(), this.v.buffered));
    v.addEventListener('durationchange', () => this.hooks.time?.(this.time(), this.v.buffered));
    v.addEventListener('ended', () => { this.wantPlay = false; this.hooks.state?.('paused'); this.hooks.ended?.(); });
    v.addEventListener('error', () => {
      if (this.loading || !this.v.currentSrc || !this.v.error) return;
      this._reportError(mediaErrorText(this.v.error));
    });
    v.addEventListener('enterpictureinpicture', () => this.hooks.state?.('pip'));
    v.addEventListener('leavepictureinpicture', () => this.hooks.state?.('playing'));
  }

  async _reportError(message) {
    let detail = '';
    const sid = this.session && this.session.sid;
    if (sid) {
      try {
        const st = await this.call('stream-status', { sid });
        detail = (st && st.stderr ? st.stderr : '').trim();
      } catch {}
    }
    this.hooks.error?.(message, detail);
  }

  _enforceAb(t) {
    const { a, b } = this.ab;
    if (a == null || b == null || b <= a || this._abSeeking) return;
    if (t >= b - 0.01) {
      this._abSeeking = true;
      // Seek() resolves after baseTime/currentTime are back at A, so clearing the guard then is safe.
      Promise.resolve(this.seek(a)).catch(() => {}).finally(() => { this._abSeeking = false; });
    }
  }

  _loadSource(url, { baseTime, mode, autoplay, seekTo = 0 }) {
    const gen = ++this.gen;
    const v = this.v;
    this.baseTime = baseTime;
    this.mode = mode;
    this.loading = true;
    this.hooks.loading?.(true, false);
    const slowTimer = setTimeout(() => { if (gen === this.gen) this.hooks.loading?.(true, true); }, 300);
    const cleanup = () => { clearTimeout(slowTimer); v.removeEventListener('loadeddata', onReady); v.removeEventListener('error', onErr); };
    const onReady = () => {
      if (gen !== this.gen) return;
      cleanup();
      this.loading = false;
      if (seekTo > 0) {
        try { v.currentTime = seekTo; } catch {}
      }
      v.playbackRate = this.speed;
      v.preservesPitch = true;
      this.hooks.loading?.(false, false);
      this.hooks.loadeddata?.(gen);
      if (autoplay) this.playVideo();
      else { this.wantPlay = false; this.hooks.state?.('paused'); }
    };
    const onErr = () => {
      if (gen !== this.gen) return;
      cleanup();
      this.loading = false;
      this.hooks.loading?.(false, false);
      this._reportError(mediaErrorText(v.error));
    };
    v.addEventListener('loadeddata', onReady);
    v.addEventListener('error', onErr);
    v.src = url;
    v.load();
  }

  async open(target, { resolveStart = null, autoplay = true, audioIndex = 0, headers = null, hw = true, forceTranscode = false } = {}) {
    const seq = ++this._opSeq;
    this.headers = headers || null;
    this.hw = hw !== false;
    this.forceTranscode = !!forceTranscode;
    const probe = await this.call('probe', { target, audioIndex, hevcOk: this.hevcOk(), headers: this.headers });
    if (seq !== this._opSeq) return null;
    let start = 0;
    if (resolveStart) { try { start = Number(await resolveStart(probe.info)) || 0; } catch { start = 0; } }
    if (seq !== this._opSeq) return null;
    start = Number.isFinite(probe.info.duration) && probe.info.duration > 0 ? clamp(start, 0, Math.max(0, probe.info.duration - 0.2)) : Math.max(0, start);
    this.sidecars = probe.sidecars || [];
    return this._start(target, start, { audioIndex, autoplay, seq });
  }

  async _start(target, start, { audioIndex = 0, autoplay = true, seq = ++this._opSeq } = {}) {
    const r = await this.call('play', { target, start, audioIndex, hevcOk: this.hevcOk(), headers: this.headers || null, hw: this.hw !== false, forceTranscode: !!this.forceTranscode });
    if (seq !== this._opSeq) {
      if (r.session && r.session.sid) this.call('stream-kill', { sid: r.session.sid }).catch(() => {});
      return null;
    }
    this.target = target;
    this.info = r.info;
    this.decision = r.decision;
    this.session = r.session;
    this.audioIndex = r.decision.audioIndex;
    this.mode = r.decision.mode;
    const base = r.session.mode === 'direct' ? 0 : (Number(r.session.baseTime) || 0);
    this.hooks.loaded?.({ info: r.info, decision: r.decision, session: r.session, sidecars: this.sidecars });
    this._loadSource(r.session.url, {
      baseTime: base, mode: r.session.mode, autoplay,
      seekTo: r.session.mode === 'direct' ? start : 0,
    });
    return r;
  }

  async playVideo() {
    if (!this.v.currentSrc) return;
    this.wantPlay = true;
    this.dsp.ensure();
    try {
      await this.v.play();
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      this.wantPlay = false;
      this.hooks.state?.('paused');
      if (e && e.name === 'NotAllowedError') this.hooks.error?.('Playback needs a click before it can start.', '');
      else this._reportError('Playback could not start: ' + ((e && e.message) || e));
    }
  }

  pauseVideo() {
    this.wantPlay = false;
    try { this.v.pause(); } catch {}
  }

  toggle() { return this.v.paused ? this.playVideo() : (this.pauseVideo(), Promise.resolve()); }

  async seek(t) {
    if (!this.info || this.live) return;
    t = clamp(Number(t) || 0, 0, this.duration);
    if (this.mode === 'direct') {
      const v = this.v;
      const max = Number.isFinite(v.duration) && v.duration > 0 ? v.duration - 0.02 : t;
      try { v.currentTime = Math.max(0, Math.min(t, max)); } catch {}
      this.hooks.time?.(this.time(), v.buffered);
      return;
    }
    const seq = ++this._opSeq;
    const autoplay = this.wantPlay;
    await this._start(this.target, t, { audioIndex: this.audioIndex, autoplay, seq });
  }

  seekBy(delta) {
    if (!this.info || this.live) return Promise.resolve();
    return this.seek(this.time() + delta);
  }

  async frameStep(dir) {
    if (!this.info || this.live) return;
    const fps = (this.info.video && this.info.video[0] && this.info.video[0].fps) || 30;
    this.pauseVideo();
    const step = (dir >= 0 ? 1 : -1) / Math.max(1, fps);
    return this.seek(this.time() + step);
  }

  async setAudio(index) {
    if (!this.info || !this.info.audio || !this.info.audio.length) return;
    index = clamp(index | 0, 0, this.info.audio.length - 1);
    if (index === this.audioIndex && this.mode !== 'direct') return;
    const t = this.time();
    const autoplay = this.wantPlay;
    const seq = ++this._opSeq;
    await this._start(this.target, this.live ? t : clamp(t, 0, Math.max(0, this.duration - 0.25)), { audioIndex: index, autoplay, seq });
  }

  setSpeed(rate) {
    const r = clamp(Math.round((Number(rate) || 1) * 100) / 100, 0.25, 4);
    this.speed = r;
    this.v.preservesPitch = true;
    this.v.playbackRate = r;
    this.hooks.speed?.(r);
    return r;
  }

  setAb(a, b) {
    this.ab = { a: a ?? null, b: b ?? null };
    this.hooks.ab?.(this.ab);
  }

  stop() {
    this._opSeq++;
    this.gen++;
    if (this.session && this.session.sid) this.call('stream-kill', { sid: this.session.sid }).catch(() => {});
    this.wantPlay = false;
    this.loading = false;
    try { this.v.pause(); } catch {}
    try { this.v.removeAttribute('src'); this.v.load(); } catch {}
    this.target = null; this.info = null; this.decision = null; this.session = null; this.sidecars = [];
    this.baseTime = 0; this.mode = 'direct'; this.ab = { a: null, b: null }; this._abSeeking = false;
  }
}
