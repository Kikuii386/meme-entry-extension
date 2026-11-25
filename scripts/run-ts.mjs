// node scripts/run-ts.mjs <script.ts> [args…] — bundle a TypeScript script with esbuild (already a dev
// dependency) into a temp file and run it with Node, passing the remaining arguments through.
import * as esbuild from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [entry, ...rest] = process.argv.slice(2);
if (!entry) {
  console.error('ใช้: node scripts/run-ts.mjs <script.ts> [args…]');
  process.exit(1);
}
const dir = await mkdtemp(join(tmpdir(), 'meme-entry-ts-'));
const out = join(dir, basename(entry).replace(/\.ts$/, '.mjs'));
try {
  await esbuild.build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', target: 'node20', outfile: out, logLevel: 'error' });
  process.argv = [process.argv[0], out, ...rest];
  await import(pathToFileURL(out).href);
} finally {
  await rm(dir, { recursive: true, force: true });
}
