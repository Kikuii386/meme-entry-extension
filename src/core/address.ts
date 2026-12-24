// Pool addresses (v0.8.2, owner 24 Dec). Dexscreener pages and links accept a lower-cased Solana address, GeckoTerminal
// does not (404), so what is stored must be the canonical pairAddress from the Dexscreener pairs API.

/** a non-EVM address (no 0x) written all in lower case: base58 addresses are case sensitive, so it cannot be the real one */
export function needsCanonical(chain: string, addr: string): boolean {
  if (!chain || !addr || /^0x/i.test(addr)) return false;
  return addr === addr.toLowerCase() && /[a-z]/.test(addr);
}
