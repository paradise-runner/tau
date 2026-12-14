import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, pixels) {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Coverage of a rounded rectangle at a point, smoothed over ~1px for edges.
function roundRectCoverage(px, py, x, y, w, h, r) {
  const cx = Math.max(x + r, Math.min(px, x + w - r));
  const cy = Math.max(y + r, Math.min(py, y + h - r));
  const distance = Math.hypot(px - cx, py - cy) - r;
  return Math.max(0, Math.min(1, 0.5 - distance));
}

function drawIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const s = size;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const p = (y * s + x) * 4;
      const bg = roundRectCoverage(x + 0.5, y + 0.5, 0, 0, s, s, s * 0.2);
      // Accent gradient background.
      const t = y / s;
      let r = Math.round(43 + (10 - 43) * t);
      let g = Math.round(155 + (132 - 155) * t);
      let b = 255;
      // White tau glyph: crossbar, stem, foot.
      const bar = roundRectCoverage(x + 0.5, y + 0.5, s * 0.26, s * 0.27, s * 0.48, s * 0.1, s * 0.05);
      const stem = roundRectCoverage(x + 0.5, y + 0.5, s * 0.43, s * 0.27, s * 0.14, s * 0.47, s * 0.07);
      const foot = roundRectCoverage(x + 0.5, y + 0.5, s * 0.52, s * 0.65, s * 0.22, s * 0.09, s * 0.045);
      const glyph = Math.max(bar, stem, foot);
      r = Math.round(r + (255 - r) * glyph);
      g = Math.round(g + (255 - g) * glyph);
      b = Math.round(b + (255 - b) * glyph);
      pixels[p] = r;
      pixels[p + 1] = g;
      pixels[p + 2] = b;
      pixels[p + 3] = Math.round(255 * bg);
    }
  }
  return encodePng(size, pixels);
}

export function writeIcons(outDir) {
  writeFileSync(join(outDir, "icon-192.png"), drawIcon(192));
  writeFileSync(join(outDir, "icon-512.png"), drawIcon(512));
  writeFileSync(join(outDir, "icon-180.png"), drawIcon(180));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2] ?? "dist/client";
  writeIcons(dir);
}
