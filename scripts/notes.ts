// node scripts/run-ts.mjs scripts/notes.ts <version> → GitHub Release description (stdout)
import { readFileSync } from 'node:fs';
import { changelogSection, EXT_FOLDER, zipLabel, zipName } from './lib';

const version = process.argv[2]?.replace(/^v/, '');
if (!version) {
  console.error('ใช้: notes.ts <x.y.z>');
  process.exit(1);
}
const section = changelogSection(readFileSync('CHANGELOG.md', 'utf8'), version);
if (!section) {
  console.error(`✖ CHANGELOG.md ไม่มีหัวข้อ "## [${version}]"`);
  process.exit(1);
}
console.log(`## ติดตั้ง

ดาวน์โหลด **\`${zipLabel(version)}\`** ด้านล่าง (ใต้ Assets — ไฟล์ที่ได้จะชื่อ \`${zipName(version)}\`) → แตกไฟล์ → \`chrome://extensions\` → Developer mode → **Load unpacked** → เลือกโฟลเดอร์ \`${EXT_FOLDER}\` (รายละเอียดใน \`วิธีติดตั้ง.txt\` ในไฟล์ zip)

> [!CAUTION]
> **อย่ากด "Source code (zip)" / "Source code (tar.gz)"** — เป็นซอร์สโค้ดที่ยังไม่ได้ build โหลดเข้า Chrome ไม่ได้

## มีอะไรใหม่

${section}
`);
