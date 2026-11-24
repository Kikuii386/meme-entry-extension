import { atrArr, emaArr, mean, rsiArr, vwapArr } from '../src/core/indicators';

describe('emaArr', () => {
  it('seeds with the SMA and then smooths', () => {
    const e = emaArr([1, 2, 3, 4, 5], 3);
    expect(e[0]).toBeNull();
    expect(e[1]).toBeNull();
    expect(e[2]).toBeCloseTo(2);
    expect(e[3]).toBeCloseTo(4 * 0.5 + 2 * 0.5);
    expect(e[4]).toBeCloseTo(5 * 0.5 + 3 * 0.5);
  });
  it('returns all nulls when too short', () => {
    expect(emaArr([1, 2], 3)).toEqual([null, null]);
  });
});

describe('rsiArr', () => {
  it('is 100 for a strictly rising series', () => {
    const r = rsiArr(Array.from({ length: 20 }, (_, i) => i + 1), 14);
    expect(r[13]).toBeNull();
    expect(r[14]).toBe(100);
    expect(r[19]).toBe(100);
  });
  it('is 50 for equal alternating moves', () => {
    const c = Array.from({ length: 30 }, (_, i) => (i % 2 ? 11 : 10));
    expect(rsiArr(c, 14)[29]).toBeGreaterThan(45);
    expect(rsiArr(c, 14)[29]).toBeLessThan(55);
  });
});

describe('atrArr', () => {
  it('equals the constant true range', () => {
    const n = 20;
    const h = Array(n).fill(11), l = Array(n).fill(9), c = Array(n).fill(10);
    const a = atrArr(h, l, c, 14);
    expect(a[12]).toBeNull();
    expect(a[13]).toBeCloseTo(2);
    expect(a[19]).toBeCloseTo(2);
  });
  it('uses gaps from the previous close', () => {
    const a = atrArr([10, 21], [9, 20], [10, 20.5], 1);
    expect(a[1]).toBeCloseTo(11); // |21 − 10|
  });
});

describe('vwapArr', () => {
  it('is cumulative volume-weighted typical price', () => {
    const vw = vwapArr([2, 4], [0, 2], [1, 3], [1, 3]);
    expect(vw[0]).toBeCloseTo(1);
    expect(vw[1]).toBeCloseTo((1 * 1 + 3 * 3) / 4);
  });
  it('falls back to typical price with zero volume', () => {
    expect(vwapArr([3], [1], [2], [0])[0]).toBe(2);
  });
});

it('mean of empty is 0', () => expect(mean([])).toBe(0));
