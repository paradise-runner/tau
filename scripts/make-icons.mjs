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

// Same glyph skeleton and dot-matrix shading as the animated tau logo.
const BOARD_W = 15;
const BOARD_H = 17;
const HALF_STROKE = 1.55;
const SOFT = 1.05;

function glyphSegments() {
  const segments = [];
  const line = (ax, ay, bx, by) => segments.push([ax, ay, bx, by]);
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
  line(1.8, 4.13, 12.82, 4.13);
  line(7.12, 4.13, 7.12, 9.45);
  cubic(7.12, 9.45, 7.12, 11.92, 8.64, 12.87, 10.73, 12.87);
  cubic(10.73, 12.87, 11.79, 12.87, 12.63, 12.53, 13.2, 12.0);
  return segments;
}

const SEGMENTS = glyphSegments();
const RAMP = [
  null,
  [[143, 83, 56], 0.34],
  [[168, 92, 58], 0.46],
  [[191, 102, 63], 0.62],
  [[212, 116, 71], 0.8],
  [[234, 139, 89], 0.94],
  [[255, 185, 136], 1],
];
const BG = [25, 23, 20];

function hash(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function drawIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    pixels[i * 4] = BG[0];
    pixels[i * 4 + 1] = BG[1];
    pixels[i * 4 + 2] = BG[2];
    pixels[i * 4 + 3] = 255;
  }
  const cell = (size * 0.72) / BOARD_H;
  const ox = (size - BOARD_W * cell) / 2;
  const oy = (size - BOARD_H * cell) / 2;
  const radius = 0.31 * cell;
  for (let y = 0; y < BOARD_H; y++) {
    for (let x = 0; x < BOARD_W; x++) {
      const cx = ox + (x + 0.5) * cell;
      const cy = oy + (y + 0.5) * cell;
      let dmin = Infinity;
      for (const [ax, ay, bx, by] of SEGMENTS) {
        dmin = Math.min(dmin, segmentDistance(x + 0.5, y + 0.5, ax, ay, bx, by));
      }
      const light = 0.78 + 0.3 * Math.max(0, 1 - ((x / BOARD_W) * 0.55 + (y / BOARD_H) * 0.75));
      const k = (HALF_STROKE + SOFT - dmin) / SOFT;
      let color = null;
      let op = 0;
      if (k > 0) {
        const inten = Math.min(1, Math.pow(Math.min(k, 1), 0.85) * light) * (0.94 + 0.08 * hash(x, y));
        const q = Math.round(inten * 6);
        if (q >= 1) [color, op] = RAMP[q];
      } else {
        const spill = Math.exp(-(dmin - HALF_STROKE) / 0.95) * 0.42 * light;
        if (spill > 0.055) {
          color = [201, 114, 73];
          op = Math.min(0.26, spill);
        }
      }
      if (color === null) continue;
      const x0 = Math.max(0, Math.floor(cx - radius - 1));
      const x1 = Math.min(size - 1, Math.ceil(cx + radius + 1));
      const y0 = Math.max(0, Math.floor(cy - radius - 1));
      const y1 = Math.min(size - 1, Math.ceil(cy + radius + 1));
      for (let py = y0; py <= y1; py++) {
        for (let px = x0; px <= x1; px++) {
          const cov = clamp01(radius + 0.5 - Math.hypot(px + 0.5 - cx, py + 0.5 - cy));
          if (cov <= 0) continue;
          const a = cov * op;
          const p = (py * size + px) * 4;
          for (let c = 0; c < 3; c++) {
            pixels[p + c] = Math.round(pixels[p + c] * (1 - a) + color[c] * a);
          }
        }
      }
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
