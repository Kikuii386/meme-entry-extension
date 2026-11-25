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
| **Chart-corner table** (primary) | Chart iframe found and ≥ 300×200 px | Max 6 rows, see §3 |
| **Drawings on the chart** | TradingView API found | Signal arrow, entry, stop, target lines, see §4 |
| **Fallback badge** | Chart not found, or table can't be placed | One line: verdict + setup + TF, bottom-right of the viewport |

- There is **no floating panel**. Delete any existing one; do not keep it behind a setting.
- The table sits **inside the chart's top-right corner, left of the price scale and below the chart toolbar**. Compute the position from the chart iframe's bounding rect (`iframe[id^="tradingview_"]`), offset for the price scale (~72 px) and toolbar (~44 px), plus a 12–16 px inset. Track it with `ResizeObserver` on the iframe and a `scroll`/`resize` listener, not a polling timer.
- Our UI lives in a **Shadow DOM** host with `:host { all: initial; }` so Dexscreener's CSS cannot touch it.
- Hide the table while the chart is loading or too small. Never cover the price scale, the chart toolbar or the TradingView legend.

## 2. Look: borrow the chart's own palette

Use TradingView's dark-theme colors so our text and lines match the candles the trader sees. Do not invent an accent color.

| Token | Value | Use |
|---|---|---|
| `--bg` | `rgba(19, 23, 34, var(--opacity, 0.82))` | Table background (TradingView dark pane); opacity adjustable 0.4–1 in settings |
| `--line` | `#2A2E39` | The table's single outer border and row separators |
| `--text` | `#D1D4DC` | Values |
| `--muted` | `#787B86` | Labels, secondary info |
| `--up` | `#089981` | Entry verdict, targets, gains |
| `--down` | `#F23645` | No-trade verdict, stop, losses, failed safety |
| `--wait` | `#F7A600` | Wait verdict, warnings |

- Font: `-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif` (TradingView's stack). 12 px, line-height 18 px. `font-variant-numeric: tabular-nums` on every number. **No monospace font.**
- Radius 2 px (TradingView's own tooltips are nearly square). No shadow, no gradient, no blur, no glow.
- Color carries meaning only: up / down / wait. Everything else is `--text` or `--muted`.
- No emoji, no icons. A verdict is a colored word, not a symbol.

## 3. The table

Two columns, labels left (`--muted`), values right-aligned (`--text`), a third column for % when present. Sentence case everywhere. One row per fact.

**Entry state (6 rows):**
```
Entry                Pullback 15m
Entry price          0.001719
Stop                 0.001660   −3.4%
T1                   0.001807   +5.1%
Next                 +12%  +20%  +32%
Safety               Passed
```

**Wait state (≤ 4 rows):** the reason replaces the setup name; show the price to watch.
```
Wait                 RSI 84
Watch                0.001702   EMA20
Stop if entered      0.001640   −3.6%
Safety               Passed
```

**No-trade state (2 rows):** the first failing check is the reason; nothing else.
```
No trade             Mint open
Safety               3 checks failed
```

**Unknown state:** `Incomplete data` + which source is missing (`RugCheck`, `Candles`…), colored `--wait`. Never show `Entry` when data is incomplete.

Rules:
- Verdict word: `Entry` (`--up`), `Wait` (`--wait`), `No trade` (`--down`), `Incomplete data` (`--wait`).
- Reasons are **≤ 3 words** and use trader shorthand: `RSI 84`, `+48% vs EMA20`, `Vol fading`, `Below VWAP`, `Mint open`, `LP 32%`, `Top holder 9%`, `Pool < 2h`.
- Prices use the app's `fmtPrice` (significant digits, no `$`). Percentages always signed: `+5.1%`, `−3.4%` (real minus sign U+2212).
- Never write sentences, explanations, advice or disclaimers in the table.
- **Click the table** to expand it in place: full safety checklist (label + value, failed rows in `--down`), all ladder targets T1–T8 with prices, moonbag stop, data age. Click again or press Escape to collapse. The expanded view follows the same type and color rules.
- Small actions (add to watchlist, run backtest, change TF) live in the expanded view as plain text buttons in `--muted` that turn `--text` on hover. No filled buttons.

**No layout shift on expand/collapse.** Expanding or collapsing must never move or resize what the trader was looking at:
- The card has one fixed width (280 px) collapsed and expanded; it never sizes itself to its content.
- Its top and right edges stay put; expanding only grows it downward. From the fallback badge, the expanded card keeps the badge's right and bottom edges and grows upward. It never jumps to another place.
- `table-layout: fixed` with fixed label / value / % column widths. Text that doesn't fit is cut with `…` and shown whole in the cell's `title`.
- Reserve the scrollbar's space from the start (`scrollbar-gutter: stable`) so a scrollbar appearing never pushes the content.
- Button rows never wrap: a fixed grid or one fixed-width row.
- No transitions or animations on size or position.
- Test it: the card's top / right (or right / bottom for the badge) and width are equal before and after expanding.

## 4. Drawing on the chart

Use the TradingView Charting Library API that Dexscreener's chart exposes. Run a script in the page's MAIN world in every frame (`"world": "MAIN"`, `"all_frames": true`, `"match_about_blank": true`, `"match_origin_as_fallback": true`).

- Find the chart: try `tradingViewApi`, `TradingViewApi`, `tvWidget`, `widget` on the frame's `window`; use `.activeChart()` (or `.chart()`) and accept it only if `createShape` is a function. **Look the chart up fresh before every draw**: the chart object is replaced when the symbol or interval changes.
- The chart iframe can be rewritten with `document.open()`, which drops listeners. Re-attach the message listener when that happens.
- Read the chart's own candles with `exportData({ includeTime: true, includeSeries: true })` so drawings line up with what the trader sees. Use GeckoTerminal only for the background watchlist scan or when `exportData` fails.

What to draw (all `lock: true`, `disableSelection: true`, `disableSave: true`, `disableUndo: true`, `zOrder: "top"`):

| Shape | Where | Style |
|---|---|---|
| `arrow_up` | Signal candle (last closed bar that gave Entry) | `--up`, no text |
| `horizontal_ray` | Entry price, from the signal bar | `--muted`, dashed, label `Entry` |
| `horizontal_ray` | Stop | `--down`, solid 1 px, label `Stop −3.4%` |
| `horizontal_ray` | Each ladder target T1–T8 that is above price | `--up`, dotted 1 px, label `T1 +5.1%` |

- Remove everything we drew before redrawing (keep the entity ids). Never touch shapes or studies the user created.
- Give each `createShape` call a 3 s timeout. If drawing fails, report it in the expanded table (`Chart lines unavailable`) and carry on; the table and verdict must still work.
- Settings: `Draw on chart` on/off; `Targets drawn` (T1 only / T1–T3 / all).
- Don't add indicators (studies) to the user's chart unless they turn it on.

## 5. Fallback badge

If the chart iframe or API is not found within ~10 s, show a single-line badge fixed bottom-right (16 px from edges):
```
Entry   Pullback 15m   Stop −3.4%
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
- Test: table states (entry / wait / no trade / incomplete) render the exact strings above; no emoji or ALL-CAPS in rendered text; drawings are removed on symbol change; fallback badge appears when the iframe is missing.

## 8. Before you finish

- Look at it on a real Dexscreener pair page next to the candles. If anything draws the eye more than the candles do, tone it down.
- Count rows: entry ≤ 6, wait ≤ 4, no trade ≤ 2.
- Read every visible string aloud; if it's a sentence, cut it.
- Do not copy code from the colleague's extension (`~/Git/EA-Sports`) without the owner's permission. The approach (TradingView API in the MAIN world, corner table) is general knowledge; write our own implementation.
