// MAIN-world entry (manifest: world MAIN, all_frames, match_about_blank, match_origin_as_fallback).
// One agent per frame; a second injection into the same frame does nothing.
import { createAgent } from './agent';

const KEY = '__memeEntryPageAgent';
const w = window as unknown as Record<string, unknown>;
if (!w[KEY]) {
  try {
    w[KEY] = createAgent(window);
  } catch {
    /* never break the page */
  }
}
