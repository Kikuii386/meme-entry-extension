// Tiny hand-written response validator (no runtime dependencies).
// A schema is a function that checks a value and returns it typed; on mismatch it
// throws, and `parse` turns that into a SchemaError naming the source and path.

export class SchemaError extends Error {
  constructor(
    readonly source: string,
    readonly path: string,
    readonly expected: string,
    got: string,
  ) {
    super(`${source}: รูปแบบข้อมูลไม่ตรง ที่ ${path || '(root)'} — ต้องเป็น ${expected} แต่ได้ ${got}`);
    this.name = 'SchemaError';
  }
}

class Mismatch {
  constructor(readonly path: string, readonly expected: string, readonly got: string) {}
}

export type Schema<T> = (x: unknown, path: string) => T;
export type Infer<S> = S extends Schema<infer T> ? T : never;

const kind = (x: unknown): string => {
  if (x === null) return 'null';
  if (Array.isArray(x)) return `array(${x.length})`;
  if (typeof x === 'number' && !Number.isFinite(x)) return String(x);
  if (typeof x === 'string') return x.length > 24 ? `string "${x.slice(0, 24)}…"` : `string "${x}"`;
  return typeof x;
};
const fail = (path: string, expected: string, x: unknown): never => {
  throw new Mismatch(path, expected, kind(x));
};

export const str: Schema<string> = (x, p) => (typeof x === 'string' ? x : fail(p, 'string', x));
/** finite number */
export const num: Schema<number> = (x, p) => (typeof x === 'number' && Number.isFinite(x) ? x : fail(p, 'number', x));
/** string holding a finite number (Dexscreener prices) */
export const numStr: Schema<string> = (x, p) =>
  typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x)) ? x : fail(p, 'numeric string', x);
export const bool: Schema<boolean> = (x, p) => (typeof x === 'boolean' ? x : fail(p, 'boolean', x));

/** may be absent (undefined) */
export const opt = <T>(s: Schema<T>): Schema<T | undefined> => (x, p) => (x === undefined ? undefined : s(x, p));
/** may be absent or null */
export const nullish = <T>(s: Schema<T>): Schema<T | null | undefined> => (x, p) => (x == null ? (x as null | undefined) : s(x, p));
/** must be present; null allowed */
export const nullable = <T>(s: Schema<T>): Schema<T | null> => (x, p) => (x === null ? null : x === undefined ? fail(p, 'value or null', x) : s(x, p));

/** first schema that accepts the value wins */
export const oneOf = <A, B>(a: Schema<A>, b: Schema<B>, expected: string): Schema<A | B> => (x, p) => {
  try {
    return a(x, p);
  } catch (e) {
    if (!(e instanceof Mismatch)) throw e;
    try {
      return b(x, p);
    } catch (e2) {
      if (!(e2 instanceof Mismatch)) throw e2;
      return fail(p, expected, x);
    }
  }
};

/** any JSON object (contents not checked) */
export const anyObj: Schema<Record<string, unknown>> = (x, p) =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : fail(p, 'object', x);

export const arr = <T>(s: Schema<T>): Schema<T[]> => (x, p) => {
  if (!Array.isArray(x)) return fail(p, 'array', x);
  return x.map((v, i) => s(v, `${p}[${i}]`));
};

/** Array whose invalid items are dropped (and reported) instead of failing the whole response. */
export const arrLenient = <T>(s: Schema<T>, onDrop?: (path: string, msg: string) => void): Schema<T[]> => (x, p) => {
  if (!Array.isArray(x)) return fail(p, 'array', x);
  const out: T[] = [];
  x.forEach((v, i) => {
    try {
      out.push(s(v, `${p}[${i}]`));
    } catch (e) {
      if (!(e instanceof Mismatch)) throw e;
      onDrop?.(e.path, `ต้องเป็น ${e.expected} แต่ได้ ${e.got}`);
    }
  });
  return out;
};

export const tuple = <T>(s: Schema<T>, len: number): Schema<T[]> => (x, p) => {
  if (!Array.isArray(x) || x.length < len) return fail(p, `array(${len})`, x);
  return x.slice(0, len).map((v, i) => s(v, `${p}[${i}]`));
};

export const record = <T>(s: Schema<T>): Schema<Record<string, T>> => (x, p) => {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return fail(p, 'object', x);
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(x)) out[k] = s(v, `${p}.${k}`);
  return out;
};

type Shape = Record<string, Schema<unknown>>;
type FromShape<S extends Shape> = { [K in keyof S]: Infer<S[K]> };

/**
 * Object with the listed keys validated. Other keys are kept as-is (passthrough),
 * so callers that only read the listed keys stay type-safe.
 */
export const obj = <S extends Shape>(shape: S): Schema<FromShape<S>> => (x, p) => {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return fail(p, 'object', x);
  const src = x as Record<string, unknown>;
  const out: Record<string, unknown> = { ...src };
  for (const [k, s] of Object.entries(shape)) {
    const v = s(src[k], p ? `${p}.${k}` : k);
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out as FromShape<S>;
};

export function parse<T>(source: string, schema: Schema<T>, x: unknown): T {
  try {
    return schema(x, '');
  } catch (e) {
    if (e instanceof Mismatch) throw new SchemaError(source, e.path, e.expected, e.got);
    throw e;
  }
}
