// The version each bundle was built from (v0.8.9). Files replaced without pressing Reload leave the old background
// running while new pages load the new files: every answer of the background carries its build, and a page that differs
// (or gets no answer) says so. It never reloads the extension itself.

declare const __BUILD__: string | undefined;
/** "0.8.9"; "dev" outside a build (tests), where nothing is compared */
export const BUILD: string = typeof __BUILD__ === 'string' ? __BUILD__ : 'dev';
export const OLD_TEXT = 'Old version still running. Press Reload at edge://extensions';

let old = false;
const heard = new Set<() => void>();
export const isOld = () => old;
/** called when the answer to "is the background another build?" changes */
export function onOld(f: () => void): () => void {
  heard.add(f);
  return () => heard.delete(f);
}
/** the build an answer named; undefined = none (a background from before 0.8.9) or no answer */
export function answeredBuild(build: unknown): void {
  if (BUILD === 'dev') return;
  const next = build !== BUILD;
  if (next === old) return;
  old = next;
  heard.forEach((f) => f());
}
