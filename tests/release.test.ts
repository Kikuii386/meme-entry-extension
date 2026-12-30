import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { buildZip, changelogSection, crc32, EXT_FOLDER, INSTALL_TXT, installText, zipLabel, zipName } from '../scripts/lib';

/** minimal reader: central directory → { name, flags, data } */
function readZip(buf: Buffer) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: { name: string; flags: number; data: Buffer }[] = [];
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(off + 26), lelen = buf.readUInt16LE(off + 28);
    const raw = buf.subarray(off + 30 + lnlen + lelen, off + 30 + lnlen + lelen + csize);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    if (!name.endsWith('/')) expect(crc32(data)).toBe(crc);
    out.push({ name, flags, data });
    p += 46 + nlen + elen + clen;
  }
  return out;
}

describe('zip for the team', () => {
  const zip = buildZip([
    { name: INSTALL_TXT, data: installText('9.9.9') },
    { name: `${EXT_FOLDER}/` },
    { name: `${EXT_FOLDER}/icons/` },
    { name: `${EXT_FOLDER}/manifest.json`, data: Buffer.from('{"version":"9.9.9"}') },
    { name: `${EXT_FOLDER}/icons/a.png`, data: Buffer.alloc(1000, 7) },
  ]);

  it('round-trips, every file under meme-entry-extension/, UTF-8 names flagged', () => {
    const files = readZip(zip);
    expect(files.map((f) => f.name)).toEqual([INSTALL_TXT, 'meme-entry-extension/', 'meme-entry-extension/icons/', 'meme-entry-extension/manifest.json', 'meme-entry-extension/icons/a.png']);
    expect(files.every((f) => f.flags & 0x0800)).toBe(true);
    expect(files[3].data.toString()).toBe('{"version":"9.9.9"}');
    expect(files[4].data.equals(Buffer.alloc(1000, 7))).toBe(true);
  });

  it('is reproducible (same input → same bytes)', () => {
    expect(buildZip([{ name: 'a', data: Buffer.from('x') }]).equals(buildZip([{ name: 'a', data: Buffer.from('x') }]))).toBe(true);
  });

  it('passes `unzip -t` (Info-ZIP) when available', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zip-test-'));
    const f = join(dir, zipName('9.9.9'));
    writeFileSync(f, zip);
    let out: string;
    try {
      out = execFileSync('unzip', ['-t', f], { encoding: 'utf8' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; // no unzip on this machine
      throw e;
    }
    expect(out).toContain('No errors detected');
    // (names are checked by readZip above — macOS's bundled unzip 6.00 cannot print UTF-8 names)
  });

  it('the install note is Thai, UTF-8 with BOM + CRLF, and has the agreed steps', () => {
    const b = installText('1.2.3');
    expect([...b.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const t = b.subarray(3).toString('utf8');
    expect(t).toContain('\r\n');
    for (const s of ['chrome://extensions', 'Developer mode', 'Load unpacked', `เลือกโฟลเดอร์ ${EXT_FOLDER}`, 'ห้ามกด Remove', 'แทนที่ไฟล์ในโฟลเดอร์เดิม', '⟳', 'v1.2.3']) {
      expect(t).toContain(s);
    }
  });

  it('asset name is ASCII (GitHub strips Thai); the Thai name is the display label used by the workflow', () => {
    expect(zipName('0.1.1')).toBe('meme-entry-v0.1.1-install.zip');
    expect(zipName('0.1.1')).toMatch(/^[\x20-\x7e]+$/);
    expect(zipLabel('0.1.1')).toBe('meme-entry-v0.1.1-ติดตั้งไฟล์นี้.zip');
    const wf = readFileSync('.github/workflows/release.yml', 'utf8');
    expect(wf).toContain('"artifacts/meme-entry-v${VERSION}-install.zip#meme-entry-v${VERSION}-ติดตั้งไฟล์นี้.zip"');
  });
});

describe('release notes from CHANGELOG', () => {
  const cl = '# Changelog\n\n## [0.2.0] — x\n\n- new\n\n## [0.1.1] — y\n\n### Fixed\n- a\n\n## [0.1.0] — z\n- old\n';
  it('takes exactly that version\'s section', () => {
    expect(changelogSection(cl, '0.1.1')).toBe('### Fixed\n- a');
    expect(changelogSection(cl, '0.1.0')).toBe('- old');
    expect(changelogSection(cl, '9.9.9')).toBeNull();
  });
  it('the real CHANGELOG has a section for the current version', () => {
    const v = JSON.parse(readFileSync('package.json', 'utf8')).version;
    expect(changelogSection(readFileSync('CHANGELOG.md', 'utf8'), v)?.length).toBeGreaterThan(20);
  });
});
