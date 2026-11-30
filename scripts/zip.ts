// `npm run zip` (after build): dist/ → artifacts/meme-entry-vX.Y.Z-install.zip + artifacts/SHA256SUMS
// (the Release shows it as meme-entry-vX.Y.Z-ติดตั้งไฟล์นี้.zip — see zipLabel)
// Layout inside the zip:
//   meme-entry-extension/   ← the folder to pick in "Load unpacked"
//   วิธีติดตั้ง.txt
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { buildZip, EXT_FOLDER, INSTALL_TXT, installText, zipName, type ZipEntry } from './lib';

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const man = JSON.parse(readFileSync('dist/manifest.json', 'utf8')) as { version: string };
if (man.version !== pkg.version) {
  console.error(`✖ dist/manifest.json ${man.version} ≠ package.json ${pkg.version} — รัน npm run build ใหม่`);
  process.exit(1);
}

const files: string[] = [];
const walk = (d: string) => {
  for (const f of readdirSync(d).sort()) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (f !== '.DS_Store') files.push(p);
  }
};
walk('dist');

const dirs = new Set<string>([`${EXT_FOLDER}/`]);
const entries: ZipEntry[] = [];
for (const f of files) {
  const rel = relative('dist', f).split(sep).join('/');
  const parts = rel.split('/');
  for (let i = 1; i < parts.length; i++) dirs.add(`${EXT_FOLDER}/${parts.slice(0, i).join('/')}/`);
  entries.push({ name: `${EXT_FOLDER}/${rel}`, data: readFileSync(f) });
}
const all: ZipEntry[] = [
  { name: INSTALL_TXT, data: installText(pkg.version) },
  ...[...dirs].sort().map((name) => ({ name })),
  ...entries,
];

mkdirSync('artifacts', { recursive: true });
const name = zipName(pkg.version);
const zip = buildZip(all);
writeFileSync(join('artifacts', name), zip);
const sum = createHash('sha256').update(zip).digest('hex');
writeFileSync(join('artifacts', 'SHA256SUMS'), `${sum}  ${name}\n`);
console.log(`✔ artifacts/${name} (${files.length} ไฟล์, ${(zip.length / 1024).toFixed(1)} KB)\n  sha256 ${sum}`);
