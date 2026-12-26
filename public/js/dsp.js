// Web Audio processing graph: gain → 10-band EQ → loudness trim → dynamics.
export const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export const EQ_PRESETS = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass Boost': [6, 5.5, 4.5, 3, 1.5, 0, 0, 0, 0, 0],
  Rock: [5, 4, 2, 0.5, -1, -0.5, 1.5, 3, 4, 4],
  Pop: [-1, 0, 2, 3, 1.5, -0.5, -1, 1, 2, 2.5],
  Jazz: [4, 3, 1.5, 1, -1, -1, 0, 2, 3, 3.5],
  Classical: [4, 3.5, 2.5, 1, 0, 0, -1, -1, 0, 1.5],
  Vocal: [-2, -1.5, 0, 2, 4, 4.5, 3, 1, 0, -1],
  Cinema: [5, 4.5, 2.5, 0.5, -1, 0.5, 1.5, 3, 4, 4],
};

export const LOUDNESS_TARGET = -16;

export class Dsp {
  constructor(video, initial = {}) {
    this.video = video;
    this.state = {
      volume: 1, muted: false, boost: 100, eqEnabled: false,
      eqBands: [...EQ_PRESETS.Flat], normalizeGainDb: 0, nightMode: false, ...initial,
    };
    this.ctx = null;
    this.nodes = null;
    this.failed = false;
  }

  ensure() {
    if (this.ctx) { this.resume(); return true; }
    if (this.failed) return false;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) throw new Error('Web Audio unavailable');
      const ctx = new Ctx({ latencyHint: 'playback' });
      const source = ctx.createMediaElementSource(this.video);
      const gainMain = ctx.createGain();
      const preGain = ctx.createGain();
      const filters = EQ_FREQS.map((f) => {
        const b = ctx.createBiquadFilter();
        b.type = 'peaking'; b.frequency.value = f; b.Q.value = 1.1; b.gain.value = 0;
        return b;
      });
      const loudnessGain = ctx.createGain();
      const compressor = ctx.createDynamicsCompressor();
      source.connect(gainMain);
      gainMain.connect(preGain);
      let node = preGain;
      for (const f of filters) { node.connect(f); node = f; }
      node.connect(loudnessGain);
      loudnessGain.connect(compressor);
      compressor.connect(ctx.destination);
      this.ctx = ctx;
      this.nodes = { source, gainMain, preGain, filters, loudnessGain, compressor };
      // The element stays at unity once audio flows through Web Audio.
      this.video.volume = 1;
      this.video.muted = false;
      this.resume();
      this._applyAll();
      return true;
    } catch (e) {
      console.warn('[dsp] Web Audio unavailable, using element volume:', e && e.message);
      this.failed = true;
      this._fallbackVolume();
      return false;
    }
  }

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  _fallbackVolume() {
    const s = this.state;
    this.video.muted = !!s.muted;
    this.video.volume = Math.max(0, Math.min(1, s.volume));
  }

  _applyAll() {
    if (!this.ctx || !this.nodes) return;
    const s = this.state;
    const t = this.ctx.currentTime;
    const main = s.muted ? 0 : Math.max(0, Math.min(1, s.volume)) * (Math.max(100, Math.min(200, s.boost)) / 100);
    this.nodes.gainMain.gain.setTargetAtTime(main, t, 0.015);
    this.nodes.filters.forEach((f, i) => {
      const g = s.eqEnabled ? Number(s.eqBands?.[i]) || 0 : 0;
      f.gain.setTargetAtTime(Math.max(-12, Math.min(12, g)), t, 0.02);
    });
    this.nodes.loudnessGain.gain.setTargetAtTime(Math.pow(10, (Number(s.normalizeGainDb) || 0) / 20), t, 0.03);
    const c = this.nodes.compressor;
    if (s.nightMode) {
      c.threshold.setTargetAtTime(-34, t, 0.02); c.knee.setTargetAtTime(24, t, 0.02);
      c.ratio.setTargetAtTime(8, t, 0.02); c.attack.setTargetAtTime(0.004, t, 0.01); c.release.setTargetAtTime(0.35, t, 0.02);
    } else {
      c.threshold.setTargetAtTime(-6, t, 0.02); c.knee.setTargetAtTime(6, t, 0.02);
      c.ratio.setTargetAtTime(3, t, 0.02); c.attack.setTargetAtTime(0.003, t, 0.01); c.release.setTargetAtTime(0.25, t, 0.02);
    }
  }

  apply(patch = {}) {
    Object.assign(this.state, patch);
    if (!this.ctx) { if (this.failed) this._fallbackVolume(); return; }
    this._applyAll();
  }

  describe() {
    return {
      active: !!this.ctx, ctxState: this.ctx ? this.ctx.state : 'none', failed: this.failed,
      gain: this.nodes ? this.nodes.gainMain.gain.value : null, ...this.state,
    };
  }
}

export function loudnessGainDb(lufs, target = LOUDNESS_TARGET) {
  if (!Number.isFinite(lufs)) return 0;
  return Math.max(-12, Math.min(12, target - lufs));
}
