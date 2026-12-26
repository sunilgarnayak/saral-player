// FFmpeg argv builders. Every value that reaches argv is clamped or enumerated here.
import { clamp } from './util.js';

const BASE = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-nostats'];
const FRAG = ['-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1'];
// Encoder-specific rate control flags, used together with tools.hwEncode() results.
const HW_FLAGS = {
  h264_nvenc: ['-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-b:v', '0'],
  h264_qsv: ['-global_quality', '23'],
  h264_amf: ['-quality', 'balanced', '-rc', 'cqp', '-qp_i', '23', '-qp_p', '23'],
};

// Per-URL HTTP options (from Live TV playlists); values are stripped of control characters.
function inputOptArgs(headers) {
  if (!headers) return [];
  const out = [];
  const clean = (v) => String(v || '').replace(/[\r\n\0]/g, '').trim().slice(0, 400);
  const ua = clean(headers.userAgent); const ref = clean(headers.referer);
  if (ua) out.push('-user_agent', ua);
  if (/^https?:\/\//i.test(ref)) out.push('-referer', ref);
  return out;
}

export function buildPlayArgs({ target, mode, start = 0, audioRel = 0, audioTranscode = false, audioOnly = false, noAudio = false, headers = null, aacAdts = false, hwEncoder = null }) {
  const args = [...BASE];
  const s = Number(start);
  if (Number.isFinite(s) && s > 0) args.push('-ss', String(Math.round(s * 1000) / 1000));
  args.push(...inputOptArgs(headers));
  // No -hwaccel here: vendor decoders (e.g. DXVA2) can break vendor encoder device contexts.
  // Hardware encode is the expensive half; software decode of a stream is cheap.
  args.push('-i', String(target), '-map_metadata', '-1', '-sn', '-dn');
  if (audioOnly) {
    args.push('-vn');
  } else {
    args.push('-map', '0:v:0');
  }
  if (!noAudio) args.push('-map', `0:a:${clamp(audioRel, 0, 64) | 0}`);
  if (mode === 'remux') {
    if (!audioOnly) args.push('-c:v', 'copy');
    if (!noAudio) {
      if (audioTranscode) args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
      else {
        args.push('-c:a', 'copy');
        if (aacAdts) args.push('-bsf:a', 'aac_adtstoasc');
      }
    }
    args.push('-avoid_negative_ts', 'make_zero');
  } else {
    if (!audioOnly) {
      if (hwEncoder) args.push('-c:v', hwEncoder, ...(HW_FLAGS[hwEncoder] || []));
      else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p');
    }
    if (!noAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
  }
  args.push(...FRAG);
  return args;
}

export function thumbArgs(target, at, width = 320) {
  const t = Math.max(0, Number.isFinite(Number(at)) ? Number(at) : 0);
  const w = clamp(width, 64, 1280) | 0;
  return [...BASE, '-ss', String(Math.round(t * 1000) / 1000), '-i', String(target), '-frames:v', '1', '-vf', `scale=${w}:-2`, '-q:v', '4', '-f', 'mjpeg', 'pipe:1'];
}

export function loudnessArgs(target, audioRel = 0) {
  // ebur128 prints its summary at info level on stderr, so this one cannot use -loglevel error.
  return ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'info', '-i', String(target), '-map', `0:a:${clamp(audioRel, 0, 64) | 0}`, '-af', 'ebur128=framelog=quiet', '-f', 'null', '-'];
}

export function extractSubArgs(target, rel = 0) {
  return [...BASE, '-i', String(target), '-map', `0:s:${clamp(rel, 0, 64) | 0}`, '-f', 'srt', '-'];
}

export function extractWavArgs(target, outPath) {
  return [...BASE, '-i', String(target), '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-y', String(outPath)];
}

export function probeArgs(target, headers = null) {
  return ['-v', 'error', ...inputOptArgs(headers), '-print_format', 'json', '-show_format', '-show_streams', '-show_chapters', String(target)];
}
