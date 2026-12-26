// Electron helper for scripts/make-icon.mjs: renders the Saral Player brand icon
// (Cinema Quiet: dark rounded square + violet gradient play glyph) on a transparent
// canvas at each requested size. Run as: electron scripts/icon-worker.cjs <outDir>
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const outDir = process.argv.slice(2)[0];
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 560, height: 560, webPreferences: { nodeIntegration: true, contextIsolation: false } });
  await win.loadURL('data:text/html,<canvas id="c"></canvas>');
  const sizes = [16, 24, 32, 48, 64, 128, 256, 512];
  for (const size of sizes) {
    const b64 = await win.webContents.executeJavaScript(`(() => {
      const s = ${size};
      const c = document.getElementById('c'); c.width = s; c.height = s;
      const x = c.getContext('2d');
      const k = s / 512;
      // Cinema Quiet canvas: dark rounded square with a hairline edge.
      const m = 8 * k, w = s - 2 * m, r = 112 * k;
      x.beginPath(); x.roundRect(m, m, w, w, r);
      const bg = x.createLinearGradient(m, m, m + w, m + w);
      bg.addColorStop(0, '#171922'); bg.addColorStop(1, '#0A0B10');
      x.fillStyle = bg; x.fill();
      x.lineWidth = 2 * k; x.strokeStyle = '#2A2D37'; x.stroke();
      // Play glyph: white-to-silver gradient with rounded joins, optically centered.
      const ox = 212 * k, oy = 160 * k, h = 192 * k, half = 96 * k;
      const t = new Path2D();
      t.moveTo(ox, oy); t.lineTo(ox + h, oy + half); t.lineTo(ox, oy + 2 * half); t.closePath();
      x.lineJoin = 'round'; x.lineWidth = 44 * k;
      const pg = x.createLinearGradient(ox, oy, ox + h, oy + 2 * half);
      pg.addColorStop(0, '#FFFFFF'); pg.addColorStop(1, '#B9BDC9');
      x.strokeStyle = pg; x.fillStyle = pg;
      x.stroke(t); x.fill(t);
      return c.toDataURL('image/png').split(',')[1];
    })()`);
    fs.writeFileSync(path.join(outDir, `icon-${size}.png`), Buffer.from(b64, 'base64'));
  }
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
