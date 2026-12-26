# Saral Player — Design (v0.1, 2026-12-26)

Status: approved approach (user: "DO THE BEST" after options A/B/C were laid out; approach A chosen).

## 1. Intent

Saral Player is the Player slot of the Saral Software Suite: a Windows desktop video/audio
player for `D:\project software\saral-player` that plays everything VLC plays (containers, codecs,
embedded + external subtitles, multi-audio, network streams, chapters, A-B loop, frame step,
pitch-locked speed, snapshots, playlists) and fixes what VLC does poorly (dated interface,
no hover-scrub preview, no dual subtitles, no offline transcription, no loudness normalisation,
weak resume/history/bookmark experience). Look and feel: Apple (tvOS / QuickTime / macOS): dark
cinematic canvas, minimal chrome that auto-hides, translucent floating control bar, large-radius
cards, tight sans typography, restrained spring motion, one violet accent (suite PLAYER accent
`#A855F7`, File 2 "Transport Step + Pulse").

Non-goals: online subtitle search, casting/DLNA, stream recording, built-in extension/plugin
system, skins, 3D/360 video, DRM content, installer/code signing/auto-update, Windows file
association registration, macOS/Linux. Stretch (only if time): bitmap subtitle burn-in
(PGS/DVD/DVB), HEVC auto-detection.

Anti-goals: purple/blue decorative gradients, glass everywhere, neon glows, fake claims
("plays all formats" without honest fallback), telemetry, accounts, ads.

## 2. Constraints & environment

- Host: Windows 10/11 x64. Working dir `D:\project software`; pre-existing `tools\*` untouched.
- Reuse suite conventions: Electron 45.8.2 (cached in `saral-browser/node_modules` and npm cache),
  plain HTML/CSS/JS renderer (no build step), Node main process, `npm.cmd start`, Node `>=22`.
- No mpv/VLC/ffmpeg on host. npm + GitHub + HuggingFace reachable. No Rust/Tauri project exists;
  approach C rejected (same native-window layering problem as B + new toolchain), B rejected
  (mpv `--wid` native window under Electron overlay is fragile for focus/fullscreen/DPI).
- FFmpeg/ffprobe: `ffmpeg-static@5.3.0` + `ffprobe-static@3.1.0` (npm, download on install);
  binaries resolved from `node_modules` for dev and copied into `bin/` on package (packaging
  out of scope, keep path resolver `lib/tools.js` able to use `bin/` first, then node_modules).
  GPL/LGPL licensing noted in README/About (no redistribution commitment in v0.1).
- Offline speech-to-SRT is optional and downloads on demand: whisper.cpp Windows x64 CPU zip
  from GitHub release `b5907` (`whisper-bin-x64.zip`, contains `whisper-cli.exe` + DLLs) and a
  quantised model (`ggml-base-q5_1.bin`, ~60 MB) from HuggingFace `ggerganov/whisper.cpp`.
  Verify size; record SHA-256; show honest error if download/run fails. No other network calls.
- SQLite history via Node's built-in `node:sqlite` (`DatabaseSync`, WAL). If unavailable in
  Electron's Node, the same `lib/store.js` API falls back to a JSON file (test asserts one).
- Accessibility: WCAG 2.1 AA dark + light, keyboard operable, visible focus, labelled icon
  buttons, Esc closes sheets with focus return, reduced motion honoured, reflow 320→1440.

## 3. Architecture

```
saral-player/
  main.js            Electron main: window (hidden title bar + overlay), single instance,
                     IPC handlers, dialogs, context menu, fullscreen, always-on-top
  preload.js         contextBridge -> window.saral (no raw ipc)
  lib/
    server.js        local HTTP server 127.0.0.1:<random>: static renderer, token-guarded API,
                     /media (Range file serving), /stream (ffmpeg), /thumb (jpeg frame)
    probe.js         ffprobe spawn -> normalized MediaInfo + playMode decision
    stream.js        ffmpeg session manager: spawn, remux/transcode/audio-only maps, seek=restart,
                     kill on close/replace
    subtitles.js     parse SRT / VTT / ASS-SSA, serialize SRT, sidecar discovery, embedded extraction
    store.js         node:sqlite (WAL): history, bookmarks, queue, loudness, playlists; settings JSON
    tools.js         ffmpeg/ffprobe path, asr status, download whisper binary+model, sha256
    asr.js           ffmpeg -> 16k wav -> whisper-cli -osrt, progress, cancel
    audio.js         loudness measurement (ffmpeg ebur128) with cache, thumbnail frame extraction
    m3u.js           M3U read/write
  public/
    index.html       app shell (library surface + player surface + panel host + dialogs)
    css/tokens.css   design tokens (dark/light)
    css/app.css      library, sheets, settings, toasts
    css/player.css   stage, control bar, overlays, subtitles
    js/main.js       state store, routing library<->player, IPC wiring
    js/player.js     <video> controller, mode handling, logical clock, direct/stream switching
    js/dsp.js        Web Audio: gain/boost, 10-band EQ, loudness gain, compressor
    js/subs.js       cue lookup + dual-slot custom renderer, styles, offsets
    js/library.js    continue watching, recents, drop zone, search
    js/panels.js     queue, tracks & subtitles, bookmarks, info, shortcuts, settings
    js/ui.js         helpers: formatting, focus trap, icons, toasts
    assets/          fonts (Inter variable, self-hosted), icons.svg sprite
  test/              unit + electron smoke + axe/overflow + fixtures generator
  docs/              this spec, plan, screenshots
```

### 3.1 Local server and security

- Single HTTP server on `127.0.0.1` with random port; renderer is loaded from
  `http://127.0.0.1:<port>/` (same-origin: media, canvas snapshots, Web Audio, thumbnails).
  A random per-launch token is required: `x-saral-token` header on `POST /api/*` and `t` query
  param on media/thumbnail URLs generated by main. No CORS headers; CSP meta:
  `default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; font-src 'self'; script-src 'self'`.
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, no remote content in
  windows, `setWindowOpenHandler` deny, block navigation away from the app origin.
- Never pass renderer strings as raw ffmpeg args: options are enums/numbers validated in main;
  file paths are separate argv entries. Path args are resolved/validated to exist (local) or
  http(s)/rtsp URL.
- `/media?t=...&p=<base64url path>`: GET/HEAD with Range support (206), used for direct play,
  snapshots and local file access. `/thumb?t=...&p=&at=<sec>&w=<px>`: single JPEG frame
  (`ffmpeg -ss at -i p -frames:v 1 -vf scale=w:-2 -q:v 4 -f mjpeg -`), cached in memory+disk LRU.
  `/stream/<sid>?t=...`: fMP4 stream from ffmpeg (see 3.3).

### 3.2 Probe and play-mode decision (`lib/probe.js`)

`ffprobe -v error -print_format json -show_format -show_streams -show_chapters <target>` with
timeout (20 s local, 30 s network). Normalized MediaInfo:
`{ target, path, url, title, container, duration, bitrate, size, video:[{index,codec,pixFmt,width,height,fps,bitrate,lang}], audio:[{index,codec,channels,layout,sampleRate,lang,title,bitrate}], subtitle:[{index,codec,lang,title,default,forced,bitmap}], chapters:[{start,end,title}], isAudioOnly, isLive }`.

Chromium-decodable video codecs: `h264`, `vp8`, `vp9`, `av1`; `hevc` only if the renderer
reports `video.canPlayType('video/mp4; codecs="hvc1"')` non-empty (passed to probe decision).
Audio: `aac, mp3, opus, vorbis, flac, pcm_*, alac(safe mp4 only)`; containers direct:
`mov,mp4,m4a,3gp,3g2,mj2` (mp4/m4v/mov), `matroska,webm` (webm only for direct; mkv → remux),
`mp3`, `flac`, `wav`, `ogg`. Network targets are never direct: always through `/stream`.

- **direct**: supported container + supported video codec (or audio-only supported) + ≤1 audio
  stream + local file. `<video src="/media?...">` with native seeking.
- **remux**: video codec copyable but container/audio/multi-audio needs ffmpeg
  (e.g. MKV H.264+AAC/AC3, MP4 with 2 audio tracks, FLV H.264, TS H.264, network streams).
  `-c:v copy`; audio copy if AAC/MP3 in MP4, else transcode audio to AAC stereo 192k.
- **transcode**: unsupported video codec (mpeg4/XviD, mpeg2, wmv*, vc1, flv1, h263, theora,
  rv*, HEVC when unverified) or audio-only unsupported codec (wma, ape, ac3/dts-only):
  `-c:v libx264 -preset veryfast -crf 22 -pix_fmt yuv420p`, `-c:a aac -b:a 192k -ac 2`.
- Bitmap subtitle streams (`hdmv_pgs_subtitle`, `dvd_subtitle`, `dvb_subtitle`) are listed as
  text "Bitmap (burn-in only)" — stretch: burn-in via overlay filter in transcode sessions.

### 3.3 Streaming sessions (`lib/stream.js`)

`POST /api/play {target, mode, video?, audio?, start?, sub?}` → `{sessionId, mode, url, baseTime, duration, live}`.
Main spawns ffmpeg:
`-hide_banner -nostdin -loglevel error [-ss <start>] -i <target> -map 0:v:0? -map 0:a:<idx>?
-map_metadata -1 -sn -dn` then mode flags:
- remux: `-c:v copy`, audio copy or `-c:a aac -b:a 192k -ac 2`, `-movflags frag_keyframe+empty_moov+default_base_moof -f mp4 pipe:1`.
- transcode: `-c:v libx264 -preset veryfast -crf 22 -pix_fmt yuv420p -c:a aac -b:a 192k -ac 2 -movflags frag_keyframe+empty_moov+default_base_moof -f mp4 pipe:1`.
Stdout piped to HTTP response with backpressure; stderr tail kept for error reporting
(`/api/stream-status`). GET `/stream/<sid>` attaches the client; closing connection kills ffmpeg.
One active session per window: a new play/seek/track-switch/audio-track change kills the old
session. **Seek = restart at target time**: logical time = `baseTime + video.currentTime`;
UI duration = probed duration (live = Infinity, seek disabled). Direct mode uses native seek.
A/V restart resumes playing after `loadeddata` (short spinner only if >250 ms).

### 3.4 Subtitles (`lib/subtitles.js` + `public/js/subs.js`)

- Text formats: SRT, WebVTT, ASS/SSA (strip `{...}` override tags, `\N/\n` → newline,
  `\h` → space; dialogue start/end parsed). Cue `{start,end,text}` seconds.
- Embedded text stream: `ffmpeg -i target -map 0:s:<idx> -f srt -` → cues (cached in memory).
  Bitmap streams return `{bitmap:true}` and cannot be text-rendered.
- Sidecar discovery: files in the video's folder with the same stem or stem + separator +
  language tag, extensions `.srt .vtt .ass .ssa` (case-insensitive), listed as tracks.
- Renderer: custom DOM overlay, two independent slots (primary bottom, secondary stacked above,
  smaller and tinted), each with own track, offset (± seconds, 0.05 steps, unlimited range),
  and shared style: font family (Inter / serif / mono / rounded), size 14–48 px (scales with
  player size), colour, outline strength, background opacity (0–100%), bottom inset.
  Cues chosen by logical time every frame (rAF) + on seek/speed. User can load any subtitle
  file via dialog or drag-drop `.srt/.vtt/.ass/.ssa`.
- Controls in "Tracks & Subtitles" sheet: audio track radio list, primary/secondary subtitle
  pickers from {Off} ∪ sidecars ∪ embedded text streams, Offset steppers, "Load subtitle…",
  style controls, "Transcribe to subtitles…" (ASR).

### 3.5 Audio DSP (`public/js/dsp.js`)

Web Audio graph: `<video>` → MediaElementSource → `gainMain` (volume × boost, mute; boost 100–200% capped by compressor) → `preGain` → 10 BiquadFilters (peaking 31/62/125/250/500/1k/2k/4k/8k/16k, ±12 dB) → `loudnessGain` → `compressor` (limiter-ish, optional "Night mode" toggle) → destination. Created on
first user gesture; graph persists across files (same media element? if source recreated per
element, keep single `<video>` for app lifetime and swap `src`). Presets: Flat, Bass Boost,
Rock, Pop, Jazz, Classical, Vocal, Cinema. "Normalize loudness": on load, measure integrated
LUFS once per file with `ffmpeg -map 0:a:0 -af ebur128=framelog=quiet -f null -` (parse `I: -xx.x LUFS` summary; async, cached in SQLite, cancel on file change) and apply gain
`clamp(-16 - lufs, -12, +12)` dB. Speed uses `preservesPitch = true` (pitch lock).

### 3.6 Speech-to-SRT (`lib/asr.js`, `lib/tools.js`)

Tools dir `userData/tools/whisper/`: on first use download `whisper-bin-x64.zip` from release
`https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip` (extract
with existing dep `adm-zip`), and model `ggml-base-q5_1.bin` from
`https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin`. Download to
`.part` then rename; verify sizes/SHA-256 recorded in `lib/tools.js` at build time; never run
partially downloaded files. Transcribe: ffmpeg extract `-vn -ac 1 -ar 16000 -f wav` to temp →
`whisper-cli.exe -m <model> -f <wav> -l auto -osrt -of <outbase>` → parse SRT → show as a
subtitle track AND save `<video-stem>.saral.srt` beside the video (fallback `userData/transcripts/`).
Progress parsed from stderr; cancel kills process and removes temp. Errors surfaced verbatim
(network unavailable, model missing, non-zero exit). Language auto.

### 3.7 Persistence (`lib/store.js`)

SQLite file `userData/saral-player.db` (WAL). Tables:
- `history(path PK, title, duration REAL, position REAL, played_at INTEGER, play_count INTEGER, completed INTEGER, thumb TEXT)` — thumb = cached thumbnail URL key/file name.
- `bookmarks(id INTEGER PK AUTOINCREMENT, path, at REAL, label TEXT, note TEXT, thumb TEXT, created_at INTEGER)`.
- `queue(pos INTEGER PK, path TEXT)` — current playlist order.
- `playlists(id INTEGER PK, name TEXT UNIQUE, updated_at INTEGER)` + `playlist_items(playlist_id, pos, path)`.
- `loudness(path PK, lufs REAL)`.
Settings `userData/settings.json` (atomic write): theme `dark|light|system`, volume 0–1, boost
100–200, muted, speed, skipStep, resume, autoPlayNext, sidecarSubtitles, preferredSubLang,
subtitleStyle, secondarySubEnabled, eq {preset, bands[], enabled}, normalizeLoudness, nightMode,
snapshotDir, snapshotFormat png|jpg, windowBounds, libraryView, recentLimit.

Resume: while playing save position every 5 s (throttled) and on pause/close; on open of a
history item with `position > 5` and `position < duration * 0.95`, seek there and toast
"Resumed at 12:34 · Start over". Completion at ≥95% → `completed=1`, position=0.

### 3.8 IPC (preload `window.saral`)

`app.info()`, `settings.get/set`, `dialog.openFiles()`, `dialog.openFolder()`, `dialog.openSubtitles()`,
`dialog.saveFile(name?)` (m3u export), `probe(target)`, `play(opts)`, `stream.stop(sid)`,
`subs.sidecars(target)`, `subs.extract(target, idx)`, `subs.read(file)`, `history.list/update/remove/clear`,
`bookmarks.list/add/update/remove`, `queue.get/save`, `playlists.list/save/delete`, `m3u.import/export`,
`snapshot.save(dataURL|ArrayBuffer, meta)`, `snapshot.copy()`, `thumbs.url(target, at, w)`,
`asr.status/start/cancel/onProgress`, `contextMenu.show(state)`, `win.setFullScreen/toggleFullScreen/isFullScreen/setAlwaysOnTop/getAlwaysOnTop`,
`win.onFullScreenChange`, `shell.showItemInFolder`, `openPaths(files)` event (second instance / argv),
`menu.action` events from native context menu. Broadcasting via `webContents.send`.

### 3.9 Feature inventory (v0.1 target)

Playback: open file/folder/multiple, drag-drop, command line/open-with, recent + resume, playlist
queue (reorder, remove, add, shuffle, repeat off/all/one, auto-next), M3U import/export, network
URL open (http/https/HLS/DASH/rtsp/smb via ffmpeg), chapters (list, prev/next), A-B loop, loop
modes, speed 0.25–4× pitch-locked, frame step (forward/back), skip ±N s, seek bar with buffered
ranges, chapter ticks, A-B markers, hover-scrub thumbnails, volume/mute/boost, 10-band EQ +
presets, loudness normalisation, night mode, audio track switching, text subtitles (external +
embedded, custom renderer, dual simultaneous, independent offsets, style editor, load by dialog
or drop), offline transcribe-to-SRT, snapshot (save PNG/JPG + copy frame), video fit/aspect/
rotate/flip/effects presets, info panel (all stream metadata, path, measured LUFS), bookmarks
with thumbnails + notes, fullscreen, float-on-top, PiP (runtime detection; graceful fallback),
keyboard shortcut map (incl. `?` overlay), native right-click context menu, dark/light/system
theme, window bounds memory, single instance.

## 4. Visual direction — "Cinema Quiet" (Apple-like)

- Two surfaces: **Library** (calm, spacious; sidebar 232 px with translucent material over
  graphite, content: large serif-free display heading, "Continue watching" landscape cards
  16:10 with rounded 18 px, thumbnails, progress bars, hover lift + play glyph; "Recents" grid;
  big drop zone/empty state) and **Player** (graphite canvas, video in 16 px rounded stage with
  hairline + soft shadow when windowed; fullscreen edge-to-edge).
- Player chrome: top bar (back-to-library, title + codec chips, actions queue/bookmarks/tracks/
  info/more) and bottom floating control bar (radius 26 px, height 64 px, material blur over
  video, hairline, layered shadow; custom seek bar with hover preview bubble 160×90, chapter
  ticks, A-B region highlight; big 44 px play/pause circle accent; skip 10, next; right: speed
  pill "1×", volume popover, subtitles, tracks, PiP, float, fullscreen). Auto-hide after 2.6 s
  idle while playing; visible on mouse move / keyboard focus; hidden in screenshots-able state
  via mouse move in tests.
- Sheets: right-side floating panel 380 px, radius 22 px, material blur, slide-in 280 ms
  ease-out; scrim none (non-modal but focus-managed; Esc closes, focus returns). Settings:
  centered modal 780×560, radius 24 px, left tab list, content sections; shortcuts: centered
  640 px sheet. Toasts bottom center pill.
- Tokens (`public/css/tokens.css`): dark canvas `#08090C`, surface `#121318`, surface-2
  `#1A1C22`, raised `#22242C`, hover `#2A2D37`, glass `rgba(22,23,28,.72)` + blur(28px)
  saturate(1.5), ink `#F5F5F7`, muted `#A6A9B3`, faint `#8A8E99`, hairline `rgba(255,255,255,.09)`,
  accent `#A78BFA` (text) / fill `#6E56F8` hover `#5D46E8` (contrast verified with axe), success
  `#30D158`, warning `#FFD60A`, error `#FF453A`; light canvas `#F2F2F5`, surface `#FFFFFF`,
  surface-2 `#F7F7FA`, raised `#FFFFFF`, hover `#ECECF1`, glass `rgba(255,255,255,.74)`,
  ink `#1D1D1F`, muted `#5F636E`, faint `#666A75`, accent text `#4F3BD6`, fill `#5647E0` /
  hover `#4637CC`. Radii 6/10/14/18/22/28/full. Spacing 4/8/12/16/20/24/32/40/56.
- Type: self-hosted Inter variable (`@fontsource-variable/inter`) with system fallback; display
  weights 650–700 tracking −0.02em; body 400–500; sizes 11, 12, 13, 15, 17, 22, 28, 34, 44.
- Icons: Phosphor (MIT) vendored sources copied from `saral-download-manager/assets/icons/phosphor`,
  sprite built by a small script for the needed set (regular + fill for active states), 1.5–2 px
  stroke option, never emoji. App mark: suite PLAYER icon concept (rounded square, transport
  play/step glyph) in violet, generated SVG + PNG/ICO for window icon.
- Motion: `--ease-out cubic-bezier(.22,1,.36,1)`, `--ease-spring cubic-bezier(.34,1.28,.64,1)`;
  120–320 ms; controls fade/translate 8 px; cards scale 1.02 on hover; progress bar thumb
  grows on hover; `prefers-reduced-motion: reduce` removes transforms/animations; no gratuitous
  loops (only a subtle 4 s breathing of the primary play button? no — skip loops).
- A11y: every control has aria-label/title, tooltips via title + kbd hint; native `<input type=range>`
  for seek/volume/EQ/sliders styled with visible focus ring; icon buttons 36 px hit targets
  (44 px on coarse pointers); sheets `role="dialog" aria-modal="false"` with focus restore;
  settings modal `aria-modal="true"` + focus trap; captions live in DOM (not aria-live).
- Window: `titleBarStyle: 'hidden'` + `titleBarOverlay` colour synced to theme (dark:
  `#08090C` symbols `#F5F5F7`; light: `#F2F2F5` symbols `#1D1D1F`), draggable top regions,
  overlay height 40 px; min size 380×520, default 1280×800, bounds remembered.

## 5. Tests & verification

- `test/fixtures.mjs`: generate fixtures with ffmpeg (lavfi testsrc2 + sine, ~4–8 s):
  `direct.mp4` (h264/aac), `remux.mkv` (h264/ac3 + embedded SRT + chapters), `multi-audio.mkv`
  (h264 + 2× aac with titles), `transcode.avi` (mpeg4/mp3), `audio.flac`, `audio.mp3`,
  `ext.srt`, `ext.ass`, `ext.vtt`, chapters. Stored under `test/fixtures/` (gitignored binaries
  regenerated on demand).
- Unit (`node test/unit.mjs`): subtitle parsers incl. ASS tags + multiline + offsets; mode
  decision matrix; play-mode ffmpeg arg builder; m3u round-trip; store CRUD + resume/completion
  semantics (temp db); range parsing; time format; eq presets.
- Engine integration (`node test/engine.mjs`): server + real ffmpeg: probe fixtures, direct
  `/media` range 206, remux stream yields playable fMP4 bytes (ftyp box), transcode stream
  produces bytes, seek restart starts at requested time, thumbnail returns JPEG, loudness
  measurement returns a number, sidecar discovery, embedded subtitle extraction, ASR skipped
  unless tools present (network test separate/optional).
- Electron smoke (`node test/smoke.mjs`, playwright-core `_electron` with temp userData):
  launch → open direct.mp4 via IPC/test hook → video plays (currentTime advances), pause,
  seek, speed + preservesPitch, frame step, A-B loop, snapshot saved, bookmark add/jump,
  subtitles shown (primary+secondary), offset applies, panel open/close Esc, theme switch,
  library history card + resume on reopen (relaunch or re-open), playlist add/next,
  transcode.avi plays through transcode session, multi-audio switch keeps position,
  keyboard shortcuts, context menu event, no console errors.
- A11y (`node test/a11y.mjs`): axe-core 0 violations across library dark/light, empty state,
  player controls visible, tracks sheet, queue, bookmarks, info, settings tabs, shortcuts
  dialog, mobile 375px; overflow probe at 1440/1024/768/375; focus ring visibility check.
- Visual QA: Playwright screenshots (1440×900 dark/light library + player, 1024×768, 768×1024,
  375×812) reviewed against tokens; independent design review subagents (ui-visual-designer,
  product-ux-designer, accessibility-engineer where useful); fixes re-inspected.

## 5.1 Builder-check calls (settled by the author, 2026-12-26)

1. **Scope/timebox:** no deadline given and the user asked for the best; all of §3.9 is v0.1 scope.
   Only the bitmap-subtitle burn-in stays explicitly stretch. Core path (must pass before any
   polish): open → probe → play (direct/remux/transcode) → seek → tracks/subtitles → library →
   resume → tests.
2. **Effects presets:** CSS colour filters only — brightness, contrast, saturation with presets
   Normal, Vivid, Warm, Cool, Night, Mono, plus fit (contain/cover/fill), aspect override,
   rotate 90°, flip H. Preview-only: snapshots and copied frames save the clean video frame
   (no CSS filters, no subtitles burned in).
3. **Picture-in-Picture:** Chromium's native video PiP (`video.requestPictureInPicture()`).
   Custom DOM subtitles/controls are not present in the native PiP window — the button is shown
   only when `document.pictureInPictureEnabled` is true, with tooltip "Picture in picture (video
   only)". "Float on top" (always-on-top main window) is the fallback that keeps all overlays.
4. **RTSP/SMB:** best-effort only. Open-URL dialog accepts http/https/rtsp/rtmp/smb URLs; the
   URL is handed to ffprobe/ffmpeg through `/stream`; if the bundled binary lacks the protocol or
   cannot connect, the UI shows the ffmpeg error verbatim. Credentials in URLs are never stored in
   history (userinfo stripped from the stored/displayed title). Only http(s) is tested locally.
5. **Token tweak:** dark `--faint #8A8E99`, light `--faint #666A75` (verified ≥4.5:1 on all
   surfaces they appear on).

## 6. Risks & limits (honest)

- Transcode mode is CPU-bound (libx264 veryfast) and seek/track switch restarts ffmpeg with
  a short (<1.5 s typical) pause; acceptable and shown as spinner; direct/remux is the fast path.
- HEVC direct/remux depends on Windows hardware decoder; otherwise auto-transcodes.
- ASS styling/animation (karaoke, positioning) is flattened to text in our renderer;
  bitmap subtitles (PGS/DVD) are listed but not rendered as text (burn-in stretch only).
- Network streams depend on ffmpeg protocol support and reachability; live streams have no
  seek; no authentication UI for paid/DRM services.
- ASR download (~60 MB model + ~10–20 MB binary) needs internet once; CPU speed varies.
- Whisper release asset availability can change; URL pinned to release `b5907`, failure is
  reported honestly.
- Not packaged as installer in v0.1 (`npm start` / portable copy); no OS file association.
