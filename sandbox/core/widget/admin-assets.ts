// The backoffice's stylesheet and script. Colors and fonts come from the
// label's theme (/label/theme.css): only the layout is here.

export const ADMIN_CSS = `*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 var(--f-body)}
a{color:inherit}
h1,h2,h3{font-family:var(--f-display);line-height:1.15;margin:0 0 .6em}
h1{font-size:1.75rem;font-weight:800}
h2{font-size:1.1rem;font-weight:700}
h3{font-size:1rem}
p{margin:0 0 .8em}
code,.mono,.num{font-family:var(--f-mono);font-size:.92em}
.num{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.muted{color:var(--ink-3)}
.top{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.7rem 1.5rem;background:var(--surface);border-bottom:1px solid var(--line);flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:.6rem;text-decoration:none}
.logo{height:26px;width:auto}
.logo.dark{display:none}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .logo.light{display:none}:root:not([data-theme="light"]) .logo.dark{display:inline}}
:root[data-theme="dark"] .logo.light{display:none}:root[data-theme="dark"] .logo.dark{display:inline}
.prod{font-family:var(--f-display);font-weight:700;color:var(--ink-2);border-left:1px solid var(--line);padding-left:.6rem}
.top-right{display:flex;align-items:center;gap:.8rem;flex-wrap:wrap}
.top-right form{margin:0}
.who{color:var(--ink-2);font-size:.9rem}
.lang select{font:inherit;font-size:.85rem;padding:.25rem .4rem;border:1px solid var(--line);border-radius:6px;background:var(--surface);color:var(--ink)}
.menu{display:flex;gap:.2rem;padding:.4rem 1.2rem;background:var(--surface);border-bottom:1px solid var(--line);overflow-x:auto}
.menu a{padding:.45rem .75rem;border-radius:6px;text-decoration:none;color:var(--ink-2);white-space:nowrap;font-weight:500}
.menu a:hover{background:var(--col);color:var(--ink)}
.menu a[aria-current="page"]{background:var(--ink);color:var(--surface)}
.tabs{display:flex;gap:1.2rem;margin:0 0 1.4rem;border-bottom:1px solid var(--line);overflow-x:auto}
.tabs a{padding:.5rem 0;border-bottom:2px solid transparent;text-decoration:none;color:var(--ink-2);white-space:nowrap;font-weight:500}
.tabs a:hover{color:var(--ink)}
.tabs a[aria-current="page"]{color:var(--ink);border-color:var(--accent)}
.content{max-width:1180px;margin:0 auto;padding:1.6rem 1.5rem 4rem}
.card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:1.2rem 1.3rem;margin:0 0 1.2rem}
.grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));margin:0 0 1.2rem}
.grid .card{margin:0}
.kpi .value{font-family:var(--f-mono);font-size:1.8rem;font-weight:500;font-variant-numeric:tabular-nums}
.kpi .label{color:var(--ink-2);font-size:.85rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em}
.delta{font-size:.85rem;color:var(--ink-3)}
.delta.up{color:var(--in)}.delta.down{color:var(--out)}
.field{display:block;margin:0 0 1rem}
.field .label{display:block;font-weight:600;margin:0 0 .3rem}
.field .hint{display:block;color:var(--ink-3);font-size:.85rem;margin-top:.25rem}
input[type=text],input[type=number],input[type=url],input[type=password],input[type=email],input[type=search],input[type=date],input:not([type]),select,textarea{font:inherit;width:100%;max-width:100%;padding:.5rem .6rem;border:1px solid var(--line);border-radius:6px;background:var(--raise);color:var(--ink)}
textarea{font-family:var(--f-mono);font-size:.88rem}
input:focus,select:focus,textarea:focus,button:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.check{display:flex;align-items:center;gap:.5rem;margin:0 0 .8rem}
.row{display:flex;gap:.8rem;flex-wrap:wrap;align-items:flex-end}
.row>.field{flex:1 1 180px}
.btn{display:inline-flex;align-items:center;gap:.4rem;font:inherit;font-weight:600;padding:.5rem .95rem;border-radius:6px;border:1px solid var(--ink);background:var(--ink);color:var(--surface);cursor:pointer;text-decoration:none}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.btn.ghost{background:transparent;color:var(--ink);border-color:var(--line)}
.btn.danger{background:transparent;color:var(--late);border-color:var(--late)}
.btn.sm{padding:.25rem .6rem;font-size:.85rem}
.btn:disabled{opacity:.5;cursor:not-allowed}
.actions{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center}
.actions form{margin:0}
.flash{padding:.7rem 1rem;border-radius:8px;margin:0 0 1rem;border:1px solid}
.flash.ok{border-color:var(--ok);color:var(--ok);background:var(--surface)}
.flash.error{border-color:var(--late);color:var(--late);background:var(--surface)}
.table-wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:.92rem}
th,td{text-align:left;padding:.5rem .6rem;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:.78rem;text-transform:uppercase;letter-spacing:.04em;color:var(--ink-3);font-weight:600}
td.num,th.num{text-align:right}
.tag{display:inline-block;padding:.05rem .45rem;border-radius:999px;font-size:.78rem;background:var(--lo-bg);color:var(--lo)}
.tag.hi{background:var(--hi-bg);color:var(--hi)}.tag.mid{background:var(--mid-bg);color:var(--mid)}
.chart{width:100%;height:auto;display:block}
.chart .axis{stroke:var(--line)}
.chart .grid-line{stroke:var(--line);stroke-dasharray:2 3}
.chart .bar{fill:var(--accent)}
.chart .bar.prev{fill:var(--ink-3);opacity:.35}
.chart .line{fill:none;stroke:var(--accent);stroke-width:2}
.chart text{fill:var(--ink-3);font:11px var(--f-mono)}
.bars{list-style:none;margin:0;padding:0}
.bars li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:.2rem .8rem;margin:0 0 .5rem}
.bars .track{grid-column:1/-1;display:block;width:100%;height:6px;background:var(--col);border-radius:3px}
.bars .fill{fill:var(--accent)}
.bars .name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pager{display:flex;justify-content:space-between;align-items:center;margin-top:1rem}
.center{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1rem}
.sheet{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:1.8rem;max-width:560px;width:100%}
.sheet-top{display:flex;justify-content:space-between;align-items:center;gap:1rem;margin:0 0 1.4rem}
.sheet ol{padding-left:1.2rem}
pre{background:var(--raise);border:1px solid var(--line);border-radius:6px;padding:.7rem;overflow-x:auto;font-family:var(--f-mono);font-size:.85rem}
@media (max-width:640px){.content{padding:1rem}.top{padding:.6rem 1rem}h1{font-size:1.4rem}}
`;

export const ADMIN_JS = `// Confirmations, automatic submits and tests of the backoffice. No inline scripts: the CSP forbids them.
document.addEventListener("submit", (event) => {
  const form = event.target;
  const text = form instanceof HTMLFormElement ? form.dataset.confirm : undefined;
  if (text && !window.confirm(text)) event.preventDefault();
});
// A button with data-test sends the form as typed and shows the answer below it, so nothing typed is lost.
document.addEventListener("submit", async (event) => {
  const form = event.target;
  const button = event.submitter;
  const output = form instanceof HTMLFormElement && button && button.hasAttribute("data-test") ? form.querySelector("[data-test-output]") : null;
  if (!output) return;
  event.preventDefault();
  button.disabled = true;
  output.textContent = button.dataset.test;
  try {
    const response = await fetch(button.formAction, { method: "POST", body: new URLSearchParams(new FormData(form)) });
    const result = new DOMParser().parseFromString(await response.text(), "text/html").querySelector("[data-test-result]");
    if (!result) throw new Error("no result");
    output.replaceChildren(result);
  } catch {
    output.textContent = button.dataset.testError;
  } finally {
    button.disabled = false;
  }
});
document.addEventListener("change", (event) => {
  const target = event.target;
  if (target instanceof HTMLElement && target.hasAttribute("data-autosubmit") && target.closest("form")) target.closest("form").requestSubmit();
});
document.addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest("[data-copy]") : null;
  if (!button) return;
  const source = document.getElementById(button.getAttribute("data-copy"));
  if (source && navigator.clipboard) navigator.clipboard.writeText(source.textContent || "").then(() => { button.dataset.done = "1"; });
});
`;
