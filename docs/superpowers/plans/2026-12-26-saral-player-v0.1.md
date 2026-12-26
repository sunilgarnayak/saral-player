# Saral Player v0.1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `saral-player/`, a Windows Electron video/audio player with VLC-class coverage (direct/remux/transcode via bundled FFmpeg), dual subtitles, offline speech-to-SRT, LUFS normalisation, resume/bookmarks, an Apple-like library + theatre UI, verified by tests and rendered QA.

**Architecture:** Electron 45 main serves a plain HTML/CSS/JS renderer and media from one token-guarded 127.0.0.1 server; FFmpeg/ffprobe (ffmpeg-static/ffprobe-static) probe files, serve fMP4 streams (remux/transcode, seek = restart), frames for thumbnails, loudness, and whisper.cpp transcription. State in `node:sqlite` (JSON fallback) + settings JSON.

**Tech Stack:** Electron 45.8.2, Node >=22, vanilla ES modules, Web Audio, `node:sqlite`, ffmpeg-static@5.3.0, ffprobe-static@3.1.0, adm-zip, @fontsource-variable/inter, Phosphor icons (copied from DM), playwright-core + axe-core (dev).

**Spec:** `saral-player/docs/superpowers/specs/2026-12-26-saral-player-design.md`

## Global Constraints

- Working dir `D:\project software`; `tools\*` untouched; new app at `saral-player/`.
- PowerShell blocks `npm` -> use `npm.cmd` / `npx.cmd`.
- Renderer plain HTML/CSS/JS served over HTTP by main; no build step, no frameworks.
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict CSP, token on API/media/stream URLs, no raw renderer strings in ffmpeg args.
- WCAG 2.1 AA both themes; every icon button labelled; focus visible; Esc closes sheets; reduced motion; no overflow 320–1440.
- Tokens dark: bg `#08090C`, surface `#121318`, surface-2 `#1A1C22`, raised `#22242C`, hover `#2A2D37`, ink `#F5F5F7`, muted `#A6A9B3`, faint `#8A8E99`, accent `#A78BFA`, fill `#6E56F8`/`#5D46E8`. Light: bg `#F2F2F5`, surface `#FFFFFF`, surface-2 `#F7F7FA`, hover `#ECECF1`, ink `#1D1D1F`, muted `#5F636E`, faint `#666A75`, accent `#4F3BD6`, fill `#5647E0`/`#4637CC`.
- Snapshots save the clean frame (no CSS filters/subtitles). PiP = native Chromium video PiP when supported. RTSP/SMB best effort; credentials stripped from history.
- Only bitmap-subtitle burn-in is stretch. Everything else in spec §3.9 is v0.1.

## Review Focus

- File disappears / becomes unreadable mid-playback (error toast, keep app usable, don't loop restarts).
- Live/network stream with no duration (duration = Infinity, seek disabled, no divide-by-zero in progress/format).
- Filenames with spaces, unicode, `%`, `#`, `?` and very long paths through `/media`, `/stream`, thumbnails, M3U, subtitles.
- Rapid seeking / track switching while an ffmpeg session is starting (old session killed; no zombie ffmpeg; stale stream frames never overwrite new position).
- Subtitle cues with CRLF, BOM, HTML tags, ASS override blocks, overlapping/zero-length cues, offsets crossing 0.

---

### Task 1: Scaffold, dependencies, fixtures

**Files:** Create `saral-player/package.json`, `scripts/fetch-deps.mjs` (optional), `test/fixtures.mjs`, `.gitignore`.

- [ ] `package.json`: name `saral-player`, productName `Saral Player`, main `main.js`, scripts `start: electron .`, `test: node test/unit.mjs && node test/engine.mjs && node test/smoke.mjs`, `test:a11y: node test/a11y.mjs`, `fixtures: node test/fixtures.mjs`. Deps: `ffmpeg-static@5.3.0`, `ffprobe-static@3.1.0`, `adm-zip`, `@fontsource-variable/inter`; devDeps: `electron@45.8.2` (reuse cache or copy from `saral-browser/node_modules/electron/dist` via `ELECTRON_OVERRIDE_DIST_PATH` if download stalls), `playwright-core@^1.66.1`, `axe-core@^4.14.1`.
- [ ] Install with `npm.cmd install`; verify `ffmpeg-static` and `ffprobe-static` binaries exist and run (`-version`, `-protocols`).
- [ ] `test/fixtures.mjs` generates via ffmpeg lavfi into `test/fixtures/`: `direct.mp4` (testsrc2 640x360 30fps + sine 440, h264/aac, 6 s), `remux.mkv` (h264/ac3 5.1 + embedded SRT + 2 chapters + title metadata), `multi-audio.mkv` (h264 + two aac tracks titled "English"/"Hindi"), `transcode.avi` (mpeg4 + mp3, 5 s), `audio.flac` (sine 4 s), `audio.mp3`; text files `ext.srt`, `ext.ass`, `ext.vtt`; **assert** all files exist and are non-empty.
- [ ] Verify `node -e "require('node:sqlite')"` under Electron's Node (run a tiny electron script) and record fallback decision.

### Task 2: Pure libraries + unit tests

**Files:** Create `lib/util.js`, `lib/probe.js` (pure `decideMode`), `lib/subtitles.js`, `lib/m3u.js`, `lib/ffargs.js`, `lib/store.js`; Test `test/unit.mjs`.

Interfaces:
- `util.js`: `formatTime(sec, {ms?})`, `parseTime(str)`, `stripUserinfo(url)`, `encodeTarget(pathOrUrl)`, `isUrl(target)`, `safeJson`.
- `probe.js`: `decideMode(info, opts{hevcOk}) -> {mode:'direct'|'remux'|'transcode', audioIndex, audioTranscode:boolean, reason}`; `normalizeProbe(json, target) -> MediaInfo` (exact shape in spec 3.2; add `video.codec`, `audio.codec`, `subtitle.bitmap`).
- `ffargs.js`: `buildArgs({target, mode, start, audioIndex, audioTranscode, transcodeVideo, burnSub}) -> string[]` for remux/transcode fMP4; `thumbArgs(target, at, width)`, `loudnessArgs(target)`, `extractSubArgs(target, idx)`, `extractWavArgs(target)`; all numeric args validated/clamped.
- `subtitles.js`: `parseSubtitle(text, ext) -> {cues:[{start,end,text}]}`, `toSrt(cues)`, `discoverSidecars(target)` (no fs deps in parser; fs function takes dir listing result), `cueAt(cues, t, offset)`.
- `store.js`: `createStore(fileDir, {sqlite:boolean}) -> {historyList, historyGet, historySave, historyRemove, historyClear, bookmarkList, bookmarkAdd, bookmarkUpdate, bookmarkRemove, queueGet, queueSave, playlistList, playlistSave, playlistDelete, loudnessGet, loudnessSet, close}`; sqlite backend uses `node:sqlite` `DatabaseSync`, WAL, tables per spec 3.7; JSON fallback identical API in `state.json`.
- `m3u.js`: `toM3u(items)`, `parseM3u(text)`.

- [ ] Write failing tests for: SRT/VTT/ASS parsing (BOM, CRLF, tags, `\N`, override blocks), `toSrt`, cue lookup with negative offset; `decideMode` matrix (mp4 h264/aac -> direct; mkv h264/aac -> remux; mkv h264/ac3 -> remux+audioTranscode; avi mpeg4 -> transcode; multi-audio mp4 -> remux; hevc false -> transcode, true -> remux/direct; audio flac -> direct, wma -> transcode); args contain `-c:v copy` vs `libx264`, `-ss` before `-i`, valid maps; m3u round-trip with unicode paths; store history/resume/completion/bookmarks/queue/loudness on temp dir (both sqlite and JSON fallback); `stripUserinfo('rtsp://u:p@h/x') === 'rtsp://h/x'`.
- [ ] Run `node test/unit.mjs` -> fail; implement; pass.

### Task 3: Tools, ASR, audio helpers

**Files:** `lib/tools.js`, `lib/asr.js`, `lib/audio.js`.

- [ ] `tools.js`: resolve ffmpeg/ffprobe (`bin/` then `ffmpeg-static`/`ffprobe-static`); `ffmpegProtocols()` (cached); `asrStatus()` (binary+model presence/size); `ensureAsr(onProgress)` downloads `whisper-bin-x64.zip` (release b5907) and `ggml-base-q5_1.bin` to `userData/tools/whisper/`, `.part` then rename, size/SHA-256 check constants (fill hashes once verified), extract with adm-zip.
- [ ] `asr.js`: `transcribe({ffmpeg, target, outBase, onProgress})` -> extract 16k mono wav, run whisper-cli `-m -f -l auto -osrt -of`, parse progress `NN%`, cancel kills child & cleans temp; resolve to `{srtPath}` or reject with stderr message.
- [ ] `audio.js`: `extractFrame(target, at, width, outJpeg)` and `measureLoudness(target, onDone)` (parse `I: -xx.x LUFS` from ebur128 summary), temp-file cleanup, cancellation.
- [ ] Engine test covers thumbnail jpeg + loudness number; ASR tests only when tools downloaded (optional `node test/asr.mjs` live test with SAPI-generated speech WAV if available).

### Task 4: HTTP server + stream sessions + engine test

**Files:** `lib/server.js`, `lib/stream.js`, `test/engine.mjs`.

- [ ] `server.js`: `createAppServer({rootDir, token, getState})` serves `public/` static, token-guarded `POST /api/*` JSON router and GET `/media`, `/thumb`, `/stream/:sid`; Range parsing helper unit-tested; `/media` supports Range 206 and HEAD; never serves outside rootDir.
- [ ] `stream.js`: `createStreamManager({ffmpeg})` with `play(opts) -> {sid, url, mode, baseTime, duration, live}`, `attach(sid, res)`, `kill(sid)`, `killAll()`, `status(sid)`; one active session; stable stderr tail; handles ffmpeg exit before data.
- [ ] Wire probe (real ffprobe), sidecar discovery, embedded subtitle extraction (`ffmpeg -i t -map 0:s:i -f srt -`), thumbnails with disk cache in `userData/thumbs`.
- [ ] `test/engine.mjs` (real ffmpeg + fixtures, temp state dir): probe direct.mp4/remux.mkv/transcode.avi shapes; mode decisions; GET `/media` full + Range (206, `content-range`), token missing 403; POST play direct/remux/transcode -> request `/stream/:sid` -> first bytes contain `ftyp`; seek baseTime reflected; `/thumb` returns JPEG (`FFD8FF`); sidecar list finds ext.srt/.ass/.vtt; embedded srt cues from remux.mkv; chapter list; loudness finite; kill leaves no ffmpeg process (check `tasklist` optional).
- [ ] Run `node test/engine.mjs` -> PASS.

### Task 5: Electron main + preload

**Files:** `main.js`, `preload.js`.

- [ ] Window: hidden title bar + overlay (theme-synced via `win.setTitleBarOverlay`), bounds persisted, min 380x520 default 1280x800, background color matching theme, icon `public/icon.png`, single instance lock, second-instance/argv opens files via `openPaths`.
- [ ] Register all IPC handlers from spec 3.8 (`window.saral` in preload, sandbox-safe). Native context menu built in main from validated action ids -> sends `menu-action`. Native dialogs (`openFiles` multi video/audio, `openSubtitles`, `openFolder` recursive scan, save M3U). `snapshot.save` writes PNG/JPG (sanitized filename, default `Pictures/Saral Player`, fallback userData) and returns path; `snapshot.copy` uses clipboard. Theme change updates overlay colours. Fullscreen/always-on-top toggles + events. `app://` navigation denied; window.open denied; app menu removed.
- [ ] Security: CSP header on served HTML; validate all IPC arg shapes; target validation (existing local file or allowed URL schemes).

### Task 6: Renderer design system + app shell (UI foundation)

**Files:** `public/index.html`, `public/css/tokens.css`, `public/css/app.css`, `public/css/player.css`, `public/js/ui.js`, `public/assets/fonts/inter.woff2` (from @fontsource-variable/inter), `public/assets/icons.svg` (built by `scripts/build-icons.mjs` from DM's phosphor regular/fill + own app mark `public/icon.svg|png`).

- [ ] Tokens per spec §4 (dark + light, `[data-theme="light"]`, radii, spacing, type scale, shadows, glass, motion, focus ring 2px accent + offset).
- [ ] Shell regions: `#library` (sidebar + content: Continue watching, Recents grid, empty drop zone, import/add buttons), `#player` (stage `<video>`, subtitles overlay, top bar, bottom control bar with custom seek slider, hover preview, chapter ticks, AB markers, transport, volume popover, right controls), `#sheet` host for panels, `#settings` dialog, `#shortcuts` dialog, `#toasts`, `#drop-overlay`, `#spinner`.
- [ ] Icons sprite: inline `<svg><use href="#i-...">`; ensure every interactive control has accessible name and `aria-*` state.
- [ ] Responsive rules: ≤1024 (tighter paddings), ≤768 (sidebar → top pills, sheets full width), ≤480 (compact transport, hide non-essential labels, single-column cards, no overflow 320).

### Task 7: Renderer playback core

**Files:** `public/js/main.js` (state + wiring), `public/js/player.js` (controller), `public/js/dsp.js`, `public/js/subs.js`, `public/js/library.js`.

- [ ] State store: `{route:'library'|'player', info, playlist, index, playing, time, duration, speed, volume, muted, loopMode, abLoop:{a,b}, tracks, subSlots, style, panel, theme, settings, bookmarks, history, asr}`; `emit/on`.
- [ ] Player controller: single `<video crossorigin>`; open(target or queue): probe -> poster/first frame -> choose direct/remux/transcode -> play; logical time `mode==='direct' ? video.currentTime : baseTime + video.currentTime`; seek(target): direct sets currentTime; stream POST play with start then swap src on `canplay`/`loadeddata`, keep `playing` intent, ignore stale loads via generation counter; events error/stalled/ended/waiting; media session metadata optional; resume seek on open from history; progress save every 5s + pause/unload; completion semantics; loop modes; A-B enforcement in rAF/timeupdate; frame step `pause(); time ± 1/fps`; speed clamp 0.25–4 with `preservesPitch=true`; track switch (audio -> remux session; subtitle -> sidecar/embedded extraction/ASR); size/aspect/rotate/flip/filter classes; keyboard map; click/double-click/wheel; snapshot (canvas drawImage -> blob -> `saral.snapshot.save`), copy frame; PiP detection + fallback; context menu state; drag-drop files/subtitles.
- [ ] DSP: Web Audio graph per spec §3.5; EQ presets; gain/boost; normalize loudness on load (cached); night mode; settings persistence; reattach on source kept single element.
- [ ] Subs renderer: rAF cue lookup for two slots with offsets; style CSS vars; HTML-escape cue text, render line breaks; hide when off; no aria-live.

### Task 8: Panels, settings, library interactions

**Files:** `public/js/panels.js`, `public/js/library.js`, `public/js/ui.js` additions.

- [ ] Library: continue watching cards (thumb, title, progress, resume time, minutes left, "Start over" menu), recents grid, search, remove/clear history, empty state with Open + Drop; folder open adds recursively to queue and plays first; drop overlay.
- [ ] Tracks & Subtitles sheet: audio radio list, primary/secondary selects (Off, sidecars, embedded text; bitmap disabled with "Bitmap (burn-in only)"), offsets ±, load subtitle, style controls (family, size, colour, outline, bg opacity, position), transcribe button with progress/cancel/status.
- [ ] Queue sheet: list with current marker, click play, drag reorder (+ keyboard move up/down buttons), remove, add files/folder/URL, shuffle, repeat cycle, save/open M3U.
- [ ] Bookmarks sheet: add at time (captures thumb, optional label prompt inline), list jump/rename/delete.
- [ ] Info sheet: metadata table, path, video/audio/sub streams, chapters, loudness; copy path.
- [ ] Settings dialog with tabs (Appearance: theme + system + reduce motion preview; Playback: resume, autoplay next, skip step, default speed, sidecar subs, subtitle language; Subtitles: style defaults; Audio: EQ enable/preset/bands, normalize, night mode, boost; Snapshots: folder, format PNG/JPG; Speech & tools: status, download, about versions/licenses; History: clear buttons). Focus trap + Esc + restore.
- [ ] Shortcuts dialog (`?`), toasts, URL open dialog input validation + honest error; native menu-action handling.

### Task 9: Electron smoke test

**Files:** `test/smoke.mjs`.

- [ ] Launch app with `playwright-core` `_electron.launch({args:['.'], env:{SARAL_USERDATA: tempDir, SARAL_TEST:'1'}})`, navigate local server URL; test hooks only in test mode (`SARAL_TEST` exposes `window.__test.open(path)` helper via renderer).
- [ ] Assertions: library empty state; open direct.mp4 plays (logical time advances ≥0.3 s), pause, seek, speed 2x + preservesPitch, frame step, A-B loop wraps, snapshot saved file exists, bookmark add/jump, subtitle sidecar shown in primary + second slot with offset, Esc closes sheet and focus returns, theme switch, history card after back, playlist add + next + reorder, transcode.avi opens and plays via transcode, multi-audio switch keeps position, keyboard shortcuts, no console errors/pageerrors.
- [ ] Run `npm.cmd test` -> all PASS.

### Task 10: Accessibility + visual QA + docs

**Files:** `test/a11y.mjs`, `test/shots.mjs`, `README.md`, `docs/screenshots/*`, `.ai/*` updates.

- [ ] `test/a11y.mjs`: axe-core 0 violations for: library empty dark/light, library populated dark/light, player controls visible dark/light, tracks sheet, queue sheet, bookmarks, info, settings each tab, shortcuts dialog, 375px small screen; overflow probe at 1440/1024/768/375; focus-visible checks. Fix all findings, re-run.
- [ ] `test/shots.mjs`: screenshots 1440x900 dark/light library + player (+ sheet open, settings, shortcuts), 1024x768, 768x1024, 375x812 into `docs/screenshots/`; visually inspect, fix layout/typography/spacing issues, re-shoot.
- [ ] Independent reviews: ui-visual-designer + product-ux-designer on screenshots/implementation; apply high-value fixes; re-verify. a11y engineer pass if needed.
- [ ] README (features, run/test, shortcuts, honest limits, ffmpeg/whisper licences), update `.ai/PROJECT_STATE.md`, `.ai/ARCHITECTURE.md`, `.ai/TASK_QUEUE.md`, append `.ai/DECISIONS.md`.
- [ ] Final `npm.cmd test` + `node test/a11y.mjs` evidence, report truthfully.
