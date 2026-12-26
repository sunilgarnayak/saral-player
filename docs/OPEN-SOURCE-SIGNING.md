# Free code signing for Saral Player (SignPath Foundation route)

SignPath Foundation gives **free, publicly trusted code-signing certificates** to open-source
projects. A build signed through it downloads and installs with **no SmartScreen warning**.
This file is the exact checklist to switch the release build from the local self-signed
certificate to SignPath.

## What is already wired up in this repo

- `LICENSE.md` — MIT (SignPath requires an OSI-approved licence).
- `.github/workflows/release.yml` — builds the portable folder, the zip and the NSIS installer
  on `windows-latest`, then submits the installer to SignPath **if** the repository has the
  SignPath secrets configured. Without secrets it still produces unsigned artifacts, so the
  workflow works before the Foundation approves the project.
- `scripts/package.mjs` — signs locally with signtool when `SARAL_SIGN_PFX` +
  `SARAL_SIGN_PFX_PASS` are set (fallback: self-signed). This stays useful for test builds.

## Your three manual steps

1. **Publish the repo.** Create a **public GitHub repository** containing this folder
   (`saral-player/`) under MIT. The project name, description and the repo being public are
   what SignPath Foundation reviews.
2. **Apply to SignPath Foundation.** Fill in the open-source project application at
   `https://signpath.org/open-source` (free). After approval you get an organisation ID,
   a project slug and a signing policy slug on `app.signpath.io`.
3. **Add four repository secrets** (Settings → Secrets and variables → Actions):
   - `SIGNPATH_API_TOKEN` — the CI token from SignPath
   - `SIGNPATH_ORGANIZATION_ID`
   - `SIGNPATH_PROJECT_SLUG` (e.g. `saral-player`)
   - `SIGNPATH_SIGNING_POLICY_SLUG` (e.g. `release-signing`)

Then push a tag (`git tag v0.3.0 && git push --tag`). GitHub Actions builds and **SignPath
signs the installer**, and the signed `Saral Player Setup <version>.exe` is attached to the
GitHub release.

## Reproducibility note (SignPath requirement)

SignPath Foundation verifies that the artifact comes from the published sources. The
workflow pins Electron (`45.8.2` via `package-lock.json`) and npm's lockfile. The bundled
FFmpeg currently uses BtbN's `latest` alias — for fully reproducible releases pin the
`FFMPEG_URL` at the top of `.github/workflows/release.yml` to a dated BtbN build asset
(e.g. `ffmpeg-n8.0-latest-win64-gpl-20261226.zip`) and record its SHA-256 in the checksum
step. The workflow already prints SHA-256 for every artifact.

## Alternative (paid, no GitHub needed)

Buy an OV/EV code-signing certificate from any CA, then build locally with:

```
set SARAL_SIGN_PFX=path\to\cert.pfx
set SARAL_SIGN_PFX_PASS=****
npm run package
```

`scripts/package.mjs` signs both the portable EXE and the installer with it automatically.
