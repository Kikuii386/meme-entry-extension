export type ParsedInput = { type: 'pair'; chain: string; addr: string } | { type: 'token'; addr: string };

const ADDR = /(0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})/;

/** CA or Dexscreener link → what to look up. */
export function parseInput(s: string | null | undefined): ParsedInput | null {
  const str = (s || '').trim();
  const m = str.match(/dexscreener\.com\/([a-z0-9-]+)\/([A-Za-z0-9_-]{20,})/i);
  if (m) return { type: 'pair', chain: m[1].toLowerCase(), addr: m[2] };
  const a = str.match(ADDR);
  if (a) return { type: 'token', addr: a[1] };
  return null;
}

/** Many CAs / links separated by newlines, spaces, commas or semicolons; de-duplicated. */
export function parseMany(text: string | null | undefined): ParsedInput[] {
  const parts = (text || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  const out: ParsedInput[] = [];
  const seen = new Set<string>();
  for (const s of parts) {
    const inp = parseInput(s);
    if (!inp) continue;
    const key = inp.addr.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(inp);
  }
  return out;
}

// First path segments on dexscreener.com that are not chains.
const NON_CHAIN = new Set([
  'new-pairs', 'gainers', 'watchlist', 'portfolio', 'multicharts', 'moonshot', 'token-profiles',
  'advertise', 'login', 'settings', 'search', 'trending', 'top', 'api', 'docs', 'tos', 'privacy',
]);

/** `/solana/<pairAddress>` → {chain, pair}; null for any other page. */
export function parsePairPath(pathname: string): { chain: string; pair: string } | null {
  const m = pathname.match(/^\/([a-z0-9-]+)\/([A-Za-z0-9_-]{20,90})\/?$/);
  if (!m || NON_CHAIN.has(m[1])) return null;
  return { chain: m[1], pair: m[2] };
}
