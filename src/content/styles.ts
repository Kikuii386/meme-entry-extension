import { FONT, TOKENS as T } from './tokens';

// Skill §2: TradingView's dark pane, 12/18 px, tabular numerals, radius 2 px, no shadow / gradient / blur.
// Skill §3: no layout shift — fixed card width and columns, reserved scrollbar gutter, no size / position transitions.
export const OVERLAY_CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.root {
  --bg: rgba(${T.bgRgb}, var(--opacity, 0.82));
  --line: ${T.line}; --text: ${T.text}; --muted: ${T.muted};
  --up: ${T.up}; --down: ${T.down}; --wait: ${T.wait};
  font: 13px/20px ${FONT};
  color: var(--text);
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
.tbl, .badge {
  position: fixed; z-index: 2147483000;
  background: var(--bg); border: 1px solid var(--line); border-radius: 2px;
  cursor: pointer; user-select: none;
}
.tbl { overflow-x: hidden; overflow-y: auto; scrollbar-gutter: stable; scrollbar-width: thin; scrollbar-color: var(--line) transparent; }
.tbl:focus-visible, .badge:focus-visible { outline: 1px solid var(--muted); outline-offset: 1px; }
table { border-collapse: collapse; width: 100%; table-layout: fixed; }
col.cl { width: 42%; } col.cx { width: 64px; }
td { padding: 1px 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; border-top: 1px solid var(--line); }
tr:first-child td { border-top: 0; }
td.l { color: var(--muted); text-align: left; }
td.v, td.x { text-align: right; }
td.x { padding-left: 0; }
tr.head td { color: var(--muted); padding-top: 8px; }
tr.head td.l { color: var(--text); }
.up { color: var(--up) !important; }
.down { color: var(--down) !important; }
.wait { color: var(--wait) !important; }
.muted { color: var(--muted) !important; }
.more { border-top: 1px solid var(--line); }
.acts { display: grid; gap: 0 8px; padding: 4px 10px 6px; border-top: 1px solid var(--line); white-space: nowrap; }
.acts.one { grid-template-columns: 1fr; justify-items: end; }
.acts.three { grid-template-columns: repeat(3, 1fr); }
.acts.end { display: flex; justify-content: space-between; }
.acts.edit { grid-template-columns: 1fr auto auto; }
.acts.edit.named { grid-template-columns: auto 1fr auto auto; }
.acts.sw { grid-template-columns: 1fr auto; }
.acts.sw + .acts.sw { border-top: 0; }
.acts input { all: unset; font: inherit; line-height: 19px; color: var(--text); text-align: right; border-bottom: 1px solid var(--line); }
.acts input::placeholder { color: var(--muted); }
.acts input.bad { border-bottom-color: var(--down); }
.acts.note { overflow: hidden; text-overflow: ellipsis; }
.old { padding: 4px 10px 6px; border-top: 1px solid var(--line); white-space: normal; }
.acts > * { overflow: hidden; text-overflow: ellipsis; }
button {
  all: unset; color: var(--muted); cursor: pointer; font: inherit; line-height: 20px;
}
button:hover, button:focus-visible { color: var(--text); }
button.in { margin-left: 8px; }
button.on { color: var(--text); }
button:disabled { cursor: default; color: var(--muted); }
.badge { display: flex; gap: 12px; padding: 0 10px; white-space: nowrap; }
.badge .seg { color: var(--text); }
.badge .seg.dim { color: var(--muted); }
`;
