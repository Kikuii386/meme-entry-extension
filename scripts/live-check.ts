// `npm run check:live` — call the real APIs once each and check their responses still match
// the schemas the extension uses (src/core/schemas.ts) plus the fields the logic relies on.
// Exit code: 0 = all good · 1 = a response changed shape (fix the schema / code) · 2 = could not reach an API.
// Run by hand; never part of `npm test` (the network is not deterministic).

import { candlesFromGt } from '../src/core/candles';
import { dexPairsResponse, gtOhlcvResponse, honeypotSchema, rugReportSchema, rugSummarySchema } from '../src/core/schemas';
import { parse, SchemaError, type Schema } from '../src/core/validate';

const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const DEGEN = '0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed';
const POOLS = {
  pumpswap: 'HAUVBmNthCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx4C8',
  orca: '5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9',
  dlmm: '31p1hptjhFo6ZD8oBqkfutNXQKGGPyi7YcEAfsyKW777',
  raydium: '9GEwNPueWLTBYbQYZ6nETgnzjCnChtjpSt1YPNBaGSbW',
};

type Result = { name: string; status: 'ok' | 'changed' | 'unreachable'; note: string };
interface Case<T> {
  name: string;
  url: string;
  schema: Schema<T>;
  /** extra expectations on fields the code reads; return problems */
  expect?: (v: T) => string[];
}

const dropped: string[] = [];
const dex = dexPairsResponse((path, msg) => dropped.push(`${path} ${msg}`));
type DexResp = { pairs: { dexId: string; labels?: string[]; pairCreatedAt?: number; liquidity?: { usd?: number }; txns?: { h1?: unknown; h24?: unknown }; priceUsd?: string }[] | null };

const pairFields = (j: DexResp): string[] => {
  const p = j.pairs?.[0];
  if (!p) return ['ไม่มี pair'];
  const out: string[] = [];
  if (typeof p.pairCreatedAt !== 'number') out.push('pairCreatedAt หาย');
  if (typeof p.liquidity?.usd !== 'number') out.push('liquidity.usd หาย');
  if (!p.txns?.h1 || !p.txns?.h24) out.push('txns.h1/h24 หาย');
  if (!p.priceUsd) out.push('priceUsd หาย');
  return out;
};

const cases: Case<unknown>[] = [
  {
    name: 'Dexscreener tokens — BONK (Raydium / Orca / DLMM / CLMM)', url: `https://api.dexscreener.com/latest/dex/tokens/${BONK}`, schema: dex,
    expect: (j) => {
      const ids = new Set(((j as DexResp).pairs ?? []).map((p) => p.dexId));
      return ['raydium', 'orca', 'meteora'].filter((d) => !ids.has(d)).map((d) => `ไม่เจอ pool ของ ${d}`);
    },
  },
  ...Object.entries(POOLS).map(([k, addr]): Case<unknown> => ({
    name: `Dexscreener pair — ${k}`, url: `https://api.dexscreener.com/latest/dex/pairs/solana/${addr}`, schema: dex,
    expect: (j) => pairFields(j as DexResp),
  })),
  { name: 'Dexscreener tokens — DEGEN (Base, EVM)', url: `https://api.dexscreener.com/latest/dex/tokens/${DEGEN}`, schema: dex, expect: (j) => pairFields(j as DexResp) },
  {
    name: 'Dexscreener pair — not found', url: 'https://api.dexscreener.com/latest/dex/pairs/solana/11111111111111111111111111111111', schema: dex,
    expect: (j) => ((j as DexResp).pairs ? ['คาดว่า pairs: null'] : []),
  },
  {
    name: 'GeckoTerminal OHLCV — BONK Raydium 1h', schema: gtOhlcvResponse,
    url: `https://api.geckoterminal.com/api/v2/networks/solana/pools/${POOLS.raydium}/ohlcv/hour?aggregate=1&limit=50&currency=usd`,
    expect: (j) => {
      const cs = candlesFromGt(j as Parameters<typeof candlesFromGt>[0]);
      return cs.length < 10 ? [`ได้แค่ ${cs.length} แท่ง`] : [];
    },
  },
  { name: 'RugCheck report — BONK', url: `https://api.rugcheck.xyz/v1/tokens/${BONK}/report`, schema: rugReportSchema },
  { name: 'RugCheck summary — BONK', url: `https://api.rugcheck.xyz/v1/tokens/${BONK}/report/summary`, schema: rugSummarySchema },
  {
    name: 'Honeypot.is — DEGEN (Base)', url: `https://api.honeypot.is/v2/IsHoneypot?address=${DEGEN}&chainID=8453`, schema: honeypotSchema,
    expect: (j) => (typeof (j as { honeypotResult?: { isHoneypot?: unknown } }).honeypotResult?.isHoneypot === 'boolean' ? [] : ['honeypotResult.isHoneypot หาย']),
  },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function run(): Promise<number> {
  const results: Result[] = [];
  for (const c of cases) {
    let res: Response;
    try {
      res = await fetch(c.url, { headers: { accept: 'application/json', 'user-agent': 'meme-entry-check-live' }, signal: AbortSignal.timeout(20_000) });
    } catch (e) {
      results.push({ name: c.name, status: 'unreachable', note: String((e as Error).message ?? e) });
      continue;
    }
    if (!res.ok) {
      results.push({ name: c.name, status: res.status >= 500 || res.status === 429 ? 'unreachable' : 'changed', note: `HTTP ${res.status}` });
    } else {
      try {
        const v = parse(c.name, c.schema, await res.json());
        const problems = [...(c.expect?.(v) ?? []), ...dropped.splice(0)];
        results.push({ name: c.name, status: problems.length ? 'changed' : 'ok', note: problems.join('; ') });
      } catch (e) {
        results.push({ name: c.name, status: 'changed', note: e instanceof SchemaError ? e.message : String(e) });
      }
    }
    await sleep(c.url.includes('geckoterminal') ? 6500 : 1200); // stay well inside every rate limit
  }
  const icon = { ok: '✅', changed: '❌', unreachable: '⚠️' } as const;
  for (const r of results) console.log(`${icon[r.status]} ${r.name}${r.note ? ` — ${r.note}` : ''}`);
  const changed = results.filter((r) => r.status === 'changed').length;
  const down = results.filter((r) => r.status === 'unreachable').length;
  console.log(`\n${results.length - changed - down}/${results.length} ตรงรูปแบบเดิม · ${changed} เปลี่ยน · ${down} ติดต่อไม่ได้`);
  return changed ? 1 : down ? 2 : 0;
}

process.exitCode = await run();
