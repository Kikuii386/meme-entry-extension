import { parseGtOhlcv } from '../src/core/candles';
import {
  dexPairsResponse, gtOhlcvResponse, honeypotSchema, rugReportSchema, rugSummarySchema,
} from '../src/core/schemas';
import { arr, nullable, num, obj, opt, parse, SchemaError, str } from '../src/core/validate';
import { fixture } from './helpers';

describe('validator', () => {
  it('names the source and the path of the first mismatch', () => {
    const s = obj({ a: obj({ b: arr(num) }) });
    expect(() => parse('X', s, { a: { b: [1, 'two'] } })).toThrow('X: รูปแบบข้อมูลไม่ตรง ที่ a.b[1] — ต้องเป็น number แต่ได้ string "two"');
  });
  it('rejects NaN/Infinity as numbers', () => {
    expect(() => parse('X', num, NaN)).toThrow(SchemaError);
    expect(() => parse('X', num, Infinity)).toThrow(SchemaError);
  });
  it('opt allows absence, nullable requires presence', () => {
    const s = obj({ o: opt(str), n: nullable(str) });
    expect(parse('X', s, { n: null })).toEqual({ n: null });
    expect(() => parse('X', s, {})).toThrow(/n — ต้องเป็น value or null/);
  });
  it('keeps unknown keys (passthrough)', () => {
    expect(parse('X', obj({ a: num }), { a: 1, extra: 'x' })).toEqual({ a: 1, extra: 'x' });
  });
});

describe('real API responses match the schemas', () => {
  const dex = dexPairsResponse();
  it.each([
    'dex-tokens-bonk.json', // Raydium, Orca (wp), Meteora DLMM / DYN, CLMM, CPMM
    'dex-tokens-degen.json', // Base (EVM), incl. a pair without pairCreatedAt
    'dex-tokens-pumpswap.json',
    'dex-pair-orca.json', // /pairs endpoint shape
  ])('Dexscreener %s', (f) => {
    const raw = fixture(f);
    const j = parse('Dexscreener', dex, raw);
    expect(j.pairs!.length).toBe(raw.pairs.length); // nothing dropped
  });
  it('Dexscreener "not found" is pairs: null (valid, empty)', () => {
    expect(parse('Dexscreener', dex, fixture('dex-pair-notfound.json')).pairs).toBeNull();
  });
  it.each(['gt-ohlcv-bonk-1h.json', 'gt-ohlcv-pumpswap-15m.json'])('GeckoTerminal %s', (f) => {
    expect(() => parse('GT', gtOhlcvResponse, fixture(f))).not.toThrow();
    expect(parseGtOhlcv(fixture(f)).length).toBe(300);
  });
  it.each(['rug-bonk.json', 'rug-pumpswap.json', 'rug-mint-open.json', 'rug-lp-unlocked.json'])('RugCheck report %s', (f) => {
    expect(() => parse('RugCheck', rugReportSchema, fixture(f))).not.toThrow();
  });
  it('RugCheck reports an enabled mint authority as an account object — still a ❌', async () => {
    const { safetyChecks } = await import('../src/core/safety');
    const data = parse('RugCheck', rugReportSchema, fixture('rug-mint-open.json'));
    expect(typeof data.mintAuthority).toBe('object');
    const pair = { chainId: 'solana', dexId: 'pumpswap', pairAddress: 'P', baseToken: { address: 'T', name: 'T', symbol: 'T' } };
    const items = safetyChecks({ pair, totalLiq: 0, poolCount: 1, others: 0 }, { full: true, data }, null, 48);
    expect(items.find((i) => i.label === 'Mint authority')?.status).toBe('fail');
  });
  it('RugCheck summary', () => {
    expect(parse('RugCheck', rugSummarySchema, fixture('rug-bonk-summary.json')).risks).toHaveLength(1);
  });
  it('Honeypot.is (Base)', () => {
    expect(parse('HP', honeypotSchema, fixture('hp-degen.json')).honeypotResult?.isHoneypot).toBe(false);
  });
});

describe('malformed responses are errors, not guesses', () => {
  const dex = dexPairsResponse();
  it('Dexscreener without `pairs`, or with a non-array', () => {
    expect(() => parse('Dexscreener', dex, {})).toThrow(/pairs/);
    expect(() => parse('Dexscreener', dex, { pairs: 'x' })).toThrow(SchemaError);
    expect(() => parse('Dexscreener', dex, '<html>')).toThrow(SchemaError);
  });
  it('drops (and reports) a single broken pair but keeps the rest', () => {
    const raw = fixture('dex-tokens-bonk.json');
    raw.pairs[1].priceUsd = 'abc';
    delete raw.pairs[2].baseToken;
    const dropped: string[] = [];
    const j = parse('Dexscreener', dexPairsResponse((p) => dropped.push(p)), raw);
    expect(j.pairs).toHaveLength(raw.pairs.length - 2);
    expect(dropped).toEqual(['pairs[1].priceUsd', 'pairs[2].baseToken']);
  });
  it('RugCheck: an empty object can never read as "authorities revoked"', () => {
    expect(() => parse('RugCheck', rugReportSchema, {})).toThrow(/mintAuthority/);
    const r = fixture('rug-bonk.json');
    r.topHolders[0].pct = '5%';
    expect(() => parse('RugCheck', rugReportSchema, r)).toThrow(/topHolders\[0\]\.pct/);
  });
  it('Honeypot.is: wrong types fail', () => {
    expect(() => parse('HP', honeypotSchema, { honeypotResult: { isHoneypot: 'no' } })).toThrow(/isHoneypot/);
    expect(() => parse('HP', honeypotSchema, null)).toThrow(SchemaError);
  });
  it('GeckoTerminal: short rows, strings, or no list', () => {
    expect(() => parseGtOhlcv({ data: { attributes: { ohlcv_list: [[1, 2, 3]] } } })).toThrow(SchemaError);
    expect(() => parseGtOhlcv({ data: { attributes: { ohlcv_list: [[1, 2, 3, 4, '5', 6]] } } })).toThrow(SchemaError);
    expect(() => parseGtOhlcv(fixture('gt-notfound-404.json'))).toThrow(/data/);
  });
});
