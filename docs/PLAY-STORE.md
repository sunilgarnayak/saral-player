# Saral Player — Android app (Google Play)

Companion Android app, built for Google Play from this repository.

## What it does (v1.0.0)
- **Live TV**: the public iptv-org India lineup, searchable, played through Google's Media3/ExoPlayer (HLS + hardware decoding).
- **Local media**: open any video/audio file on the device; playback uses the device's hardware decoders.
- No ads, no tracking, no accounts. yt-dlp link resolution is **not included** — Google Play policy does not allow it. (The Windows edition keeps it.)

## What publishing on Google Play requires (human steps)
1. A Google Play Console account (one-time $25) + identity verification.
2. Upload the signed AAB from the CI build: Actions → android → download `SaralPlayer-PlayUpload.aab`.
3. Store listing copy is below; graphics: the launcher icon (already in the app) and a 1024×500 feature graphic you can generate from `build/icon.png`.
4. Content rating questionnaire: media player, no user-generated content sharing, no ads.
5. Data safety: **no data collected or shared**; the only network use is fetching the public iptv-org playlist.
6. Privacy policy URL (required by Play Console): https://github.com/sunilgarnayak/saral-player/blob/master/PRIVACY.md

## Signing
`android/keystore/upload.jks` (alias `saralplayer`, store/key password `saral-upload`) is the **Play upload key**. It is committed so CI produces a signed AAB. Before you get real users, generate your own private upload key (`keytool -genkeypair ...`) and either build locally with it or store it as the `SARAL_KEYSTORE` secret — with Play App Signing, Google keeps the production key, so the upload key can be reset later if needed.

## Play policy notes baked into the plan
- No downloaded/executed code; FFmpeg-style binaries are replaced on Android by Media3's native pipeline.
- No YouTube downloading (policy).
- Live TV lists come from the public iptv-org project and credit it.
