// Builds the tiny WEB installer (Saral Player Web Setup.exe): downloads the portable
// payload from the GitHub release and installs it. Signs the result. Fast — no payload locally.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const release = join(root, 'release');
mkdirSync(release, { recursive: true });
const makensis = 'C:\\Program Files (x86)\\NSIS\\makensis.exe';
if (!existsSync(makensis)) { console.error('NSIS not found'); process.exit(1); }

const zipUrl = `https://github.com/sunilgarnayak/saral-player/releases/download/v${pkg.version}/Saral-Player-${pkg.version}-portable.zip`;
const nsi = join(root, 'installer', 'web-setup.nsi');
const nsiBuilt = join(root, 'installer', 'web-setup-built.nsi');
writeFileSync(nsiBuilt, readFileSync(nsi, 'utf8').replaceAll('@@VERSION@@', pkg.version).replaceAll('@@ZIPURL@@', zipUrl));

const setupOut = join(release, `Saral Player Web Setup ${pkg.version}.exe`);
const mk = spawnSync(makensis, [nsiBuilt], { cwd: root, encoding: 'utf8', timeout: 600000 });
if (mk.status !== 0) {
  console.error('Web installer build FAILED: ' + ((mk.stderr || '') + (mk.stdout || '')).split('\n').filter((l) => /error|fail/i.test(l)).slice(-3).join(' | ').slice(0, 500));
  process.exit(1);
}

// Sign it (same policy as package.mjs: SARAL_SIGN_PFX/PASS when set, else the local self-signed cert).
const found = spawnSync('powershell', ['-NoProfile', '-Command',
  "Get-ChildItem 'C:\\Program Files (x86)\\Windows Kits\\10\\bin' -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName"],
  { encoding: 'utf8', windowsHide: true, timeout: 60000 });
const signtool = (found.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop();
if (signtool) {
  const args = ['sign', '/fd', 'SHA256', '/tr', 'http://timestamp.digicert.com', '/td', 'SHA256'];
  if (process.env.SARAL_SIGN_PFX) args.push('/f', process.env.SARAL_SIGN_PFX, '/p', process.env.SARAL_SIGN_PFX_PASS || '');
  else args.push('/n', 'Saral Player');
  args.push(setupOut);
  let r = spawnSync(signtool, args, { encoding: 'utf8', timeout: 180000 });
  if (r.status !== 0) r = spawnSync(signtool, args.filter((a, i) => !(a === '/tr' || a === '/td' || args[i - 1] === '/tr' || args[i - 1] === '/td')), { encoding: 'utf8', timeout: 180000 });
  const ok = r.status === 0 && /success/i.test((r.stdout || '') + (r.stderr || ''));
  console.log(ok ? 'WEB SETUP SIGNED OK' : 'Web setup signing warning: ' + ((r.stdout || '') + (r.stderr || '')).slice(0, 300));
} else console.warn('signtool not found - web setup left unsigned');

const mb = (statSync(setupOut).size / 1048576).toFixed(2);
console.log('WEB SETUP OK ->', setupOut, `(${mb} MB)`);
