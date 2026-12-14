import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(desktopDir, '../..');
const bundledDir = path.join(desktopDir, 'bundled');
const buildDir = path.join(desktopDir, 'build');

// Resolve esbuild from monorepo root node_modules
const require = createRequire(path.join(rootDir, 'package.json'));
const esbuild = require('esbuild');

/**
 * Generates a crisp 256x256 RGBA PNG icon (InkDrop cobalt circle + white ink droplet)
 * without requiring external image tooling.
 */
function generateInkDropPng(size = 256) {
  const pixels = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const cornerRadius = size * 0.22;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      // Rounded square mask
      const dx = Math.max(0, Math.abs(x - cx) - (cx - cornerRadius));
      const dy = Math.max(0, Math.abs(y - cy) - (cy - cornerRadius));
      const inBox = dx * dx + dy * dy <= cornerRadius * cornerRadius;
      if (!inBox) {
        pixels[idx + 3] = 0;
        continue;
      }

      // Cobalt gradient background (#1D4ED8 -> #0F766E)
      const t = (x + y) / (2 * size);
      let r = Math.round(29 * (1 - t) + 15 * t);
      let g = Math.round(78 * (1 - t) + 118 * t);
      let b = Math.round(216 * (1 - t) + 110 * t);

      // White droplet shape in center
      const nx = (x - cx) / (size * 0.27);
      const ny = (y - cy) / (size * 0.34);
      const inBottomCircle = nx * nx + (ny - 0.25) * (ny - 0.25) <= 0.62 * 0.62;
      const inTopCone =
        ny >= -0.82 && ny <= 0.28 && Math.abs(nx) <= ((ny + 0.82) / 1.1) * 0.62;

      if (inBottomCircle || inTopCone) {
        r = 255;
        g = 255;
        b = 255;
      }

      pixels[idx] = r;
      pixels[idx + 1] = g;
      pixels[idx + 2] = b;
      pixels[idx + 3] = 255;
    }
  }

  // Encode PNG manually (signature + IHDR + IDAT + IEND)
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter type 0
    pixels.copy(raw, rowStart + 1, y * size * 4, (y + 1) * size * 4);
  }
  const compressed = zlib.deflateSync(raw);

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }
  function makeChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function main() {
  fs.mkdirSync(bundledDir, { recursive: true });
  fs.mkdirSync(buildDir, { recursive: true });

  // 1. Generate 256x256 PNG app icon
  const iconPath = path.join(buildDir, 'icon.png');
  fs.writeFileSync(iconPath, generateInkDropPng(256));

  // 2. Copy pre-built PC Web GUI static bundle
  const webGuiSrc = path.join(rootDir, 'apps', 'pc-node', 'web-gui', 'dist');
  const webGuiDst = path.join(bundledDir, 'web-gui');
  if (!fs.existsSync(webGuiSrc)) {
    throw new Error('PC Web GUI dist not found. Run `npm run build:gui` first.');
  }
  fs.rmSync(webGuiDst, { recursive: true, force: true });
  fs.cpSync(webGuiSrc, webGuiDst, { recursive: true });

  // 3. Bundle apps/pc-node (including werift, ws, qrcode, @inkdrop/protocol) into 1 self-contained ESM file
  const outBundle = path.join(bundledDir, 'pc-node-bundle.mjs');
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'apps', 'pc-node', 'src', 'index.ts')],
    outfile: outBundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    alias: {
      '@inkdrop/protocol': path.join(rootDir, 'packages', 'protocol', 'src', 'index.ts'),
    },
    banner: {
      js: 'import { createRequire as __inkdropCreateRequire } from "node:module"; const require = __inkdropCreateRequire(import.meta.url);',
    },
  });

  console.log('[InkDrop Desktop] Prepared bundle & icon successfully.');
}

main().catch((err) => {
  console.error('[InkDrop Desktop] Bundle preparation failed:', err);
  process.exit(1);
});
