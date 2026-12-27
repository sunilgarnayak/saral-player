# Saral Player

A best-in-class Windows video and audio player for the Saral Software Suite: VLC-class format coverage through a bundled FFmpeg engine, wrapped in a calm, Apple-inspired interface. Offline-first — no accounts, no telemetry, no ads.

![Library](docs/screenshots/library-dark.png)

## Highlights

- **Plays nearly everything.** Direct play for native formats (MP4/WebM/MKV + H.264/VP9/AV1 and AAC/MP3/Opus/FLAC/Vorbis); automatic **remux** (video copied, audio converted only when needed) or **transcode** (H.264 + AAC) for everything else, served as low-latency fMP4 over a token-guarded localhost server. Transcodes automatically use your GPU encoder (**NVENC / Quick Sync / AMF** — detected by actually initialising one on your hardware) and fall back to software if it ever fails; a failing remux of a broken file is retried with full decoding, VLC-style.
- **yt-dlp superpowers.** Paste a link from YouTube and 1000+ other sites — if FFmpeg can't open it directly, the optional free **yt-dlp** helper (downloaded once, runs locally) resolves it into a playable stream. VLC can't do this.
- **Live TV.** One-click lineups from the public [iptv-org/iptv](https://github.com/iptv-org/iptv) project (Unlicense): countries, categories, and the worldwide list. Group filters, channel search, a channel switcher sheet in the player, and `N` / `Shift+N` to zap. Per-channel `http-user-agent` / referrer options from playlists are honoured and never logged.
- **Subtitles.** SRT / WebVTT / ASS-SSA sidecars (auto-discovered), embedded text tracks, dual subtitle slots with independent offsets, a shared style editor, and optional **speech-to-subtitles** (on-device whisper.cpp, downloaded only on demand).
- **Audio.** 10-band EQ with presets, volume boost to 200%, night mode, LUFS loudness normalisation (measured once, cached), pitch-preserving speed 0.25–4×.
- **A real library.** Continue watching with progress thumbnails, recents, music view, search, bookmarks, queues, and saved playlists (with M3U import/export).
- **Player niceties.** Hover-scrub thumbnails, A–B loop, chapter jumps, snapshots and copy-frame, picture-in-picture, always-on-top, aspect/rotation/flip, colour-look presets, recent-URL suggestions in the Open URL dialog.
- **Transparent about itself.** Settings → Speech & tools shows exact versions, engine paths, and stream protocols, with one-click **Copy diagnostics** for bug reports; `THIRD-PARTY.md` ships the full licence story.

## Run

**Portable install (recommended, no Node needed):** run the single-file installer **`Saral Player Setup <version>.exe`** — per-user, no admin, Start-menu/Desktop shortcuts and an uninstaller included (`--` it keeps your library data on uninstall). Or extract `Saral-Player-<version>-portable.zip` and run `Saral Player.exe`. Build both with `npm run package` (add `--shortcut` for a Desktop shortcut without installing).

**From source:**

```
npm install
npm run fixtures   # optional: generates small test media into test/fixtures
npm start
```

Requires Node 22+ and Windows 10/11. `bin/ffmpeg.exe` and `bin/ffprobe.exe` ship with the app (GPL build from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds)): **rtsp**, rtmp, srt, sftp, HLS/DASH and everything FFmpeg natively reads. SMB/NAS files open as Windows UNC paths (`\\server\share\file.mkv`). Links from video sites are resolved by the optional **yt-dlp** helper (downloaded on demand, runs locally). DVD folders (`VIDEO_TS`) and Blu-ray `.m2ts` streams play via their title files — disc menus are not supported.

## Android companion app

The same Cinema Quiet player for Android (Google Play): **Live TV** from the public iptv-org lineup and **local files**, played through Media3/ExoPlayer with hardware decoding — no ads, no accounts, no tracking, and no yt-dlp (Play policy). A debug APK (`SaralPlayer-debug.apk`) is attached to every [release](https://github.com/sunilgarnayak/saral-player/releases); `SaralPlayer-PlayUpload.aab` is the signed Play upload bundle and the publishing checklist is in `docs/PLAY-STORE.md`.

Screenshots below are captured on the Pixel 5 and Pixel C emulators in CI (`android.yml`):

| Phone · Live TV | Phone · Player | Tablet · Live TV |
|---|---|---|
| ![Phone Live TV](docs/screenshots/android/phone-live-list.png) | ![Phone Player](docs/screenshots/android/phone-player.png) | ![Tablet Live TV](docs/screenshots/android/tablet-live-list.png) |

## Tests

```
npm test          # unit (31) + live TV engine (6) + engine (17) + Electron smoke (15)
npm run test:a11y # axe-core scan, dark+light, 1440→375 overflow probe
npm run shots     # captures docs/screenshots
```

## Keyboard shortcuts

| Key | Action | Key | Action |
|---|---|---|---|
| Space / K | Play / pause | ← / → | Back / forward (setting, default 10 s) |
| Shift + ← / → | Previous / next chapter | Alt + ← / → | Back / forward 3 s |
| Ctrl + ← / → | Back / forward 60 s | J | Back 30 s |
| ↑ / ↓ | Volume | M | Mute |
| N / Shift+N | Next / previous in queue (zaps Live TV) | P | Previous in queue |
| E / Shift+E | Frame step forward / back | L | Repeat off / all / one |
| V | Cycle subtitle tracks | H / G | Subtitle delay + / − 50 ms |
| C | Subtitles on/off | T | Tracks & subtitles panel |
| B / Shift+B | Bookmarks / add bookmark | [ / ] / \ | A–B loop set A / set B / clear |
| F | Fullscreen | Shift+P | Picture in picture |
| Shift+S | Snapshot | Q / I | Queue / media info |
| , / . · − / + · = | Slower / faster · normal 1× | ? or / | This shortcut list |
| S | Stop and return to the library | Home / End | Start / end of file |
| Ctrl+O | Open files | Esc | Leave fullscreen → close panel → back to library |

## Privacy

Everything runs locally. The only outbound requests are: Live TV lineups from `iptv-org.github.io`, the optional whisper.cpp download (GitHub + Hugging Face, only when you click the download button), and the media URLs you open yourself. No analytics, ever.

## Licences & attribution

- Saral Player code: Saral Software Suite.
- FFmpeg/ffprobe binaries: [FFmpeg](https://ffmpeg.org) under GPL-3.0 (win64-gpl build from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds)); see `THIRD-PARTY.md`. Patents may apply to some codecs in some jurisdictions.
- whisper.cpp binaries & models: MIT / Apache-2.0 model weights (ggml-org).
- Live TV lineups: [iptv-org/iptv](https://github.com/iptv-org/iptv), Unlicense. Channels are community-listed public streams; availability, legality, and geo-restrictions vary by channel and country. Saral Player hosts nothing.

## Known limits (v0.3)

- Windows only; auto-update channel not wired yet.
- Blu-ray **menus** are not supported (no libbluray) — Blu-ray folder streams (`.m2ts`) and DVD title files (`VTS_*.VOB`) play directly.
- Hardware encoding needs an NVIDIA (NVENC), Intel (Quick Sync) or AMD (AMF) GPU; the app detects it by initialising one frame and silently falls back to software.
- Bitmap subtitles (PGS/DVB/VOBSUB) are listed but not rendered as text.
- Live streams can't be seeked; snapshots/copy-frame are disabled for URLs whose frames can't be drawn back (CORS-tainted canvas).
- No casting, recording, online subtitle search, or plugins/skins.
