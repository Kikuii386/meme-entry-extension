export const PANEL_CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.panel {
  --bg:#0a0e14; --panel:#111821; --panel2:#151e29; --line:#1f2a38; --text:#e6edf5; --muted:#8a9bb0;
  --green:#22c55e; --red:#ef4444; --yellow:#eab308; --blue:#38bdf8;
  position: fixed; top: 72px; right: 16px; z-index: 2147483000;
  width: 380px; max-width: calc(100vw - 32px); max-height: calc(100vh - 96px);
  display: flex; flex-direction: column;
  background: var(--panel); color: var(--text); border: 1px solid var(--line); border-radius: 12px;
  box-shadow: 0 12px 32px rgba(0,0,0,.5);
  font: 13px/1.45 'IBM Plex Sans Thai','Noto Sans Thai','Sarabun',system-ui,-apple-system,'Segoe UI',sans-serif;
}
.panel.collapsed { width: auto; max-height: none; }
.bar { display:flex; align-items:center; gap:8px; padding:8px 10px; border-bottom:1px solid var(--line); cursor: default; }
.panel.collapsed .bar { border-bottom: 0; }
.bar .ttl { flex:1; min-width:0; display:flex; align-items:center; gap:8px; overflow:hidden; }
.bar .ttl b { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.bar img { width:22px; height:22px; border-radius:50%; background:var(--panel2); flex:none; }
.brand { font-weight:700; color:var(--green); white-space:nowrap; }
.body { overflow:auto; padding:10px; display:flex; flex-direction:column; gap:10px; }
.panel.collapsed .body { display:none; }
button { font:inherit; color:var(--text); background:transparent; border:1px solid var(--line); border-radius:7px; padding:3px 8px; cursor:pointer; }
button:hover { border-color: var(--blue); }
button.primary { background: var(--green); color:#04130a; border:0; font-weight:600; }
button:disabled { opacity:.5; cursor:wait; }
select { font:inherit; background:var(--panel2); color:var(--text); border:1px solid var(--line); border-radius:7px; padding:2px 4px; }
.meta { color:var(--muted); font-size:11.5px; }
.mono { font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace; }
.pos { color: var(--green); } .neg { color: var(--red); } .warnc { color: var(--yellow); }
.verdict { border-radius:10px; padding:10px 12px; border:1px solid; }
.verdict .t { font-size:16px; font-weight:700; }
.verdict .s { margin-top:3px; font-size:12.5px; opacity:.92; }
.verdict.no { background:rgba(239,68,68,.1); border-color:rgba(239,68,68,.5); }
.verdict.wait { background:rgba(234,179,8,.07); border-color:rgba(234,179,8,.4); }
.verdict.caution { background:rgba(234,179,8,.13); border-color:rgba(234,179,8,.6); }
.verdict.go { background:rgba(34,197,94,.1); border-color:rgba(34,197,94,.55); }
.verdict.loading { background:var(--panel2); border-color:var(--line); }
.sec { background: var(--panel2); border:1px solid var(--line); border-radius:10px; padding:8px 10px; }
.sec h3 { margin:0 0 6px; font-size:13px; display:flex; align-items:center; gap:6px; }
.sec h3 .pill { margin-left:auto; }
.pill { display:inline-block; padding:0 7px; border-radius:99px; font-size:11px; border:1px solid var(--line); color:var(--muted); font-weight:400; }
ul.checks { list-style:none; margin:0; padding:0; }
ul.checks li { display:grid; grid-template-columns:20px 1fr; gap:6px; padding:4px 0; border-bottom:1px dashed var(--line); }
ul.checks li:last-child { border-bottom:0; }
ul.checks .l { font-weight:600; }
ul.checks .d { color:var(--muted); font-size:12px; }
.kv { display:grid; grid-template-columns:1fr 1fr; gap:2px 12px; }
.kv > div { display:flex; justify-content:space-between; gap:6px; border-bottom:1px dashed var(--line); padding:2px 0; }
.kv > div > span:first-child { color:var(--muted); }
.plan { display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-top:8px; }
.plan > div { background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:6px 8px; }
.plan small { display:block; color:var(--muted); font-size:11px; }
.plan b { font-family:'JetBrains Mono',ui-monospace,monospace; font-size:12.5px; }
.links { display:flex; flex-wrap:wrap; gap:6px; }
.links a { color:var(--blue); text-decoration:none; border:1px solid var(--line); border-radius:7px; padding:3px 8px; font-size:12px; }
.links a:hover { border-color: var(--blue); }
details summary { cursor:pointer; color:var(--muted); font-size:12px; }
details ul { margin:6px 0 0; padding-left:18px; color:var(--muted); font-size:12px; }
.note { color:var(--muted); font-size:12px; margin:6px 0 0; }
.err { color: var(--red); }
.spin { display:inline-block; width:12px; height:12px; border:2px solid var(--line); border-top-color:var(--green); border-radius:50%; animation:sp 1s linear infinite; vertical-align:middle; }
@keyframes sp { to { transform: rotate(360deg); } }
.warnbox { border:1px solid rgba(234,179,8,.45); background: rgba(234,179,8,.07); border-radius: 8px; padding: 6px 8px; font-size: 12px; }
.warnbox ul { margin: 4px 0 0; padding-left: 18px; color: var(--muted); }
.good { color: var(--green); font-weight: 600; } .bad { color: var(--red); font-weight: 600; }
table { width:100%; border-collapse:collapse; font-size:11.5px; }
ul.legend { margin:6px 0 0; padding-left:16px; color:var(--muted); font-size:11.5px; }
th, td { text-align:right; padding:3px 3px; border-bottom:1px solid var(--line); white-space:nowrap; }
th:first-child, td:first-child { text-align:left; }
th { color:var(--muted); font-weight:500; }
.missing { border:1px dashed var(--line); border-radius:8px; padding:6px 8px; }
.missing ul { margin:4px 0 0; padding-left:18px; color:var(--muted); font-size:11.5px; }
`;
