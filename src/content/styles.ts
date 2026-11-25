import { FONT, TOKENS as T } from './tokens';

// Skill §2: TradingView's dark pane, 12/18 px, tabular numerals, radius 2 px, no shadow / gradient / blur.
export const OVERLAY_CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.root {
  --bg: rgba(${T.bgRgb}, var(--opacity, 0.82));
  --line: ${T.line}; --text: ${T.text}; --muted: ${T.muted};
  --up: ${T.up}; --down: ${T.down}; --wait: ${T.wait};
  font: 12px/18px ${FONT};
  color: var(--text);
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
.tbl, .badge {
  position: fixed; z-index: 2147483000;
  background: var(--bg); border: 1px solid var(--line); border-radius: 2px;
  cursor: pointer; user-select: none;
}
.tbl { min-width: 196px; max-width: 300px; overflow: auto; }
.tbl:focus-visible, .badge:focus-visible { outline: 1px solid var(--muted); outline-offset: 1px; }
table { border-collapse: collapse; width: 100%; }
td { padding: 0 8px; white-space: nowrap; border-top: 1px solid var(--line); }
tr:first-child td { border-top: 0; }
td.l { color: var(--muted); text-align: left; }
td.v, td.x { text-align: right; }
td.x { padding-left: 0; }
tr.head td { color: var(--muted); padding-top: 6px; }
tr.head td.l { color: var(--text); }
.up { color: var(--up) !important; }
.down { color: var(--down) !important; }
.wait { color: var(--wait) !important; }
.muted { color: var(--muted) !important; }
.more { border-top: 1px solid var(--line); transition: opacity 120ms ease-out; }
.acts { display: flex; flex-wrap: wrap; gap: 0 12px; padding: 2px 8px 4px; border-top: 1px solid var(--line); }
button {
  all: unset; color: var(--muted); cursor: pointer; font: inherit; line-height: 18px;
}
button:hover, button:focus-visible { color: var(--text); }
button.on { color: var(--text); }
button:disabled { cursor: default; color: var(--muted); }
.tfs { display: flex; gap: 0 8px; }
.badge { display: flex; gap: 12px; padding: 0 8px; right: 16px; bottom: 16px; white-space: nowrap; }
.badge .seg { color: var(--text); }
.badge .seg.dim { color: var(--muted); }
@media (prefers-reduced-motion: reduce) { .more { transition: none; } }
`;
