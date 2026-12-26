// Packages Saral Player as a portable Windows desktop build:
//   release/Saral Player/Saral Player.exe   (runnable folder)
//   release/Saral-Player-<version>-portable.zip
// Uses the Electron binary already installed in node_modules; no external packaging tool.
// Optional: `node scripts/package.mjs --shortcut` also creates a Desktop shortcut.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const electronDir = join(root, 'node_modules', 'electron', 'dist');
if (!existsSync(join(electronDir, 'electron.exe'))) {
  console.error('Electron binary not found. Run `npm install` first (install scripts allowed).');
  process.exit(1);
}
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const release = join(root, 'release');
const appDir = join(release, 'Saral Player');
const resources = join(appDir, 'resources', 'app');
rmSync(appDir, { recursive: true, force: true });
mkdirSync(resources, { recursive: true });

// 1. Electron runtime.
const exeName = 'Saral Player.exe';
for (const name of ['electron.exe', 'ffmpeg.dll', 'icudtl.dat', 'libEGL.dll', 'libGLESv2.dll', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll', 'chrome_100_percent.pak', 'chrome_200_percent.pak', 'resources.pak', 'electron_wer.dll', 'd3dcompiler_47.dll', 'dxcompiler.dll', 'dxil.dll', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'LICENSE', 'LICENSES.chromium.html', 'version']) {
  const src = join(electronDir, name);
  if (existsSync(src)) cpSync(src, join(appDir, name === 'electron.exe' ? exeName : name));
}
if (existsSync(join(electronDir, 'locales'))) cpSync(join(electronDir, 'locales'), join(appDir, 'locales'), { recursive: true });

// 2. App code, UI, bundled media engine, licence notes.
const copy = (rel) => { const src = join(root, rel); if (existsSync(src)) cpSync(src, join(resources, rel), { recursive: true }); };
for (const rel of ['main.js', 'preload.cjs', 'lib', 'public', 'bin', 'THIRD-PARTY.md']) copy(rel);
writeFileSync(join(resources, 'package.json'), JSON.stringify({
  name: pkg.name, productName: pkg.productName, version: pkg.version,
  private: true, type: 'module', main: 'main.js',
}, null, 2));

// 3. Runtime-only npm dependencies (adm-zip is used by the optional speech-tool unpacker).
const nm = join(root, 'node_modules');
const prod = join(resources, 'node_modules');
mkdirSync(prod, { recursive: true });
for (const d of ['adm-zip']) {
  const src = join(nm, d);
  if (existsSync(src)) cpSync(src, join(prod, d), { recursive: true, dereference: true });
}

// 2a. Brand the executable with the app icon + version info (rcedit), so Explorer,
// taskbar and shortcuts all show the Saral Player mark instead of Electron's.
const exePath = join(appDir, exeName);
const rcedit = join(root, 'tools', 'rcedit-x64.exe');
const iconIco = join(root, 'build', 'icon.ico');
if (!existsSync(iconIco)) spawnSync(process.execPath, [join(root, 'scripts', 'make-icon.mjs')], { stdio: 'inherit' });
if (existsSync(rcedit) && existsSync(iconIco)) {
  cpSync(iconIco, join(appDir, 'icon.ico'));
  // rcedit can fail with "unable to commit changes" right after the big copy; retry.
  let rr;
  for (let attempt = 0; attempt < 3; attempt++) {
    rr = spawnSync(rcedit, [exePath,
      '--set-icon', iconIco,
      '--set-version-string', 'FileDescription', 'Saral Player',
      '--set-version-string', 'ProductName', 'Saral Player',
      '--set-version-string', 'CompanyName', 'Saral Software Suite',
    ], { encoding: 'utf8', windowsHide: true });
    if (rr.status === 0) break;
    spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 700'], { windowsHide: true });
  }
  console.log(rr.status === 0 ? 'EXE ICON OK (rcedit)' : 'rcedit warning: ' + ((rr.stderr || rr.stdout || '').trim().slice(0, 200)));
} else console.warn('Icon branding skipped (rcedit or build/icon.ico missing).');

// 2b. Authenticode signing with signtool (Windows SDK). Uses your real certificate when
// SARAL_SIGN_PFX + SARAL_SIGN_PFX_PASS are set; otherwise the local self-signed "Saral Player"
// code-signing certificate (created on first run) so the build is properly signed.
// (Self-signed does not remove SmartScreen for strangers — for public distribution buy an
// OV/EV certificate and set the two environment variables.)
function signFile(file) {
  const found = spawnSync('powershell', ['-NoProfile', '-Command',
    "Get-ChildItem 'C:\\Program Files (x86)\\Windows Kits\\10\\bin' -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName"],
    { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const signtool = (found.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop();
  if (!signtool) return { ok: false, why: 'signtool.exe not found (install the Windows SDK)' };
  const selfSigned = !process.env.SARAL_SIGN_PFX;
  const args = ['sign', '/fd', 'SHA256', '/tr', 'http://timestamp.digicert.com', '/td', 'SHA256'];
  if (selfSigned) args.push('/n', 'Saral Player');
  else args.push('/f', process.env.SARAL_SIGN_PFX, '/p', process.env.SARAL_SIGN_PFX_PASS || '');
  args.push(file);
  let r = spawnSync(signtool, args, { encoding: 'utf8', timeout: 180000 });
  if (r.status !== 0) { // timestamp service unreachable — sign without timestamping
    const args2 = args.filter((a, i) => !(a === '/tr' || a === '/td' || args[i - 1] === '/tr' || args[i - 1] === '/td'));
    r = spawnSync(signtool, args2, { encoding: 'utf8', timeout: 180000 });
  }
  const out = ((r.stdout || '') + '\n' + (r.stderr || '')).trim();
  if (r.status !== 0 || !/success/i.test(out)) return { ok: false, why: out.slice(0, 400) };
  return { ok: true, selfSigned };
}
try {
  const signed = signFile(exePath);
  if (!signed.ok) console.warn('Signing warning: ' + signed.why);
  else {
    console.log('SIGNED OK (' + (signed.selfSigned ? 'self-signed "Saral Player" certificate' : 'your SARAL_SIGN_PFX certificate') + ')');
    // Export the public cert so machines can trust a self-signed build locally.
    const ps = `$c = Get-ChildItem Cert:\\CurrentUser\\My -CodeSigningCert | Where-Object { $_.Subject -like '*Saral Player*' } | Select-Object -First 1; if ($c) { Export-Certificate -Cert $c -FilePath '${join(appDir, 'SaralPlayer-signing-cert.cer').replace(/'/g, "''")}' | Out-Null; 'CERT-EXPORT OK' }`;
    const ex = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    if (signed.selfSigned) {
      console.log('NOTE: self-signed certificate. Trust locally with:\n  certutil -addstore -f TrustedPeople "' + join(appDir, 'SaralPlayer-signing-cert.cer') + '"\nFor public distribution set SARAL_SIGN_PFX + SARAL_SIGN_PFX_PASS with a real OV/EV certificate.');
    } else if (/CERT-EXPORT OK/.test(ex.stdout || '')) console.log('Signing certificate exported to SaralPlayer-signing-cert.cer');
  }
} catch (e) {
  console.warn('Signing skipped: ' + (e && e.message));
}

// 4. Zip it.
const zipPath = join(release, `Saral-Player-${pkg.version}-portable.zip`);
rmSync(zipPath, { force: true });
const zipped = spawnSync('powershell', ['-NoProfile', '-Command',
  `Compress-Archive -Path '${appDir}\\*' -DestinationPath '${zipPath}' -Force`], { stdio: 'inherit' });

const sizeOf = (p) => { try { return (statSync(p).size / 1048576).toFixed(1) + ' MB'; } catch { return '?'; } };
console.log('PACKAGE OK ->', appDir);
console.log('ZIP ->', zipPath, existsSync(zipPath) ? `(${sizeOf(zipPath)})` : (zipped.status !== 0 ? 'FAILED' : ''));

// 5. Single-file installer (one EXE to share): NSIS, per-user, no admin required.
const makensis = 'C:\\Program Files (x86)\\NSIS\\makensis.exe';
if (existsSync(makensis)) {
  const nsiDir = join(root, 'installer');
  mkdirSync(nsiDir, { recursive: true });
  const nsi = join(nsiDir, 'installer.nsi');
  const setupOut = join(release, `Saral Player Setup ${pkg.version}.exe`);
  // The NSI template lives in installer/template.nsi (plain file — no JS escaping); only @@VERSION@@ is substituted.
  writeFileSync(nsi, readFileSync(join(nsiDir, 'template.nsi'), 'utf8').replaceAll('@@VERSION@@', pkg.version));
  console.log('Building installer (this compresses ~282 MB, takes a few minutes)…');
  const mk = spawnSync(makensis, [nsi], { cwd: root, encoding: 'utf8', timeout: 1800000 });
  if (mk.status !== 0) {
    console.warn('Installer build FAILED: ' + ((mk.stderr || '') + (mk.stdout || '')).split('\n').filter((l) => /error|fail/i.test(l)).slice(-3).join(' | ').slice(0, 400));
  } else {
    console.log('SETUP ->', setupOut);
    const sig = signFile(setupOut);
    console.log(sig.ok ? 'SETUP SIGNED OK' : 'Setup signing warning: ' + sig.why);
  }
} else {
  console.warn('NSIS not found — skipping the single-file installer (portable folder + zip were still built).');
}

// 6. Optional Desktop shortcut.
if (process.argv.includes('--shortcut')) {
  const sc = spawnSync('powershell', ['-NoProfile', '-Command',
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut("$env:USERPROFILE\\Desktop\\Saral Player.lnk");` +
    `$s.TargetPath = '${join(appDir, exeName)}'; $s.WorkingDirectory = '${appDir}'; $s.IconLocation = '${join(appDir, exeName)}'; $s.Save()`], { stdio: 'inherit' });
  console.log(sc.status === 0 ? 'Desktop shortcut created.' : 'Shortcut creation failed.');
}
