// Bundles scripts/live-check.ts with esbuild (already a dev dependency) and runs it with Node.
import * as esbuild from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = await mkdtemp(join(tmpdir(), 'meme-entry-live-'));
const out = join(dir, 'live-check.mjs');
try {
  await esbuild.build({ entryPoints: ['scripts/live-check.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node20', outfile: out, logLevel: 'error' });
  await import(pathToFileURL(out).href);
} finally {
  await rm(dir, { recursive: true, force: true });
}
