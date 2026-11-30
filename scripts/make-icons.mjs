// Generates static/icons/icon{16,32,48,128}.png — a dark rounded tile with three
// ascending green steps (the "ladder"). Pure Node: zlib + hand-rolled PNG chunks.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const BG = [10, 14, 20], STEP = [34, 197, 94];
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

// Shape in unit coordinates (0..1): returns [r,g,b,a] or null.
function shade(x, y) {
  const r = 0.2, inset = (v) => Math.max(r - v, 0, v - (1 - r));
  const dx = inset(x), dy = inset(y);
  if (dx * dx + dy * dy > r * r) return null; // outside rounded tile
  const steps = [[0.16, 0.62], [0.40, 0.42], [0.64, 0.22]]; // [left, top]
  for (const [l, t] of steps) if (x >= l && x < l + 0.2 && y >= t && y < 0.84) return [...STEP, 255];
  return [...BG, 255];
}

function png(size) {
  const ss = 4, raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let acc = [0, 0, 0, 0];
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        const c = shade((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size);
        if (c) { for (let k = 0; k < 3; k++) acc[k] += c[k] * c[3]; acc[3] += c[3]; }
      }
      const a = acc[3] / (ss * ss), o = y * (size * 4 + 1) + 1 + x * 4;
      for (let k = 0; k < 3; k++) raw[o + k] = acc[3] ? Math.round(acc[k] / acc[3]) : 0;
      raw[o + 3] = Math.round(a);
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
for (const s of [16, 32, 48, 128]) writeFileSync(`static/icons/icon${s}.png`, png(s));
console.log('icons written');
