# Side panel spec (v0.4)

Source of truth for replacing the popup with a Chrome side panel. The approved design is in
`docs/design/side-panel/` (open the `.dc.html` files as markup reference: `{{t.x}}` are Terra tokens, `sc-for` / `sc-if` are loops and conditions, the script at the bottom holds sample data and interaction logic). Every page has a light and a dark version (`dark` prop).

Rules that still apply: no emoji, sentence case, no position-size or money-per-trade features, no Import/Export, Watching accepts only Dexscreener pair links, max 50, labels on cards are labels not buttons, `Sold n/10` count (`n/9` once the capital is back, v0.6.0), `Sell All` / `Stop Hit` capitalised, Telegram token never logged.

## 1. Side panel instead of popup

- `static/manifest.json`: add `"sidePanel"` to permissions, add `"side_panel": { "default_path": "sidepanel.html" }`, remove `action.default_popup` (keep `default_icon`).
- Background: call `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` on `runtime.onInstalled` and `runtime.onStartup`. Clicking the toolbar icon opens the panel.
- New entry `src/sidepanel/` (built to `sidepanel.js`, page `static/sidepanel.html`, styles `static/sidepanel.css`). Reuse the logic in `src/popup/*` and `src/shared/backtestView.ts` (data, messages, actions); replace only the rendering. Delete `src/popup`, `popup.html`, `popup.css` when nothing uses them; move their tests.
- The panel stays open while the user switches tabs and while data changes, unlike a popup. So:
  - Subscribe to `chrome.storage.onChanged` and re-render from the new state.
  - Re-render must keep: `main` scroll position, the paste input's text, focus and caret, the open Watching group, the open sub-page. Never rebuild the form on a data update; update list containers only.
  - Backtest page follows the active tab: refresh the pair on `chrome.tabs.onActivated` and on `chrome.tabs.onUpdated` (url change in the active tab) and on `chrome.windows.onFocusChanged`. The active tab is looked up in order until a dexscreener.com tab is found: `tabs.query({active, currentWindow})` → `tabs.query({active, lastFocusedWindow})` → `windows.getLastFocused({windowTypes: ['normal']})` then `tabs.query({active, windowId})`; tabs without a url are ignored (v0.4.4, Edge has no current window for the side panel).
- Width is whatever the user drags the panel to. Design is drawn at 380 px; must work from 320 px up. Content is fluid; nothing fixed to 380.

## 2. Terra tokens

CSS custom properties on `:root[data-theme="light"]` and `:root[data-theme="dark"]`:

| Token | Light | Dark | Use |
|---|---|---|---|
| `--s100` | `#f5f0e8` | `#1c1915` | page background, inputs, segmented indicator |
| `--s200` | `#ebe3d6` | `#26221d` | cards, sections, open accordion header |
| `--hover` | `#f0e9df` | `#221e1a` | hover background for tabs, rows, cards, ghost buttons |
| `--line` | `#d6cbb9` | `#3d362e` | borders, empty bar segments, switch off |
| `--ink` | `#2a241e` | `#f1ebe1` | text |
| `--muted` | `#6b5f52` | `#b3a796` | labels, secondary text |
| `--clay` | `#9c4f30` | `#d4815a` | primary buttons, down / loss, No trade, Sell All, links, focus ring |
| `--clay-soft` | `#ead5c6` | `#553a2b` | active tab |
| `--moss` | `#5f6b4a` | `#9aa67c` | up / gain, Ready to buy, Sell 10%, switch on, Telegram on |
| `--ochre` | `#c8963e` | `#d9a957` | Waiting, not-enough-data warning |

- Type: headings Fraunces (wordmark 22/28 weight 500, page titles 22/28 weight 400); everything else DM Sans: body 15/24, small 13/20, labels and tabs 12/16 or 12/20, weight 400 / 600. `font-variant-numeric: tabular-nums` on every number.
- Spacing 8 / 16 / 24 / 40 px (4 inside small controls). Radius 4 (inputs, segmented items), 8 (cards, sections, buttons), 999 (tabs, dots, switches, bars).
- Fonts are bundled, never loaded from Google: add `@fontsource/fraunces` and `@fontsource/dm-sans` as devDependencies, copy the latin `woff2` files for Fraunces 400/500 and DM Sans 400/600 into `static/fonts/` at build time, `@font-face` with `font-display: swap`, include the OFL licence files.

## 3. Theme

- New setting `theme: 'system' | 'light' | 'dark'` in `Settings` (sync), default `system`; add to `normalizeSettings`.
- `system` follows `prefers-color-scheme` and updates live via `matchMedia(...).addEventListener('change')`.
- Header moon button sets the opposite of the current resolved theme explicitly (`light` or `dark`); Settings → Theme has System / Light / Dark.
- No flash on open: keep the resolved theme in `localStorage` (synchronous in extension pages) and set `data-theme` at the top of `sidepanel.js` before the first render; correct it after settings load.

## 4. Shell (every page)

- Header (24 px sides, 24 top, 16 bottom): wordmark `Dexie Entry`; right side `Telegram on` (moss dot) when Telegram is set up and Send from this computer is on, otherwise `Telegram off` (muted dot); 44 × 44 theme button with `aria-label="Switch theme"`.
- Tabs: `Holding {n}`, `Watching {n}`, `Backtest`, `Settings`. Each `flex: 1 1 auto`, padding 10 × 8, 12/20 weight 600, radius 999, gap 2 px, row border-bottom `--line`. Active: `--clay-soft` background, `--ink`; others `--muted`. Last tab remembered in `chrome.storage.local` (`popupTab`, keep the key).
- `main` scrolls (`flex: 1; min-height: 0; overflow-y: auto`); page title row is sticky at the top of `main` with `--s100` background.
- Footer: `Last scan HH:MM` left with a small text button `Scan now` next to it (v0.7.5: scans at once, held trades first, fresh candles; off for 30 s after a press; `Scanning…` replaces the time while a scan runs), `Stop {n}%` right, 13/20 muted, border-top.

## 5. Pages

Values follow Settings → Show values as (`MC $1.24M` or the price), using the existing formatters.

**Holding** (`Main.dc.html`)
- Title `My trades`; right `{n} up` (moss) `{n} down` (clay), counted by sign of open P/L.
- One compact card per held trade (gap 8, padding 12 × 16, `--s200`, border `--line`):
  - Line 1: pair (ellipsis), action label only when an action is due (6 px dot + 12/20 600 text: `Sell 10%` moss, `Sell All` clay, `Stop Hit` clay), P/L right, signed, moss / clay. When an action is due the card border takes the action colour.
  - Line 2 (13/20 muted): chain short name (`Ethereum→ETH, Arbitrum→ARB, Avalanche→AVAX, Polygon→POL, Robinhood→Robin`, others as is, ellipsis), `Entry {v}`, `Stop {v}`, 9-segment bar 45 px wide (segment height 6, gap 2, sold = moss, rest = line), `{n}/9`.
  - Click opens the pair in a tab. No buttons on the card.
- Empty: `No trades held`.

**Watching** (`Watching.dc.html`)
- Title `Watching`; right `{n} of 50`.
- One-line form: input `Paste Dexscreener pair links` (44 px, accepts several links pasted at once, Enter adds), a `Clear` × button inside the input that is shown only when there is text, clay `Add` button (disabled at 50). Add result message goes under the form in 13/20 muted.
- Pasted coins that are held (same pair, or same token in another pool) are skipped: `Already in Holding` (v0.8.4). A held coin is never listed here.
- Three accordion groups, one open at a time, open group remembered in `chrome.storage.local`, default `Ready to buy`:
  - `Ready to buy` (moss dot): `Entry` coins first — right `Entry` (moss) / value; Entry coins whose filters are still unknown after the recheck → `Entry, check safety`, candle problems → `Entry, check candles` (ochre, after the plain ones, v0.7.3); then Waiting coins that must fall at most 5% to Buy below (`toBuy = Buy below / last − 1 ≥ −NEAR_BUY`, `NEAR_BUY` in `src/core/strategy.ts`, no setting; at or below Buy below included; never thin or `3d drop > 50%`), closest first (by |toBuy|) — right toBuy in ochre (`−3.2%` = must fall 3.2% more, `+1.0%` = already below) / `Buy below {v}`; while an entry warning is live `Reached, closes 12:15` (v0.7.0).
  - `Waiting` (ochre dot): row = pair / chain, right toBuy (e.g. `−27.6%` = must fall 27.6% more; toBuy < −5%; v0.7.2, as v0.6.0) / `Buy below {v}`; sorted closest first; then `3d drop > 50%`, incomplete / checking, `Thin trading` last.
  - `No trade` (clay dot): row = pair / chain, right the reason in clay (existing short reasons).
  - Header 44 px, count right, chevron rotates 180° when open; open header `--s200`. Groups sit in a column that never scrolls; only the open group's list scrolls inside (closed groups keep their 46 px header).
- Row click opens the pair. Removing a coin: an `Unwatch` text button (13/20, muted, clay on hover) replaces the right column on row hover and keyboard focus; click removes without opening the pair.
- Empty: `Nothing watched yet`.

**Backtest** (`Backtest.dc.html`)
- Title `Backtest`; right `Drop 15m, RSI 80 exits` muted.
- Pair card: `Open tab` label, pair, `{chain}  {days} days of 15m candles, from the chart` (or `…, from GeckoTerminal`, v0.4.5); clay `Backtest this pair` (while running, not clickable: `Reading the chart`, then on the fallback `Loading candles 1 of 3`…, then `Running backtest`). Chart not on 15m: muted note `Set the chart to 15m for a faster test`. No Dexscreener pair in the active tab: card shows `Open a pair on Dexscreener` instead.
- `Result` header with `Ran HH:MM` right. Warning row (ochre dot) when trades < 30: `{n} trades. Needs 30 before it means much.`
- Rows: `Trades`, `Winning trades`, `Average per trade`, `Average sale vs entry` (mean of sale fill / entry − 1 over every Sell 10% sale; Floor, Stop and end-of-data legs not included; `–` without sales), `Median trade`, `Average without best 5` (only from 20 trades, v0.4.9), `Once a day, no condition` (the random baseline). Signed values moss / clay.
- `How trades ended`: one bar per final exit reason as % of trades: `Sold at floor` (sellAll, v0.5.2; was `Back to floor`), `Sold 10/10` (ten sales, the capital never back, v0.6.0), `Sold 9/9` (nine sales, the last 10% kept), `Stop −{stop}%` (stop and gap), `Still open` (eod). Bar track `--line`, fill clay / moss / moss / clay / muted.
- Note: `Costs {legCostPct}% per buy or sell. Coins that died are not in the data, so results look better than real trading.`
- Last result per pair stays (existing `lastBacktest`).

**Settings** (`Settings.dc.html`)
- Sections with 12/16 muted headings, each a `--s200` box:
  - Trading: `Stop loss` input (`50%`, existing limits); `Show values as` segmented `Market cap` / `Price`.
  - Chart: switches `Entry signals`, `Sell signals`, `Closed trades` (existing arrow toggles).
  - Appearance: `Theme` segmented `System` / `Light` / `Dark`.
  - Telegram (last): `Bot token` (password field, shows only the masked tail), `Group chat ID`, switch `Send from this computer` with note `This computer scans and sends. Turn it on for one only` (v0.8.3), outline clay button `Send test message` → `Sending test message` → `Test message sent` (2 s) or the error in clay under it.
- Text links `Diagnostics`, `About` open sub-pages with a `Back` button (existing content).
- Switch: 40 × 24 track (on moss, off line), 20 px knob `--s100`, `role="switch"`, `aria-checked`. Segmented: 4 px padding, 36 px items, a sliding `--s100` indicator behind the selected item, `role="radiogroup"` / `radio`.
- Card opacity setting is no longer shown (keep the stored value).

## 6. Motion

Purpose: make changes readable, never move data around.

- Easing `cubic-bezier(.2, 0, 0, 1)`. Durations: 120 ms press / hover feedback, 180 ms colour, theme, switch knob, segmented indicator, chevron, fades; 240 ms accordion; 400 ms backtest bars.
- Only animate `opacity`, `transform`, colours and the accordion's `grid-template-rows` (0fr ↔ 1fr wrapper with `min-height: 0` child; `visibility` hidden when closed so closed rows are not focusable).
- Theme change: background, border and text colours cross-fade 180 ms.
- Page / tab change: `main` fades in 160 ms (opacity only). Sub-page open / back: same.
- Buttons: hover `brightness(1.08)` on filled, `--hover` background on ghost; press `scale(.97)`.
- Clear × fades in / out 120 ms; it stays in the DOM, `tabindex=-1` and `aria-hidden` when hidden.
- Backtest: while running, results fade to 0.4; new bars grow with `scaleX` 0 → 1 from the left once per run.
- Never animate: numbers (no counting up), row insert / remove / reorder from scans, scroll position, height of cards.
- `prefers-reduced-motion: reduce` → all durations 0.
- Focus ring: 2 px `--clay`, offset 2, `:focus-visible` only. Touch targets ≥ 44 px.

## 7. Tests and checks

- Unit tests for: theme resolution (system / light / dark, matchMedia change), chain short names, exit-reason breakdown, Watching sort and grouping, the Unwatch action, re-render keeps input text and open group.
- Rendered text: no emoji, no ALL-CAPS, exact labels above.
- `npm run check` passes. Manually load the unpacked build, open the panel, drag it to 320 px and to 600 px, switch tabs and themes, add and clear links, run a backtest.
- Version 0.4.0, CHANGELOG entry.
