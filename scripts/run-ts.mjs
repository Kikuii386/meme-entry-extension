// node scripts/run-ts.mjs <script.ts> [args…] — bundle a TypeScript script with esbuild (already a dev
// dependency) into a temp file and run it with Node, passing the remaining arguments through.
import * as esbuild from 'esbuild';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [entry, ...rest] = process.argv.slice(2);
if (!entry) {
  console.error('ใช้: node scripts/run-ts.mjs <script.ts> [args…]');
  process.exit(1);
}
// inside node_modules/.cache so packages (kept external) resolve from the project
await mkdir(join('node_modules', '.cache'), { recursive: true });
const dir = await mkdtemp(join('node_modules', '.cache', 'run-ts-'));
const out = join(dir, basename(entry).replace(/\.ts$/, '.mjs'));
try {
  await esbuild.build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', target: 'node20', outfile: out, logLevel: 'error', packages: 'external' });
  process.argv = [process.argv[0], out, ...rest];
  await import(pathToFileURL(join(process.cwd(), out)).href);
} finally {
  await rm(dir, { recursive: true, force: true });
}
