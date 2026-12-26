# Third-party licences shipped with Saral Player

Saral Player itself is (c) Saral Software Suite. It bundles and depends on these projects; this file summarises them for convenience — the authoritative texts are in the linked sources and the files listed where present.

| Component | Use | Licence | Where |
|---|---|---|---|
| FFmpeg / FFProbe (`bin/ffmpeg.exe`, `bin/ffprobe.exe`) | Media decoding, remuxing, transcoding, thumbnails | GPL-3.0 build from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds) (master, win64-gpl; includes rtsp/srt/rist, NVENC/QSV/AMF hardware encoders). Source: https://github.com/BtbN/FFmpeg-Builds | `bin/` |
| Electron + Chromium (`Saral Player.exe` runtime) | Application shell, media playback, UI rendering | MIT (Electron); Chromium licences in `LICENSES.chromium.html` next to the executable | app folder |
| adm-zip | Unpacking the optional speech-to-subtitles download | MIT | https://github.com/cthackers/adm-zip |
| whisper.cpp (downloaded on first use, not shipped) | Optional on-device speech-to-subtitles | MIT | https://github.com/ggml-org/whisper.cpp |
| ggml-base-q5_1 model (downloaded on first use) | Speech recognition weights | MIT (ggml-org/whisper.cpp assets) | Hugging Face |
| iptv-org/iptv lineups (fetched, cached) | Live TV channel lists | Unlicense | https://github.com/iptv-org/iptv |
| yt-dlp (optional download, not shipped) | Resolves video-site links (YouTube etc.) into playable streams | Unlicense | https://github.com/yt-dlp/yt-dlp |
| Phosphor Icons (`public/assets/icons.svg`, built from @phosphor-icons/core) | Interface icons | MIT | https://phosphoricons.com |
| Inter Variable (`public/assets/fonts`) | Interface typeface | SIL Open Font License 1.1 | https://rsms.me/inter |

Notes:
- The bundled FFmpeg is a GPL-3.0 build (BtbN). GPL applies to FFmpeg itself; as separate programs invoked via their command line, Saral Player and FFmpeg are commonly treated as an aggregate — if you redistribute, keep this file, the FFmpeg licence text, and offer the corresponding source (the build is reproducible from the BtbN repository).
- Codec patents: using FFmpeg to decode/transcode certain formats may require patents licences in some jurisdictions. You are responsible for compliance in your use.
- Saral Player hosts no media. Live TV channels are third-party public streams listed by the community; availability and legality vary by channel and country.
