// npm run check:anchors [-- <pair URL>] [--headless] [--extension] [--keep]
//
// Opens a real Dexscreener pair page in Google Chrome (Playwright) and reports which strategy of each
// anchor in src/content/anchors.ts was found. Run it before every release (skill §7).
//   --extension  also loads dist/ (run `npm run build` first) and checks our page script + overlay
//   --headless   no window (Dexscreener's Cloudflare check usually blocks headless Chrome)
//   --keep       leave the browser open for a look
// Exit: 0 every required anchor found · 1 something is missing · 2 the page / chart did not load.
// Nothing is sent anywhere except loading the page itself; a screenshot goes to artifacts/anchors.png.
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { ProbeReport } from './anchor-probe';

const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('https://dexscreener.com/')) ?? 'https://dexscreener.com/solana/5zpyutju9ee6jfymdgok7f6s5kczqtc9fomp3uekuya9';
const headless = args.includes('--headless');
const withExt = args.includes('--extension');
const keep = args.includes('--keep');

const CHROME: Record<string, string> = {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
  win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
};

const ok = (b: boolean) => (b ? '✔' : '✖');

async function main(): Promise<number> {
  const bundled = await build({ entryPoints: ['scripts/anchor-probe.ts'], bundle: true, write: false, format: 'iife', target: 'chrome120' });
  const probeCode = bundled.outputFiles[0].text;

  const userDataDir = resolve('artifacts/anchors-profile');
  mkdirSync(userDataDir, { recursive: true });
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    executablePath: process.env.CHROME_PATH ?? CHROME[process.platform],
    headless,
    viewport: { width: 1440, height: 900 },
    args: ['--disable-blink-features=AutomationControlled', ...(withExt ? ['--enable-unsafe-extension-debugging'] : [])],
    ignoreDefaultArgs: withExt ? ['--disable-extensions'] : [],
  });
  try {
    if (withExt) {
      const cdp = await ctx.browser()?.newBrowserCDPSession();
      if (!cdp) throw new Error('no CDP session for loading the extension');
      await cdp.send('Extensions.loadUnpacked' as never, { path: resolve('dist') } as never);
      console.log('loaded extension from dist/');
    }
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    console.log(`opening ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    let report: ProbeReport | null = null;
    for (let k = 0; k < 30; k++) {
      await page.waitForTimeout(1000);
      await page.evaluate(probeCode);
      report = await page.evaluate('globalThis.__anchorProbe()') as ProbeReport;
      if (report.export.ok && (!withExt || (report.ourAgent.frame && report.ourOverlay))) break;
    }
    mkdirSync('artifacts', { recursive: true });
    await page.screenshot({ path: 'artifacts/anchors.png' });
    if (!report || !report.frameUsed) {
      console.log('✖ chart iframe not found — Cloudflare check, a layout change, or not a pair page (artifacts/anchors.png)');
      return 2;
    }
    console.log('\nchart iframe (CHART_FRAME)');
    for (const f of report.frame) console.log(`  ${ok(f.found)} ${f.strategy}`);
    console.log(`  size ${report.frameSize?.width}×${report.frameSize?.height}`);
    console.log('widget global (WIDGET_GLOBALS)');
    for (const g of report.globals) console.log(`  ${ok(g.found)} ${g.name}`);
    console.log(`chart API: ${report.chartVia ?? '✖ not found'}`);
    console.log('chart methods (CHART_METHODS)');
    for (const m of report.methods) console.log(`  ${ok(m.found)} ${m.name}`);
    const e = report.export;
    console.log(`exportData: ${e.ok ? `✔ ${e.bars} bars, resolution ${e.resolution}, "${e.description ?? ''}"` : `✖ ${e.error}`}`);
    if (withExt) {
      console.log(`our page script: top ${ok(report.ourAgent.top)} chart frame ${ok(report.ourAgent.frame)}`);
      console.log(`our overlay: ${ok(report.ourOverlay)}${report.overlayState ? ` (${report.overlayState})` : ''}`);
    }
    const required = ['createShape', 'removeEntity', 'exportData'];
    const missing = [
      ...(report.chartVia ? [] : ['chart API']),
      ...report.methods.filter((m) => required.includes(m.name) && !m.found).map((m) => m.name),
      ...(e.ok ? [] : ['exportData rows']),
      ...(withExt && !(report.ourAgent.frame || report.ourAgent.top) ? ['page script'] : []),
      ...(withExt && !report.ourOverlay ? ['overlay'] : []),
    ];
    console.log(missing.length ? `\n✖ missing: ${missing.join(', ')}` : '\n✔ all required anchors found');
    if (keep) await page.waitForTimeout(10 * 60_000);
    return missing.length ? 1 : 0;
  } finally {
    await ctx.close();
  }
}

main().then((code) => process.exit(code), (e: unknown) => {
  console.error('✖', e instanceof Error ? e.message : e);
  process.exit(2);
});
