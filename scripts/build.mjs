// Bundles src/ into dist/ (one IIFE per entry point) and copies static/.
import * as esbuild from 'esbuild';
import { cp, rm, mkdir, copyFile } from 'node:fs/promises';

const watch = process.argv.includes('--watch');
const outdir = 'dist';

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
await cp('static', outdir, { recursive: true });

// side panel fonts (side-panel spec §2): bundled from @fontsource, never loaded from Google — latin only
const FONTS = { fraunces: ['400', '500'], 'dm-sans': ['400', '600'] };
await mkdir(`${outdir}/fonts`, { recursive: true });
for (const [family, weights] of Object.entries(FONTS)) {
  const dir = `node_modules/@fontsource/${family}`;
  for (const w of weights) await copyFile(`${dir}/files/${family}-latin-${w}-normal.woff2`, `${outdir}/fonts/${family}-latin-${w}-normal.woff2`);
  await copyFile(`${dir}/LICENSE`, `${outdir}/fonts/${family}-OFL.txt`);
}

const options = {
  entryPoints: {
    background: 'src/background/index.ts',
    content: 'src/content/index.ts',
    page: 'src/page/index.ts',
    sidepanel: 'src/sidepanel/index.ts',
  },
  outdir,
  bundle: true,
  format: 'iife',
  target: 'chrome116',
  sourcemap: watch ? 'inline' : false,
  // v0.8.8: shorter syntax, less to load in every tab; names and lines stay, so an error report is still readable
  minify: false,
  minifySyntax: !watch,
  logLevel: 'info',
  legalComments: 'none',
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('watching… (static/ is copied once at start — rerun on manifest/html changes)');
} else {
  await esbuild.build(options);
}
