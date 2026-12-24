// Draws the app icons (a plain ₹ mark) without any dependency.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';

const strokes = [ // unit-square line segments
  [0.32, 0.26, 0.68, 0.26], [0.32, 0.4, 0.68, 0.4], [0.32, 0.54, 0.46, 0.54],
  [0.46, 0.26, 0.56, 0.3], [0.56, 0.3, 0.59, 0.4], [0.59, 0.4, 0.55, 0.5],
  [0.55, 0.5, 0.46, 0.54], [0.34, 0.54, 0.6, 0.78]
];

function dist(px, py, [x1, y1, x2, y2]) {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - x1 - t * dx, py - y1 - t * dy);
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function png(size) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, v = (y + 0.5) / size;
      const ink = strokes.some((s) => dist(u, v, s) < 0.032);
      const i = y * (size * 3 + 1) + 1 + x * 3;
      raw.set(ink ? [255, 255, 255] : [16, Math.round(185 - 55 * u), Math.round(129 + 117 * u)], i);
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
  ]);
}

mkdirSync('public', { recursive: true });
for (const s of [192, 512]) writeFileSync(`public/icon-${s}.png`, png(s));
