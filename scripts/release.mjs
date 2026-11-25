// npm run release -- <version> [--dry-run] [--trailer "Key: value"]
//
// 1. checks: clean git tree, valid semver ≥ current, tag not taken, CHANGELOG.md has "## [<version>]"
// 2. writes the version into package.json, package-lock.json and static/manifest.json
// 3. runs `npm run check` (lint, typecheck, tests, build) and verifies dist/manifest.json
// 4. zips dist/ → releases/meme-entry-v<version>.zip (+ SHA256SUMS) — kept in git for rollback
// 5. commits "Release v<version>" and creates the annotated tag v<version> (nothing is pushed)
//
// --dry-run: only steps 1 (minus the clean-tree check) and 3, zip into a temp dir, no file changes.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const ti = args.indexOf('--trailer');
const trailer = ti >= 0 ? args[ti + 1] : null;
const version = args.find((a, i) => !a.startsWith('--') && (ti < 0 || i !== ti + 1));

const die = (msg) => {
  console.error(`✖ ${msg}`);
  process.exit(1);
};
const sh = (cmd, a, opts = {}) => execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts }).trim();
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const writeJson = (f, o) => writeFileSync(f, JSON.stringify(o, null, 2) + '\n');

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
if (!version || !SEMVER.test(version)) die('ใช้: npm run release -- <x.y.z> [--dry-run]');
const cmp = (a, b) => {
  const [x, y] = [a, b].map((v) => v.match(SEMVER).slice(1).map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

const pkg = readJson('package.json');
const tag = `v${version}`;
const tags = sh('git', ['tag', '--list']).split('\n');
if (tags.includes(tag)) die(`มี tag ${tag} แล้ว`);
if (cmp(version, pkg.version) < 0) die(`${version} ต่ำกว่าเวอร์ชันปัจจุบัน ${pkg.version}`);
if (cmp(version, pkg.version) === 0 && tags.includes(`v${pkg.version}`)) die(`${version} ออกไปแล้ว — bump เวอร์ชันก่อน`);
if (!dry && sh('git', ['status', '--porcelain'])) die('มีไฟล์ที่ยังไม่ commit — commit หรือ stash ก่อน');
const changelog = existsSync('CHANGELOG.md') ? readFileSync('CHANGELOG.md', 'utf8') : '';
if (!changelog.includes(`## [${version}]`)) die(`CHANGELOG.md ยังไม่มีหัวข้อ "## [${version}]"`);

if (!dry) {
  pkg.version = version;
  writeJson('package.json', pkg);
  const lock = readJson('package-lock.json');
  lock.version = version;
  if (lock.packages?.['']) lock.packages[''].version = version;
  writeJson('package-lock.json', lock);
  const man = readJson('static/manifest.json');
  man.version = version;
  writeJson('static/manifest.json', man);
}

console.log('▶ npm run check');
execFileSync('npm', ['run', 'check'], { stdio: 'inherit' });

const built = readJson('dist/manifest.json');
if (!dry && built.version !== version) die(`dist/manifest.json มีเวอร์ชัน ${built.version} ไม่ใช่ ${version}`);

const outDir = dry ? mkdtempSync(join(tmpdir(), 'meme-entry-release-')) : 'releases';
mkdirSync(outDir, { recursive: true });
const zipName = `meme-entry-${tag}.zip`;
const zipPath = resolve(outDir, zipName);
rmSync(zipPath, { force: true });
sh('zip', ['-q', '-X', '-r', zipPath, '.'], { cwd: 'dist' });
const sum = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
console.log(`✔ ${zipPath}\n  sha256 ${sum}`);

if (dry) {
  rmSync(outDir, { recursive: true, force: true });
  console.log('✔ dry run ผ่าน — ไม่มีการเปลี่ยนไฟล์ / commit / tag');
  process.exit(0);
}

const sums = existsSync('releases/SHA256SUMS') ? readFileSync('releases/SHA256SUMS', 'utf8').split('\n').filter((l) => l && !l.endsWith(`  ${zipName}`)) : [];
writeFileSync('releases/SHA256SUMS', [...sums, `${sum}  ${zipName}`].join('\n') + '\n');

sh('git', ['add', 'package.json', 'package-lock.json', 'static/manifest.json', 'CHANGELOG.md', 'releases']);
const msg = [`Release ${tag}`, '', `See CHANGELOG.md. Zip: releases/${zipName} (sha256 ${sum.slice(0, 16)}…)`];
if (trailer) msg.push('', trailer);
sh('git', ['commit', '-q', '-m', msg.join('\n')]);
sh('git', ['tag', '-a', tag, '-m', `Meme Entry ${tag}`]);
console.log(`✔ commit + tag ${tag} (ยังไม่ได้ push — ใช้ git push --follow-tags เมื่อพร้อม)`);
