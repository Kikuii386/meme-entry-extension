# Meme Entry — Chrome extension for Dexscreener

MV3 extension that screens meme coins on Dexscreener pair pages (v0.3): six Dexscreener-only filters → Drop 15m entry → exits by rule (sell 1/10 on RSI > 80, breakeven, stop −50%, moonbag), shown as a card in the chart corner (Wait / Entry / Holding / No trade) and lines / arrows on the TradingView chart. Trades come only from the user's button presses. Watching + holdings scanned in the background, Telegram alerts, chrome.storage.sync across computers. Single-coin backtest against a once-a-day baseline.

- Full rules: `docs/v0.3-spec.md` (replaces SPEC.md §4–6 and the UI part of §8) and `SPEC.md` for the rest · entry/exit summary for the owner: `README.md` → "เงื่อนไขเข้าออก" · why the rules are what they are: `docs/research-report.md`
- Open work: `docs/next-tasks.md` (read it at the start of every session)

## Talking to the owner

- Reply in **Thai**, short and direct. Technical terms (EMA, ATR, R, backtest) stay in English.
- The owner trades meme coins on Dexscreener and decides position size himself: **never add position-size or money-per-trade features**. Show risk and targets in % and R only.
- When you finish a task, say what changed, what you ran, and anything left — don't recap every step.
- Every strategy change: state the confirm point (which closed bar, which conditions, fill at next open, where stop / targets / trail sit) with a concrete number example.

## Layout

- `src/core/` — pure logic, no DOM/Chrome: `strategy.ts` (Drop 15m entry, Bangkok days), `exits.ts` (exit rules, live + backtest), `safety.ts` + `coinType.ts` (six filters), `decide.ts` (verdict), `backtest.ts`, `indicators.ts`, `candles.ts`, `chartData.ts`, `settings.ts`, `schemas.ts` / `validate.ts`
- `src/background/` — service worker: API client (`api.ts`, `http.ts`, `queue.ts`, `cache.ts`), `analyze.ts`, `watchlist.ts` (scan incl. holdings), `trades.ts` (presses, history), `alerts.ts` + `telegram.ts`, `backtest.ts`, `storage.ts` (sync / local, migrations), `errlog.ts`
- `src/content/` — chart-corner card and fallback badge (`overlay.ts`, `model.ts`, `styles.ts`, `tokens.ts`), signal arrows + cache (`arrows.ts`); **all page selectors and globals live in `anchors.ts`**
- `src/page/` — MAIN-world script that finds the TradingView chart, reads candles (`exportData`) and draws shapes as a keyed diff, touching only its own ids (`agent.ts`)
- `src/sidepanel/` — Chrome side panel (replaces the popup, `docs/side-panel-spec.md`): Holding / Watching / Backtest / Settings tabs + Diagnostics / About (`index.ts`, `store.ts`, `shell.ts`, `model.ts`, `theme.ts`, `pages/`), styles in `static/sidepanel.css`
- `tests/` — vitest; fixtures are real API responses in `tests/fixtures/`

## Commands

```bash
npm test             # ~3 s — run while working
npm run typecheck    # run while working
npm run check        # lint + typecheck + test + build — before every commit
npm run build        # then ⟳ the extension in chrome://extensions and refresh Dexscreener
npm run check:live   # real APIs, slow on purpose (rate limits) — before a release only
npm run check:anchors # real Chrome on a Dexscreener page — before a release only; never leave --keep running
```

Never use `npm run test:watch` in an agent session (it doesn't exit).

## Rules that must not break

- **Fail-safe:** missing or malformed data → ❔ / `Incomplete data`. A verdict is never `Entry` (✅) when any data is incomplete. Any filter fail → `No trade`, overriding everything (pools younger than 4 days are a filter fail).
- **Verdict = API data only.** The UI layer only places and draws; a Dexscreener page change may move or hide the UI, never change the verdict.
- **UI:** follow `.claude/skills/dexscreener-native-ui/SKILL.md` for anything shown on Dexscreener (table, drawings, badge, copy). No floating panels, no emoji, no ALL-CAPS, TradingView palette, no layout shift on expand/collapse.
- **APIs:** public endpoints only (Dexscreener, GeckoTerminal; Telegram Bot API from v0.3 §7), all through the per-host queues in `src/background/` (GeckoTerminal ≈ 10 calls/min keyless). No API keys in the extension. No new host permissions without asking.
- **Backtest honesty:** signal on closed bar → fill next open; stop checked before targets in the same bar; raised stops apply from the next bar; gaps fill at the open; fixed cost per leg (a setting, default 0.5 % since v0.5.0). Judge by mean net return per trade vs random entries, never by win rate. Fewer than 30 trades → "too few to conclude".
- **No copying** from the colleague's extension (`~/Git/EA-Sports`, "EA Volume Breakout") without the owner's permission. Ideas are fine; write our own code.
- Every rule change updates `SPEC.md`, the README section "เงื่อนไขเข้าออก", `CHANGELOG.md` and a test in `tests/rules.test.ts` in the same commit.

## Git workflow

- One commit per finished task, after `npm run check` passes. Short message: what changed and why.
- Stage files explicitly. Never commit `node_modules/`, `dist/`, zips.
- Work on a feature branch; push and open a PR to `main` when a batch is done. **Never merge yourself** — the owner reviews first.
- Releases: bump `version` in the manifest/package, update `CHANGELOG.md`, tag `vX.Y.Z`; the GitHub workflow builds the install zip.
