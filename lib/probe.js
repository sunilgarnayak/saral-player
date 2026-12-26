// FFprobe output normalization and the direct / remux / transcode decision.
import path from 'node:path';
import { isUrl, stripUserinfo, titleFromPath } from './util.js';

const DIRECT_CONTAINERS = new Set(['mov,mp4,m4a,3gp,3g2,mj2', 'mp3', 'flac', 'wav', 'ogg']);
const DIRECT_EXTS = new Set(['mp4', 'm4v', 'mov', 'webm', 'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wav']);
const CHROMIUM_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1']);
const DIRECT_AUDIO = new Set([
  'aac', 'mp3', 'opus', 'vorbis', 'flac', 'alac',
  'pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le', 'pcm_u8', 'pcm_s16be', 'pcm_s24be',
]);
const COPYABLE_AUDIO = new Set(['aac', 'mp3']);
const BITMAP_SUBS = new Set(['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub', 'hdmv_text_subtitle']);
const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'microdvd', 'sami', 'realtext', 'subviewer', 'subviewer1', 'vplayer', 'ttml']);

function num(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

function parseFps(rate) {
  if (!rate || rate === '0/0') return 0;
  const [a, b] = String(rate).split('/').map(Number);
  const fps = b ? a / b : Number(rate);
  return Number.isFinite(fps) ? Math.round(fps * 1000) / 1000 : 0;
}

function langOf(tags = {}) {
  const l = tags.language || '';
  return l === 'und' || l === 'unknown' ? '' : l;
}

function rotationOf(stream) {
  let r = num(stream.tags?.rotate);
  for (const sd of stream.side_data_list || []) if (sd.rotation !== undefined) r = num(sd.rotation);
  return ((Math.round(r) % 360) + 360) % 360;
}

export function normalizeProbe(json, target) {
  const format = json.format || {};
  const streams = json.streams || [];
  const url = isUrl(target);
  const ext = url ? '' : path.extname(target).slice(1).toLowerCase();
  const formatName = format.format_name || '';
  const duration = num(format.duration);
  const video = [];
  const audio = [];
  const subtitle = [];
  for (const s of streams) {
    const common = { index: s.index, codec: s.codec_name || '', lang: langOf(s.tags), title: s.tags?.title || '' };
    if (s.codec_type === 'video') {
      if (s.disposition?.attached_pic) continue;
      video.push({
        ...common, rel: video.length, profile: s.profile || '', pixFmt: s.pix_fmt || '',
        width: s.width || 0, height: s.height || 0, fps: parseFps(s.avg_frame_rate) || parseFps(s.r_frame_rate),
        bitrate: num(s.bit_rate), rotation: rotationOf(s),
      });
    } else if (s.codec_type === 'audio') {
      audio.push({
        ...common, rel: audio.length, profile: s.profile || '', channels: s.channels || 0,
        layout: s.channel_layout || '', sampleRate: num(s.sample_rate), bitrate: num(s.bit_rate),
        default: !!s.disposition?.default,
      });
    } else if (s.codec_type === 'subtitle') {
      const codec = s.codec_name || '';
      subtitle.push({
        ...common, rel: subtitle.length, codec, bitmap: BITMAP_SUBS.has(codec) || !TEXT_SUBS.has(codec),
        default: !!s.disposition?.default, forced: !!s.disposition?.forced,
      });
    }
  }
  const isAudioOnly = video.length === 0;
  const isLive = !(duration > 0);
  const displayTarget = url ? stripUserinfo(target) : target;
  const title = format.tags?.title || titleFromPath(displayTarget);
  return {
    target, displayTarget, title, isUrl: url, ext, formatName, formatLong: format.format_long_name || '',
    duration, bitrate: num(format.bit_rate), size: num(format.size),
    video, audio, subtitle, isAudioOnly, isLive,
    chapters: (json.chapters || []).map((c) => ({ start: num(c.start_time), end: num(c.end_time), title: c.tags?.title || '' })),
  };
}

export function decideMode(info, { audioIndex = 0, hevcOk = false } = {}) {
  const v = info.video[0];
  const audios = info.audio || [];
  const ai = Math.min(Math.max(0, audioIndex | 0), Math.max(0, audios.length - 1));
  const a = audios[ai] || null;
  const videoSupported = !!v && (CHROMIUM_VIDEO.has(v.codec) || (hevcOk && v.codec === 'hevc'));
  const audioDirect = !a || DIRECT_AUDIO.has(a.codec);
  // ADTS AAC (from HLS/MPEG-TS/raw .aac) needs aac_adtstoasc when copied into MP4.
  const aacAdts = /(^|,)(aac|adts|hls|mpegts)(,|$)/i.test(info.formatName || '');
  const base = { audioIndex: ai, audioOnly: info.isAudioOnly, noAudio: audios.length === 0, aacAdts };

  if (info.isAudioOnly) {
    const directable = !info.isUrl && (DIRECT_CONTAINERS.has(info.formatName) || DIRECT_EXTS.has(info.ext)) && DIRECT_AUDIO.has(a?.codec || '');
    if (directable) return { ...base, mode: 'direct', audioTranscode: false, reason: 'native' };
    const copy = !!(a && (COPYABLE_AUDIO.has(a.codec) || ['flac', 'opus', 'alac'].includes(a.codec)));
    return { ...base, mode: copy ? 'remux' : 'transcode', audioTranscode: !copy, reason: info.isUrl ? 'network' : 'container' };
  }
  if (!videoSupported) return { ...base, mode: 'transcode', audioTranscode: true, reason: 'video-codec' };

  const containerDirect = !info.isUrl && (DIRECT_CONTAINERS.has(info.formatName) || DIRECT_EXTS.has(info.ext))
    && info.formatName !== 'matroska,webm';
  const webmDirect = !info.isUrl && info.ext === 'webm';
  if ((containerDirect || webmDirect) && audios.length <= 1 && audioDirect) {
    return { ...base, mode: 'direct', audioTranscode: false, reason: 'native' };
  }
  return {
    ...base, mode: 'remux', audioTranscode: a ? !COPYABLE_AUDIO.has(a.codec) : false,
    reason: info.isUrl ? 'network' : (audios.length > 1 ? 'multi-audio' : (!audioDirect ? 'audio-codec' : 'container')),
  };
}
