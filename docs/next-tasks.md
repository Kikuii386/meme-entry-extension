# Next tasks — v0.2.0

Branch: `feat/native-ui`. Agreed with the owner on 2026-11-25. Check `git log` and `git status` first: work may have moved on since this file was written. Tick a box in the same commit that finishes the task.

Status (25 Nov, 19:00): tasks 1–5 committed on `feat/native-ui`, PR to `main` open, not merged. Tag `v0.2.0` is **not** created yet: tag `main` after the owner merges, then push the tag to build the release. `docs/research-report.md` still has the owner's uncommitted edit (per-20k token outcome table): ask before committing it.

## 1. No layout shift on expand / collapse — ✅ done (`c124fca`)

- [x] Fixed card width in both states; top/right edges stay put; expanding grows downward only
- [x] `table-layout: fixed`, fixed column widths, ellipsis + title for long text
- [x] Scrollbar space reserved (`scrollbar-gutter: stable`)
- [x] Action row doesn't wrap
- [x] Fallback badge expands upward from where it sits
- [x] No transitions on size or position
- [x] Test: card top/right/width equal before and after expanding
- [x] Rule added to the UI skill

## 2. 9-piece R ladder — ✅ done (`b0a0afa`, `e7c2f18`)

- [x] Defaults: 20 % @ 1.5R, then 10 % @ 2.5R, 4R, 6R, 9R, 12R, 18R, 25R, moonbag 10 %. R = stop distance + round-trip cost; targets are **net** gains after costs
- [x] After piece 1: stop = entry × (1 + round trip). Pieces 2–8: stop = max(that, highestClose − k × ATR), k = 3, **k = 2 when RSI(14) > 85**; stop hit → sell all remaining pieces except the moonbag
- [x] Moonbag stop: −50 % from the highest close
- [x] Time stop unchanged: no piece 1 within 24 h → exit all
- [x] Settings: edit % and target of each piece; total must be 100 %
- [x] Table: T1 + "Next" with the next 3 targets · expanded view: T1–T8 + moonbag stop · chart lines follow "Targets drawn" (T1 / T1–T3 / all)
- [x] Backtest compares: 9-piece ladder vs old 3-stage ladder vs fixed TP 1.5R/3R vs random (200 seeded runs)
- [x] **Backtest concludes only with ≥ 30 trades** (was 10)
- [x] Tests lock each rule above

## 3. Watch zone line in the Wait state — ✅ done (`4629b45`)

- [x] `horizontal_ray`, dashed, wait color `#F7A600`, label `Watch EMA20` / `Watch VWAP`
- [x] Only when a Watch price exists and price is above it; removed when the state changes

## 4. Past backtest trades on the chart — ✅ done (`b6e5c8c`)

- [x] Setting `Past trades on chart`, **default off**
- [x] When on: small grey `arrow_up` at each entry bar; `arrow_down` at each exit, green if the trade made money, red if it lost; label is only the net result, e.g. `+12%`
- [x] At most the last 20 trades; only when the chart TF matches the backtest TF
- [x] All shapes locked; removed on symbol or TF change; never touch the user's own drawings
- [x] Tests: off by default, cap of 20, cleared on symbol change, colours by result

## 5. Wrap up v0.2.0 — ✅ done (`a257d77`, `4f60861`; PR open, waiting for the owner)

- [x] README "เงื่อนไขเข้าออก": move the done items out of "กำลังจะเปลี่ยน" into the current rules; update the exit table and the worked example for the 9-piece ladder
- [x] `SPEC.md`, `CHANGELOG.md`, tests for every new rule
- [x] `npm run check` passes
- [x] Screenshots on a real Dexscreener pair page for the owner: card before/after expanding (must not move), Entry with T1–T8 lines, Wait with the Watch line, past trades turned on
- [x] Bump version to `0.2.0`, push, open a PR to `main` — **do not merge**

## Later (not v0.2.0)

- Ladder targets in pure ATR units as an alternative to R, with a floor of round-trip cost + 2 % (owner hasn't decided)
- Backtest outside the extension on a universe that includes dead tokens, walk-forward, Deflated Sharpe / PBO (SPEC §7, v0.2 backtest)
- Chrome Web Store (private, trusted testers) for automatic updates to the team
- Proxy with a shared cache if several people on one office IP hit the GeckoTerminal limit

---

# Next tasks — v0.3.0 (agreed 2026-11-27)

New rules, UI, Telegram and sync: **`docs/v0.3-spec.md`** is the source of truth and replaces SPEC.md §4–§6 and the table/lines part of §8.

Status (28 Nov): all of §10 is committed on `feat/v0.3` (stacked on `feat/native-ui`, PR base `feat/native-ui`), PR open, not merged. Owner's answers to the open questions are in the spec §11. Left: screenshots on a real Dexscreener page and `npm run check:anchors` / `check:live` before a release; version bump to 0.3.0 after the owner reviews.
