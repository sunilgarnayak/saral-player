// Generates small deterministic test media with FFmpeg. Safe to re-run.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.join(here, 'fixtures');

export function binPath(name) {
  const root = path.resolve(here, '..');
  const local = path.join(root, 'bin', name + '.exe');
  if (fs.existsSync(local)) return local;
  if (name === 'ffmpeg') return path.join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');
  return path.join(root, 'node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe');
}

function run(ffmpeg, args) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffmpeg failed: ' + args.join(' ') + '\n' + r.stderr);
}

const SRT = `1
00:00:00,500 --> 00:00:02,000
Hello from Saral Player

2
00:00:02,500 --> 00:00:04,500
Second cue, line one
line two
`;

const VTT = `WEBVTT

00:00:00.500 --> 00:00:02.000
Hello from WebVTT

00:00:02.500 --> 00:00:04.500
Second cue
`;

const ASS = `[Script Info]
ScriptType: v4.00+
PlayResX: 640
PlayResY: 360

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.50,0:00:02.00,Default,,0,0,0,,{\\i1}Hello from ASS{\\i0}\\Nsecond line
Dialogue: 0,0:00:02.50,0:00:04.50,Default,,0,0,0,,Second ASS cue
`;

const CHAPTERS = `;FFMETADATA1
title=Remux Sample

[CHAPTER]
TIMEBASE=1/1000
START=0
END=2500
title=Opening

[CHAPTER]
TIMEBASE=1/1000
START=2500
END=6000
title=Second Half
`;

export function generateFixtures({ force = false } = {}) {
  fs.mkdirSync(FIXTURES, { recursive: true });
  const ffmpeg = binPath('ffmpeg');
  const out = (n) => path.join(FIXTURES, n);
  const need = (n) => force || !fs.existsSync(out(n)) || fs.statSync(out(n)).size === 0;

  if (need('direct.mp4')) {
    run(ffmpeg, ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out('direct.mp4')]);
  }
  if (need('remux.mkv')) {
    const srtTmp = out('_embed.srt');
    const chTmp = out('_chapters.txt');
    fs.writeFileSync(srtTmp, SRT);
    fs.writeFileSync(chTmp, CHAPTERS);
    run(ffmpeg, ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-i', srtTmp, '-i', chTmp, '-map', '0:v', '-map', '1:a', '-map', '2:s', '-map_chapters', '3', '-t', '6',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'ac3', '-ac', '6', '-b:a', '384k', '-c:s', 'srt',
      '-metadata:s:a:0', 'language=eng', '-metadata:s:a:0', 'title=English 5.1', '-metadata:s:s:0', 'language=eng',
      '-metadata:s:s:0', 'title=English', '-movflags', '+faststart', out('remux.mkv')]);
    fs.rmSync(srtTmp, { force: true });
    fs.rmSync(chTmp, { force: true });
  }
  if (need('multi-audio.mkv')) {
    run(ffmpeg, ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000', '-t', '5', '-map', '0:v', '-map', '1:a', '-map', '2:a',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
      '-metadata:s:a:0', 'language=eng', '-metadata:s:a:0', 'title=English', '-metadata:s:a:1', 'language=hin', '-metadata:s:a:1', 'title=Hindi',
      out('multi-audio.mkv')]);
  }
  if (need('transcode.avi')) {
    run(ffmpeg, ['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100',
      '-t', '5', '-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'libmp3lame', '-b:a', '128k', out('transcode.avi')]);
  }
  if (need('audio.flac')) run(ffmpeg, ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:a', 'flac', out('audio.flac')]);
  if (need('audio.mp3')) run(ffmpeg, ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:a', 'libmp3lame', '-b:a', '128k', out('audio.mp3')]);
  if (need('live.m3u8')) {
    run(ffmpeg, ['-i', out('direct.mp4'), '-c', 'copy', '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod',
      '-hls_segment_filename', out('live%d.ts'), out('live.m3u8')]);
  }
  if (need('ext.srt')) fs.writeFileSync(out('ext.srt'), SRT);
  if (need('ext.vtt')) fs.writeFileSync(out('ext.vtt'), VTT);
  if (need('ext.ass')) fs.writeFileSync(out('ext.ass'), ASS);
  if (need('direct.en.srt')) fs.writeFileSync(out('direct.en.srt'), SRT);

  const required = ['direct.mp4', 'remux.mkv', 'multi-audio.mkv', 'transcode.avi', 'audio.flac', 'audio.mp3', 'live.m3u8', 'ext.srt', 'ext.vtt', 'ext.ass', 'direct.en.srt'];
  for (const n of required) {
    const st = fs.statSync(out(n));
    if (!st.isFile() || st.size === 0) throw new Error('Fixture missing or empty: ' + n);
  }
  return required.map((n) => out(n));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = generateFixtures({ force: process.argv.includes('--force') });
  console.log('FIXTURES OK (' + files.length + ' files) -> ' + FIXTURES);
}
