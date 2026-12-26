'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const SVG_PATH = path.join(PROJECT_ROOT, 'public', 'icon.svg');
const PNG_PATH = path.join(PROJECT_ROOT, 'public', 'icon.png');
const ICO_PATH = path.join(PROJECT_ROOT, 'assets', 'icon.ico');
const RENDER_SIZES = [16, 24, 32, 48, 64, 128, 256, 512];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

function buildIcoBuffer(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // image type: icon
  header.writeUInt16LE(entries.length, 4);

  const dirEntries = [];
  let offset = 6 + entries.length * 16;
  const payloads = [];

  for (const { size, buffer } of entries) {
    const dir = Buffer.alloc(16);
    dir.writeUInt8(size >= 256 ? 0 : size, 0); // width (0 means 256)
    dir.writeUInt8(size >= 256 ? 0 : size, 1); // height (0 means 256)
    dir.writeUInt8(0, 2); // color palette
    dir.writeUInt8(0, 3); // reserved
    dir.writeUInt16LE(1, 4); // color planes
    dir.writeUInt16LE(32, 6); // bits per pixel
    dir.writeUInt32LE(buffer.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirEntries.push(dir);
    payloads.push(buffer);
    offset += buffer.length;
  }

  return Buffer.concat([header, ...dirEntries, ...payloads]);
}

async function runInsideElectron() {
  const { app, BrowserWindow } = require('electron');
  app.disableHardwareAcceleration();
  await app.whenReady();

  const win = new BrowserWindow({
    width: 600,
    height: 600,
    show: false,
    transparent: true,
    frame: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  try {
    const svgText = fs.readFileSync(SVG_PATH, 'utf8');
    const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from(svgText, 'utf8').toString('base64')}`;

    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><html><body style="margin:0;background:transparent;"></body></html>`));

    const dataBySize = await win.webContents.executeJavaScript(`
      (async () => {
        const src = ${JSON.stringify(svgDataUrl)};
        const sizes = ${JSON.stringify(RENDER_SIZES)};
        const img = new Image();
        await new Promise((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = (e) => reject(new Error('Failed to load icon.svg'));
          img.src = src;
        });

        // First rasterize high-res 1024px base for clean supersampled downscaling
        const hi = document.createElement('canvas');
        hi.width = 1024;
        hi.height = 1024;
        const hctx = hi.getContext('2d');
        hctx.clearRect(0, 0, 1024, 1024);
        hctx.imageSmoothingEnabled = true;
        hctx.imageSmoothingQuality = 'high';
        hctx.drawImage(img, 0, 0, 1024, 1024);

        const out = {};
        for (const s of sizes) {
          // Step-down halve for sharper small icons
          let cur = hi;
          while (cur.width > s * 2) {
            const nextSize = Math.max(s, Math.floor(cur.width / 2));
            const tmp = document.createElement('canvas');
            tmp.width = nextSize;
            tmp.height = nextSize;
            const tctx = tmp.getContext('2d');
            tctx.imageSmoothingEnabled = true;
            tctx.imageSmoothingQuality = 'high';
            tctx.drawImage(cur, 0, 0, nextSize, nextSize);
            cur = tmp;
          }
          const c = document.createElement('canvas');
          c.width = s;
          c.height = s;
          const ctx = c.getContext('2d');
          ctx.clearRect(0, 0, s, s);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(cur, 0, 0, s, s);
          out[String(s)] = c.toDataURL('image/png').replace(/^data:image\\/png;base64,/, '');
        }
        return out;
      })()
    `);

    const png512 = Buffer.from(dataBySize['512'], 'base64');
    fs.mkdirSync(path.dirname(PNG_PATH), { recursive: true });
    fs.writeFileSync(PNG_PATH, png512);

    const icoEntries = ICO_SIZES.map((size) => ({
      size,
      buffer: Buffer.from(dataBySize[String(size)], 'base64'),
    }));
    const icoBuf = buildIcoBuffer(icoEntries);
    fs.mkdirSync(path.dirname(ICO_PATH), { recursive: true });
    fs.writeFileSync(ICO_PATH, icoBuf);

    // Validate generated ICO via resedit/cjs
    const { load } = require('resedit/cjs');
    const resedit = await load();
    const parsed = resedit.Data.IconFile.from(icoBuf);
    if (!parsed || !Array.isArray(parsed.icons) || parsed.icons.length !== ICO_SIZES.length) {
      throw new Error(`resedit ICO validation failed: expected ${ICO_SIZES.length} icons, got ${parsed && parsed.icons ? parsed.icons.length : 0}`);
    }

    console.log(`[generate-icons] Wrote ${PNG_PATH} (${png512.length} bytes)`);
    console.log(`[generate-icons] Wrote ${ICO_PATH} (${icoBuf.length} bytes, sizes: ${ICO_SIZES.join(', ')})`);
    console.log(`[generate-icons] Verified ICO with resedit (${parsed.icons.length} entries)`);
  } finally {
    if (!win.isDestroyed()) win.destroy();
    app.quit();
  }
}

if (process.versions && process.versions.electron) {
  runInsideElectron().catch((err) => {
    console.error('[generate-icons] FAILED:', err);
    process.exit(1);
  });
} else {
  let electronBin = '';
  try {
    electronBin = require('electron');
  } catch (err) {
    console.error('[generate-icons] Local electron package not found:', err.message);
    process.exit(1);
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const res = spawnSync(electronBin, [__filename], {
    cwd: PROJECT_ROOT,
    env,
    stdio: 'inherit',
  });
  process.exit(res.status == null ? 1 : res.status);
}
