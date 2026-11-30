// Generates static/icons/icon{16,32,48,128}.png from the shapes of docs/design/icon/icon.svg (48 and
// 128 px) and docs/design/icon/icon-small.svg (16 and 32 px, thicker bars and a bigger coin): a Moss tile,
// three cream rounded bars stepping down, and a tilted gold coin (edge band under the face). Coordinates
// are the SVGs' 128-unit grid. Pure Node: every pixel is 8 × 8 supersampled, shapes painted in SVG order,
// then written with zlib + hand-rolled PNG chunks. Run: npm run icons.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const TILE = hex('#5f6b4a'), CREAM = hex('#f5f0e8'), EDGE = hex('#c8963e'), FACE = hex('#d9a957');

/** rounded rect (x, y, w, h, r) → inside test */
const rrect = (x, y, w, h, r) => (px, py) => {
  if (px < x || px > x + w || py < y || py > y + h) return false;
  const dx = Math.max(x + r - px, 0, px - (x + w - r));
  const dy = Math.max(y + r - py, 0, py - (y + h - r));
  return dx * dx + dy * dy <= r * r;
};
/** fully rounded bar: rx = half the width */
const bar = (x, y, w, h) => rrect(x, y, w, h, w / 2);
const ellipse = (cx, cy, rx, ry) => (px, py) => ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1;
/**
 * The coin's edge band, as the SVG path `M cx−rx cy A rx ry 0 0 0 cx+rx cy L cx+rx cy+d A rx ry 0 0 1 cx−rx cy+d Z`:
 * between the lower half of the face ellipse and the same half moved down by d.
 */
const band = (cx, cy, rx, ry, d) => (px, py) => {
  const u = (px - cx) / rx;
  if (u < -1 || u > 1) return false;
  const low = ry * Math.sqrt(1 - u * u);
  return py >= cy + low && py <= cy + d + low;
};

/** icon.svg — 48 and 128 px */
const LARGE = [
  [rrect(2, 2, 124, 124, 27), TILE],
  [bar(24, 30, 18, 70), CREAM],
  [bar(52, 50, 18, 50), CREAM],
  [bar(80, 70, 18, 30), CREAM],
  [band(89, 44, 14, 8.68, 5.32), EDGE],
  [ellipse(89, 44, 14, 8.68), FACE],
];
/** icon-small.svg — 16 and 32 px */
const SMALL = [
  [rrect(2, 2, 124, 124, 27), TILE],
  [bar(16, 24, 26, 80), CREAM],
  [bar(47, 46, 26, 58), CREAM],
  [bar(78, 72, 26, 32), CREAM],
  [band(91, 40, 18, 10.8, 8.1), EDGE],
  [ellipse(91, 40, 18, 10.8), FACE],
];

/** the colour of the topmost shape at (x, y) in the 128 grid, or null (transparent) */
function shade(shapes, x, y) {
  let c = null;
  for (const [inside, col] of shapes) if (inside(x, y)) c = col;
  return c;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

function png(size, shapes) {
  const ss = 8, k = 128 / size, raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0];
      let hits = 0;
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        const c = shade(shapes, (x + (sx + 0.5) / ss) * k, (y + (sy + 0.5) / ss) * k);
        if (!c) continue;
        for (let i = 0; i < 3; i++) acc[i] += c[i];
        hits++;
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      for (let i = 0; i < 3; i++) raw[o + i] = hits ? Math.round(acc[i] / hits) : 0;
      raw[o + 3] = Math.round((255 * hits) / (ss * ss));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync('static/icons', { recursive: true });
for (const s of [16, 32, 48, 128]) writeFileSync(`static/icons/icon${s}.png`, png(s, s <= 32 ? SMALL : LARGE));
console.log('icons written');
