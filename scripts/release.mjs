// npm run release -- <version> [--dry-run] [--trailer "Key: value"]
//
// 1. checks: clean git tree, valid semver ≥ current, tag not taken, CHANGELOG.md has "## [<version>]"
// 2. writes the version into package.json, package-lock.json and static/manifest.json
// 3. runs `npm run check` (lint, typecheck, tests, build) and `npm run zip` as a local sanity check
// 4. commits "Release v<version>" and creates the annotated tag v<version> (nothing is pushed)
//
// Pushing the tag (git push origin v<version>) starts .github/workflows/release.yml, which builds
// the zip again on GitHub and publishes it as a GitHub Release — that is where installs come from.
//
// --dry-run: only steps 1 (minus the clean-tree check) and 3, no file changes.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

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

console.log('▶ npm run zip');
execFileSync('npm', ['run', 'zip'], { stdio: 'inherit' });

if (dry) {
  console.log('✔ dry run ผ่าน — ไม่มีการเปลี่ยนไฟล์ / commit / tag (zip อยู่ใน artifacts/ ซึ่งไม่เข้า git)');
  process.exit(0);
}

sh('git', ['add', 'package.json', 'package-lock.json', 'static/manifest.json', 'CHANGELOG.md']);
const msg = [`Release ${tag}`, '', 'See CHANGELOG.md. The installable zip is built by GitHub Actions when the tag is pushed.'];
if (trailer) msg.push('', trailer);
sh('git', ['commit', '-q', '-m', msg.join('\n')]);
sh('git', ['tag', '-a', tag, '-m', `Meme Entry ${tag}`]);
console.log(`✔ commit + tag ${tag} (ยังไม่ได้ push)\n  ขั้นต่อไป: git push && git push origin ${tag}  → GitHub Actions สร้าง Release ให้`);
