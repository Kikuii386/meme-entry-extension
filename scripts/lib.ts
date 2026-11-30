// Release helpers (pure, unit-tested): a tiny ZIP writer, the Thai install note, CHANGELOG extraction.

import { deflateRawSync } from 'node:zlib';

// ---------- ZIP ----------

export interface ZipEntry {
  /** path inside the zip, "/"-separated; a trailing "/" makes a directory */
  name: string;
  data?: Uint8Array;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** MS-DOS date/time for a fixed instant → byte-identical zips for the same input (reproducible). */
function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2),
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

/**
 * Build a ZIP (deflate). File names are UTF-8 with general-purpose flag bit 11 set, so
 * Thai names extract correctly in Windows Explorer, macOS Archive Utility and unzip.
 */
export function buildZip(entries: ZipEntry[], mtime = new Date(Date.UTC(2026, 0, 1))): Buffer {
  const { time, date } = dosTime(mtime);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const isDir = e.name.endsWith('/');
    const name = Buffer.from(e.name, 'utf8');
    const raw = isDir ? Buffer.alloc(0) : Buffer.from(e.data ?? new Uint8Array());
    const packed = isDir ? raw : deflateRawSync(raw, { level: 9 });
    const method = isDir ? 0 : 8;
    const crc = isDir ? 0 : crc32(raw);
    const flags = 0x0800; // UTF-8 names
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by: UNIX, v2.0 (so permissions below apply)
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE((((isDir ? 0o40755 : 0o100644) << 16) | (isDir ? 0x10 : 0)) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// ---------- names / texts ----------

export const EXT_FOLDER = 'meme-entry-extension';
export const INSTALL_TXT = 'วิธีติดตั้ง.txt';
/** file name — ASCII only: GitHub strips non-ASCII characters from release asset names */
export const zipName = (version: string) => `meme-entry-v${version}-install.zip`;
/** what the Release page shows for that file (asset labels may be Thai) */
export const zipLabel = (version: string) => `meme-entry-v${version}-ติดตั้งไฟล์นี้.zip`;

/** Thai install note. UTF-8 with BOM + CRLF so Notepad / TextEdit open it correctly. */
export function installText(version: string): Buffer {
  const lines = [
    `Dexie Entry v${version} — วิธีติดตั้ง (Google Chrome)`,
    '',
    'ติดตั้งครั้งแรก',
    '1. แตกไฟล์ zip นี้ (ดับเบิลคลิก หรือคลิกขวา → Extract All / แตกไฟล์)',
    `   จะได้โฟลเดอร์ชื่อ ${EXT_FOLDER}`,
    '   ย้ายโฟลเดอร์นี้ไปไว้ที่ที่จะไม่ลบทิ้ง เช่น Documents — Chrome อ่านจากโฟลเดอร์นี้ตลอดเวลา',
    '2. เปิด Chrome แล้วพิมพ์ chrome://extensions ในช่อง URL',
    '3. เปิดสวิตช์ Developer mode (โหมดนักพัฒนาซอฟต์แวร์) มุมขวาบน',
    '4. กด Load unpacked (โหลดส่วนขยายที่คลายการแพคแล้ว)',
    `5. เลือกโฟลเดอร์ ${EXT_FOLDER} (โฟลเดอร์ที่มีไฟล์ manifest.json อยู่ข้างใน)`,
    '6. เปิดหน้า pair บน dexscreener.com — ตารางเล็กจะขึ้นมุมขวาบนในกราฟ (คลิกเพื่อดูรายละเอียด)',
    '   แนะนำ: กดไอคอนจิ๊กซอว์ข้างช่อง URL แล้วปักหมุด Dexie Entry',
    '',
    'วิธีอัปเดตเป็นเวอร์ชันใหม่ (เลือกอย่างใดอย่างหนึ่ง)',
    'ก. ลบตัวเก่าที่ chrome://extensions (ปุ่ม Remove) แล้วทำขั้นตอนติดตั้งใหม่กับไฟล์ zip ตัวใหม่',
    `   — วิธีนี้ Watchlist และการตั้งค่าจะหายไป`,
    `ข. แตก zip ตัวใหม่ แล้วเอาไฟล์ทั้งหมดในโฟลเดอร์ ${EXT_FOLDER} ไปแทนที่ไฟล์ในโฟลเดอร์เดิม`,
    '   จากนั้นกดปุ่ม ⟳ (Reload) ที่การ์ด Dexie Entry ใน chrome://extensions แล้วรีเฟรชหน้า Dexscreener',
    '   — วิธีนี้ Watchlist และการตั้งค่ายังอยู่',
    '',
    'ถ้ามีปัญหา: กดไอคอน Dexie Entry → แท็บ 🩺 วินิจฉัย → คัดลอกข้อมูลวินิจฉัย แล้วส่งให้ทีม',
    '⚠️ ไม่ใช่คำแนะนำทางการเงิน',
    '',
  ];
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(lines.join('\r\n'), 'utf8')]);
}

/** The CHANGELOG section for one version (without its "## [x.y.z]" heading), or null. */
export function changelogSection(changelog: string, version: string): string | null {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^## \[/.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join('\n').trim();
}
