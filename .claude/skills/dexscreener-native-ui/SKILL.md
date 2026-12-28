---
name: dexscreener-native-ui
description: Use whenever you build or change anything the Meme Entry extension shows on a Dexscreener page — the chart-corner table, lines and arrows drawn on the chart, the fallback badge, or their copy and styling. Makes the UI read as part of the TradingView chart, not as an app panel.
---

# Dexscreener-native UI

The extension's signal must look like it belongs to the chart the trader is already watching. The reference point is a TradingView indicator: quiet, dense, numbers first, colors that match the candles. It must never look like a floating app, a dashboard card or an AI-generated panel.

The trader wants three things, in this order: **the verdict, the prices to act on, nothing else unless asked.**

## 1. Where things go

| Surface | When | Contents |
|---|---|---|
| **Chart-corner table** (primary) | Chart iframe found and ≥ 300×200 px | Max 6 rows + one button row under Safety, see §3 |
| **Drawings on the chart** | TradingView API found | Buy below / entry / stop / floor lines, the user's trade arrows, switchable signal arrows, see §4 |
| **Fallback badge** | Chart not found, or table can't be placed | One line: verdict + reason, bottom-right of the viewport |

- There is **no floating panel**. Delete any existing one; do not keep it behind a setting.
- The table sits **inside the chart's top-right corner, left of the price scale and below the chart toolbar**. Compute the position from the chart iframe's bounding rect (`iframe[id^="tradingview_"]`), offset for the price scale (~72 px) and toolbar (~44 px), plus a 12–16 px inset. Track it with `ResizeObserver` on the iframe and a `scroll`/`resize` listener, not a polling timer.
- Our UI lives in a **Shadow DOM** host with `:host { all: initial; }` so Dexscreener's CSS cannot touch it.
- The card appears at once (owner, v0.8.4): stored data marked `Data from 13:50` in `--wait` (v0.8.6), else `Loading…`, then what is known with `Safety  checking` / `Candles  waiting`; an Entry that is not confirmed is `Entry  Checking` in `--wait`, never green; the badge stands in until the chart is found. Hide the table while the chart is too small. A failed refresh keeps the card and drawings, with `Data from 08:52` in `--wait` as the last row. Never cover the price scale, the chart toolbar or the TradingView legend.

## 2. Look: borrow the chart's own palette

Use TradingView's dark-theme colors so our text and lines match the candles the trader sees. Do not invent an accent color.

| Token | Value | Use |
|---|---|---|
| `--bg` | `rgba(19, 23, 34, var(--opacity, 0.82))` | Table background (TradingView dark pane); opacity adjustable 0.4–1 in settings |
| `--line` | `#2A2E39` | The table's single outer border and row separators |
| `--text` | `#D1D4DC` | Values |
| `--muted` | `#787B86` | Labels, secondary info |
| `--up` | `#089981` | Entry verdict, `Sell 10%`, signal arrows, gains |
| `--down` | `#F23645` | No-trade verdict, stop, losses, failed safety |
| `--wait` | `#F7A600` | Wait verdict, warnings |

- Font: `-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif` (TradingView's stack). 13 px, line-height 20 px. `font-variant-numeric: tabular-nums` on every number. **No monospace font.**
- Radius 2 px (TradingView's own tooltips are nearly square). No shadow, no gradient, no blur, no glow.
- Color carries meaning only: up / down / wait. Everything else is `--text` or `--muted`.
- No emoji, no icons. A verdict is a colored word, not a symbol.

## 3. The table

Two columns, labels left (`--muted`), values right-aligned (`--text`), a third column for % when present. Sentence case everywhere, except the order labels `Sell All` and `Stop Hit`, which capitalize every word. One row per fact.

States follow docs/v0.3-spec.md §5. The button row sits under Safety and does not count toward the row limit. Wait and Entry show `Watch` / `Entered` / `Backtest` there, visible before the card expands. Holding keeps one shortcut on that row.

**Wait (≤ 4 rows + the button row):**
```
Wait                 24h −4.2%
Buy below            0.000745   −6.1%
3d / 24h             −9.8%   −4.2%
Safety               Passed
         Watch    Entered    Backtest
```

**Entry (≤ 6 rows + the button row):**
```
Entry                Drop 15m
Entry price          0.000731
3d / 24h             −15.2%   −10.4%
Stop                 0.000366   −50%
Sell 10%            RSI > 80   now 41
Safety               Passed
         Watch    Entered    Backtest
```

**Holding (a trade the user pressed `Entered` on):**
```
Holding              Sold 3/9
Entry price          0.000731
Stop                 0.000366   −50%
Floor                0.000950          ← only after at least one sale: entry + half of the first gain
Next sell            RSI > 80   now 64
Safety               Passed
                     Sold 10%
```
With `Sell 10%` due, a row `RSI  82` (that bar's 15m RSI, 0 decimals) follows it. When a rule applies, the first row becomes `Sell 10%` (`--up`), `Sell All` (`--down`) or `Stop Hit` (`--down`) with the bar time, and the button becomes `Sold 10%` (Sell 10%) or `Closed` (Sell All / Stop Hit). 10% always means 10% of the amount bought at entry (one of ten parts), not 10% of what is left; the counter stays `Sold n/9`.

**No trade (2 rows; `Watch` / `Entered` under them, always enabled):** the first failing filter is the reason. A held coin keeps its Holding card; its Safety row says that reason in `--down`.
```
No trade             Quote JUP
Safety               3 checks failed
```

**Unknown state:** `Incomplete data` + which source is missing (`Quote`, `Candles`…), colored `--wait`. Never show `Entry` when data is incomplete. A chart that cannot be read adds a last row in `--wait` with the reason and, when one helps, a muted text button in the same row (v0.8.7): `Chart is on D  Switch to 15m`, `Turn on Volume`, `Chart has 120 bars, needs 290`, `Chart not loaded  Retry`, `Dexscreener not answering  Retry`. The chart's timeframe changes only on that click. `Loading…` stays at most 15 s.

Rules:
- Verdict word: `Entry` (`--up`), `Wait` (`--wait`), `Holding` (`--text`), `No trade` (`--down`), `Incomplete data` (`--wait`).
- Reasons are **≤ 3 words**: `Drop 15m`, `24h −4.2%`, `Pool < 4d`, `Liq < $5K`, `Liq/MC 3%`, `Quote JUP`, `No sells 24h`, `Stablecoin`, `No trades 40m`.
- Prices use `fmtNum` (3 significant digits, no `$`: `0.000731`). Percentages always signed: `+5.1%`, `−3.4%` (real minus sign U+2212).
- Never write sentences, explanations, advice or disclaimers in the table.
- **Button row under Safety**, text in `--muted` that turns `--text` on hover, never a filled button. Wait / Entry: `Watch`/`Unwatch`, `Entered`, `Backtest`, visible before expand. `Watch` and `Entered` do not expand the card. `Backtest` expands it so the result is visible. Holding: one shortcut (`Sold 10%` or `Closed`); pressing it never expands the card. `Entered` / `Edit entry` open a price box in that row (`Entered`: empty at first, then the price read at that moment; never an old one) with `Confirm` / `Cancel`.
- **Click the table** to expand it in place: the trade's presses (time, price; a muted `Edit` after each `Sold n` opens the price box, v0.8.5), the six filters (label + value, failed rows in `--down`), data age and candle source, Holding's buttons (`Sold 10%`, `Closed`, `Edit entry`, `Undo`) in a fixed 3-column grid, and three switch rows `Entry signals` / `Sell signals` / `Closed trades` with `On` / `Off` as text. Click again or press Escape to collapse.

**No layout shift on expand/collapse.** Expanding or collapsing must never move or resize what the trader was looking at:
- The card has one fixed width (320 px) collapsed and expanded; it never sizes itself to its content.
- Its top and right edges stay put; expanding only grows it downward. From the fallback badge, the expanded card keeps the badge's right and bottom edges and grows upward. It never jumps to another place.
- `table-layout: fixed` with fixed label / value / % column widths. Text that doesn't fit is cut with `…`. **No tooltips on Dexscreener:** no `title` attribute anywhere in the card (inputs use `aria-label`).
- Reserve the scrollbar's space from the start (`scrollbar-gutter: stable`) so a scrollbar appearing never pushes the content.
- Button rows never wrap: a fixed grid or one fixed-width row.
- No transitions or animations on size or position.
- Test it: the card's top / right (or right / bottom for the badge) and width are equal before and after expanding.

## 4. Drawing on the chart

Use the TradingView Charting Library API that Dexscreener's chart exposes. Run a script in the page's MAIN world in every frame (`"world": "MAIN"`, `"all_frames": true`, `"match_about_blank": true`, `"match_origin_as_fallback": true`).

- Find the chart: try `tradingViewApi`, `TradingViewApi`, `tvWidget`, `widget` on the frame's `window`; use `.activeChart()` (or `.chart()`) and accept it only if `createShape` is a function. **Look the chart up fresh before every draw**: the chart object is replaced when the symbol or interval changes.
- The chart iframe can be rewritten with `document.open()`, which drops listeners. Re-attach the message listener when that happens.
- Read the chart's own candles with `exportData({ includeTime: true, includeSeries: true })` so drawings line up with what the trader sees. The card never asks GeckoTerminal (v0.8.7): only the background scan and the backtest fallback do.

What to draw (all `lock: true`, `disableSelection: true`, `disableSave: true`, `disableUndo: true`, `zOrder: "top"`), per docs/v0.3-spec.md §6:

| Shape | When | Style |
|---|---|---|
| `horizontal_line` | Wait | `Buy below`, `--wait`, dashed |
| `horizontal_line` | Entry | `Buy now` at the Buy below price, `--up`, solid 3 px; no Entry or Stop line (v0.8.6) |
| `horizontal_line` | Holding | `My entry` `--text` solid 1 px · `Stop −50%` `--down` solid 1 px |
| `horizontal_line` | Holding after a sale | `Floor`, `--muted` |
| `arrow_up` / `arrow_down` | Holding (always), closed trades (switch) | `--text`: arrow up at the `Entered` press, arrow down at each `Sold` press, the result (`+18%`) only on the close — from the recorded times, never computed |
| `arrow_up` | `Entry signals` switch | `--up` at each day's signal bar |
| `arrow_down` | `Sell signals` switch | `--muted` at each closed 15m bar with RSI ≥ 80 and trades (not in the first 100 bars); on a held pair none from the entry bar on |
| `arrow_down` | Holding (always) | `--wait` at the high of each bar where the held trade's rules said `Sell 10%` (same as the card and Telegram), recomputed on every draw |

Arrows stay put: closed bars only, tied to the chart bar's open time, recomputed from the chart's own loaded bars on every draw (never from GeckoTerminal; no chart bars, no arrows), drawn as a keyed diff (nothing is cleared and redrawn on an update; ours are cleared only on a symbol or chart-unit change). No signal arrows on a chart coarser than 15m.

- **Never touch the user's drawings**: remove or change only entity ids we created; never `removeAllShapes`. Ours that vanish (the user pressed Remove drawings) are drawn again on the next update.
- Give each `createShape` call a 3 s timeout. If drawing fails, report it in the expanded table (`Chart lines unavailable`) and carry on; the table and verdict must still work.
- Don't add indicators (studies) to the user's chart unless they turn it on.

## 5. Fallback badge

If the chart iframe or API is not found within ~10 s, show a single-line badge fixed bottom-right (16 px from edges):
```
Entry   Drop 15m
```
Same tokens as the table. Click opens the same expanded view. Log `chart-not-found` once to the error log.

## 6. Avoid these (they read as AI-made)

- Floating panels, cards inside cards, rounded corners above 4 px, drop shadows, glassmorphism, gradients
- Emoji or icons as status (✅ ⚠️ ❌ 🎯 📊), decorative icons in labels
- ALL-CAPS labels, letter-spaced eyebrows, headings like `SETUP & PLAN`
- Meta strings joined with middle dots (`A · B · C`), `→` after button text, `WORD — phrase` labels
- Monospace for numbers; use tabular numerals of the UI font
- Explanations, tips, "not financial advice" lines inside the chart overlay (they belong in the popup's About page)
- Any color that does not mean up / down / wait
- Fade-and-slide entrances, and any transition of size or position (expand/collapse is instant)

## 7. Stability rules for the UI layer

- The verdict is computed in the background from API data only. The UI layer only places and draws; a Dexscreener change can move or hide the UI, never change the verdict.
- Keep every page-specific selector and global name in **one file** (`src/content/anchors.ts`) with a comment per entry saying what it finds.
- Each anchor has an ordered list of strategies; if all fail, use the fallback badge.
- `npm run check:anchors` opens a real Dexscreener pair page (Playwright) and reports which anchors were found. Run it before every release.
- Test: table states (wait / entry / holding / no trade / incomplete) render the exact strings above; no emoji, ALL-CAPS or middle dot in rendered text; arrows stay identical through older bars, TF changes and updates; the user's drawings survive switches and symbol / TF changes; fallback badge appears when the iframe is missing.

## 8. Before you finish

- Look at it on a real Dexscreener pair page next to the candles. If anything draws the eye more than the candles do, tone it down.
- Count rows: entry ≤ 6, wait ≤ 4, no trade ≤ 2 (the shortcut button row not counted).
- Read every visible string aloud; if it's a sentence, cut it.
- Do not copy code from the colleague's extension (`~/Git/EA-Sports`) without the owner's permission. The approach (TradingView API in the MAIN world, corner table) is general knowledge; write our own implementation.
