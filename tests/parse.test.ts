import { parseGtOhlcv } from '../src/core/candles';
import { pickTF } from '../src/core/chains';
import { esc, fmtPrice, fmtUsd, safeUrl } from '../src/core/format';
import { parseInput, parseMany, parsePairPath } from '../src/core/parse';
import { SchemaError } from '../src/core/validate';
import { fixture } from './helpers';

describe('parseInput', () => {
  it('reads Dexscreener links', () => {
    expect(parseInput('https://dexscreener.com/solana/5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9?x=1')).toEqual({
      type: 'pair', chain: 'solana', addr: '5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9',
    });
  });
  it('reads Solana and EVM CAs', () => {
    expect(parseInput(' DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 ')).toEqual({ type: 'token', addr: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' });
    expect(parseInput('0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed')?.type).toBe('token');
  });
  it('rejects junk', () => {
    expect(parseInput('hello')).toBeNull();
    expect(parseInput('')).toBeNull();
  });
});

describe('parseMany', () => {
  it('splits on newlines/spaces/commas and de-duplicates case-insensitively', () => {
    const r = parseMany('0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed, 0x4ED4E862860BED51A9570B96D89AF5E1B0EFEFED\nDezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263;junk');
    expect(r).toHaveLength(2);
  });
});

describe('parsePairPath', () => {
  it('accepts pair pages only', () => {
    expect(parsePairPath('/solana/5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9')).toEqual({ chain: 'solana', pair: '5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9' });
    expect(parsePairPath('/base/0x4ed4e862860bed51a9570b96d89af5e1b0efefed/')).not.toBeNull();
    expect(parsePairPath('/new-pairs/solanaaaaaaaaaaaaaaaaaaaaaaaa')).toBeNull();
    expect(parsePairPath('/solana')).toBeNull();
    expect(parsePairPath('/')).toBeNull();
  });
});

describe('pickTF', () => {
  it('maps pool age to timeframe; < 2h → no trade', () => {
    expect(pickTF(1.9)).toBeNull();
    expect(pickTF(2)).toBe('5m');
    expect(pickTF(30)).toBe('15m');
    expect(pickTF(200)).toBe('1h');
    expect(pickTF(1e6)).toBe('1h');
    // unknown age (missing pairCreatedAt) → no auto TF, same as "too young"
    expect(pickTF(NaN)).toBeNull();
    expect(pickTF(Infinity)).toBeNull();
  });
});

describe('parseGtOhlcv', () => {
  it('sorts the newest-first real response ascending', () => {
    const cs = parseGtOhlcv(fixture('gt-ohlcv-bonk-1h.json'));
    expect(cs.length).toBe(300);
    for (let i = 1; i < cs.length; i++) expect(cs[i].t).toBeGreaterThan(cs[i - 1].t);
    expect(cs[0].h).toBeGreaterThanOrEqual(cs[0].l);
  });
  it('rejects malformed responses instead of guessing', () => {
    expect(() => parseGtOhlcv(null)).toThrow(SchemaError);
    expect(() => parseGtOhlcv({ data: { attributes: { ohlcv_list: [[1, 'x']] } } })).toThrow(/data.attributes.ohlcv_list\[0\] — ต้องเป็น array\(6\)/);
  });
});

describe('format', () => {
  it('formats tiny prices with significant digits', () => {
    expect(fmtPrice(0.000002189)).toBe('$0.000002189');
    expect(fmtPrice(1.5)).toBe('$1.5000');
    expect(fmtPrice(0)).toBe('–');
  });
  it('compacts USD', () => expect(fmtUsd(1234567)).toBe('$1.23M'));
  it('escapes HTML', () => expect(esc('<img src=x onerror="a">')).toBe('&lt;img src=x onerror=&quot;a&quot;&gt;'));
  it('allows only http(s) URLs', () => {
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl('https://x.com/a')).toBe('https://x.com/a');
  });
});
