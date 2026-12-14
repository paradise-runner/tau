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

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function segmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

// Flattens the logo glyph path (design/logo.svg, 64x64 viewBox) into line segments.
function glyphSegments(size) {
  const k = size / 64;
  const segments = [];
  const line = (ax, ay, bx, by) => segments.push([ax * k, ay * k, bx * k, by * k]);
  const cubic = (x0, y0, x1, y1, x2, y2, x3, y3) => {
    let px = x0;
    let py = y0;
    for (let i = 1; i <= 16; i++) {
      const t = i / 16;
      const u = 1 - t;
      const x = u ** 3 * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3;
      const y = u ** 3 * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3;
      line(px, py, x, y);
      px = x;
      py = y;
    }
  };
  line(17.5, 22.5, 46.5, 22.5);
  line(31.5, 22.5, 31.5, 36.5);
  cubic(31.5, 36.5, 31.5, 43, 35.5, 45.5, 41, 45.5);
  cubic(41, 45.5, 43.8, 45.5, 46, 44.6, 47.5, 43.2);
  return segments;
}

const INK = [25, 23, 20]; // #191714
const GLYPH = [242, 238, 231]; // #f2eee7
const ACCENT = [224, 138, 95]; // #e08a5f

function drawIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const s = size;
  const segments = glyphSegments(s);
  const halfStroke = (8.5 / 2) * (s / 64);
  const dotX = 49 * (s / 64);
  const dotY = 28.5 * (s / 64);
  const dotR = 3.4 * (s / 64);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const p = (y * s + x) * 4;
      const px = x + 0.5;
      const py = y + 0.5;
      const bg = roundRectCoverage(px, py, 0, 0, s, s, s * (15 / 64));
      let distance = Infinity;
      for (const [ax, ay, bx, by] of segments) {
        distance = Math.min(distance, segmentDistance(px, py, ax, ay, bx, by));
      }
      const glyph = clamp01(halfStroke + 0.5 - distance);
      const dot = clamp01(dotR + 0.5 - Math.hypot(px - dotX, py - dotY));
      let r = INK[0];
      let g = INK[1];
      let b = INK[2];
      r += (GLYPH[0] - r) * glyph;
      g += (GLYPH[1] - g) * glyph;
      b += (GLYPH[2] - b) * glyph;
      r += (ACCENT[0] - r) * dot;
      g += (ACCENT[1] - g) * dot;
      b += (ACCENT[2] - b) * dot;
      pixels[p] = Math.round(r);
      pixels[p + 1] = Math.round(g);
      pixels[p + 2] = Math.round(b);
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
