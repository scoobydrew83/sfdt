#!/usr/bin/env node
// Writes the private progress page: one self-contained index.html with the
// progress data embedded. It reads progress.json (from progress-data.mjs) and
// changes nothing anywhere else. No dependencies.
//
// The page names the repository, so it must be written outside any git
// repository and is meant for the private page only.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const USAGE = `Usage: node progress-page.mjs --data <progress.json> --out <dir>

  --data   the progress.json written by progress-data.mjs
  --out    directory outside any git repository; index.html is written there
  --help   show this help`;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
    if (a === '--data' || a === '--out') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error(`${a} needs a value.\n\n${USAGE}`);
      out[a] = v;
    } else {
      throw new Error(`Unknown option ${a}.\n\n${USAGE}`);
    }
  }
  return out;
}

// Refuse an --out inside a git repository: walk up to the nearest existing
// directory and ask git whether it is inside a work tree.
function outsideRepo(dir) {
  const target = path.resolve(dir);
  let probe = target;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: probe, encoding: 'utf8' });
  const root = r.status === 0 ? (r.stdout || '').trim() : '';
  if (root) throw new Error(`--out must point outside any git repository (${root}); got ${target}.`);
  return target;
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Titles may carry `code`; escape first, then mark it up.
const title = (t) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
const stamp = (iso) => { const t = new Date(iso); return `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]} ${t.getUTCFullYear()}, ${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')} UTC`; };
const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const RISK = { low: 'Low', medium: 'Medium', high: 'High', unrated: 'Not rated' };
const SIZE = { S: 'Small', M: 'Medium', L: 'Large' };
const STATUS_CLASS = { done: 'st-done', 'partly-merged': 'st-part', 'not-planned': 'st-np', 'in-review': 'st-act', 'needs-human': 'st-act', 'needs-org-check': 'st-act', building: 'st-go', 'blocked-decision': 'st-wait', 'waiting-dependency': 'st-wait', 'waits-for-salesforce': 'st-wait', 'hold-notice': 'st-wait' };

function render(d) {
  for (const k of ['issue_base', 'pull_base']) {
    if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/(issues|pull)\/$/.test(d[k] || '')) throw new Error(`${k} is not a GitHub address: ${d[k]}`);
  }
  const issue = (n) => `${d.issue_base}${Number(n)}`;
  const pull = (n) => `${d.pull_base}${Number(n)}`;
  const T = d.totals;
  const items = d.items || [];
  const due = items.filter((i) => i.due).sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id, 'en', { numeric: true }));

  const figures = [
    { id: 'fig-items', big: T.merged, of: T.items, label: 'work items merged', bar: pct(T.merged, T.items), note: T.partly_merged ? `${T.partly_merged} partly merged` : '' },
    { id: 'fig-defects', big: T.defects_fixed, of: T.defects, label: 'confirmed defects fixed', bar: pct(T.defects_fixed, T.defects) },
    { id: 'fig-ids', big: T.ids_done, of: T.ids, label: 'audit ids merged', bar: pct(T.ids_done, T.ids), note: T.ids_not_planned ? `${T.ids_not_planned} not planned` : '' },
    { id: 'fig-decisions', big: d.decisions.open, of: d.decisions.total, label: 'decisions open', href: issue(d.decisions_issue) },
    { id: 'fig-checks', big: d.org_checks.open, of: d.org_checks.total, label: 'org checks open', href: issue(d.decisions_issue) },
  ];

  const figHtml = figures.map((f) => `<div class="fig" id="${f.id}"><p class="num">${esc(f.big)}${f.of != null ? `<span class="of"> of ${esc(f.of)}</span>` : ''}</p><p class="lab">${f.href ? `<a href="${esc(f.href)}">${esc(f.label)}</a>` : esc(f.label)}${f.note ? ` <span class="muted">· ${esc(f.note)}</span>` : ''}</p>${f.bar != null ? `<div class="meter" role="img" aria-label="${f.bar}%"><i style="width:${f.bar}%"></i></div>` : ''}</div>`).join('');

  // The scale: one cell per work item, in wave order, filled when merged.
  const scale = (d.waves || []).map((w) => {
    const mine = items.filter((i) => i.wave === w.id);
    return `<div class="seg" style="flex:${mine.length}"><div class="cells">${mine.map((i) => `<span class="cell ${i.status === 'done' ? 'on' : i.status === 'partly-merged' ? 'half' : i.status === 'not-planned' ? 'off' : ''}" title="${esc(i.id)}"></span>`).join('')}</div><p>${esc(w.title)} <span class="muted">${w.merged}/${w.total}</span></p></div>`;
  }).join('');

  const waiting = (d.waiting || []).length
    ? `<ul class="wait">${d.waiting.map((w) => `<li><a href="${esc(issue(w.number))}">${esc(w.text)}</a> <span class="muted">#${Number(w.number)}</span></li>`).join('')}</ul>`
    : '<p class="muted">Nothing is waiting for you right now.</p>';

  const dueHtml = due.length
    ? `<ol class="dues">${due.map((i) => `<li class="${i.status === 'done' ? 'met' : ''}"><span class="date">${esc(longDate(i.due))}</span><span><b>${esc(i.id)}</b> ${title(i.title)}</span><span class="muted">${esc(i.status_text)}</span></li>`).join('')}</ol>`
    : '';

  const row = (i) => `<tr class="${i.due ? 'due' : ''}"><td><b>${esc(i.id)}</b></td><td>${title(i.title)}${i.due ? `<span class="tag">Due ${esc(longDate(i.due))}</span>` : ''}</td><td>${esc(SIZE[i.size] || i.size)}</td><td>${esc(RISK[i.risk] || i.risk)}</td><td><span class="st ${STATUS_CLASS[i.status] || ''}">${esc(i.status_text)}</span></td><td class="n">${Number(i.boxes_done)} of ${Number(i.boxes_total)}${i.boxes_not_planned ? ` <span class="muted">(${Number(i.boxes_not_planned)} not planned)</span>` : ''}</td><td>${i.issue ? `<a href="${esc(issue(i.issue))}">#${Number(i.issue)}</a>` : ''}</td><td>${i.pull ? `<a href="${esc(pull(i.pull))}">#${Number(i.pull)}</a>${i.pull_draft ? ' <span class="muted">draft</span>' : ''}` : '<span class="muted">none yet</span>'}</td></tr>`;
  const head = '<thead><tr><th>Item</th><th>What it does</th><th>Size</th><th>Risk</th><th>Status</th><th>Ids merged</th><th>Issue</th><th>Pull request</th></tr></thead>';

  const waves = (d.waves || []).map((w) => {
    const mine = items.filter((i) => i.wave === w.id);
    return `<section class="wave" id="wave-${esc(w.id)}"><div class="wh"><h2>${esc(w.title)}</h2><p class="wnum"><b>${w.merged}</b> of ${w.total} items merged${w.not_planned ? `, ${w.not_planned} not planned` : ''}</p></div><div class="meter wide" role="img" aria-label="${pct(w.merged, w.total)}% of ${esc(w.title)} merged"><i style="width:${pct(w.merged, w.total)}%"></i></div><div class="scroll"><table class="stack">${head}<tbody>${mine.map(row).join('')}</tbody></table></div></section>`;
  }).join('');

  const fu = d.follow_ups || [];
  const followHtml = fu.length
    ? `<section class="wave" id="follow-ups"><div class="wh"><h2>Follow-ups</h2><p class="wnum">${plural(fu.length, 'follow-up', 'follow-ups')}</p></div><div class="scroll"><table class="stack"><thead><tr><th>Item</th><th>What it does</th><th>Status</th><th>Issue</th><th>Pull request</th></tr></thead><tbody>${fu.map((f) => `<tr><td><b>${esc(f.id)}</b></td><td>${title(f.title)}</td><td><span class="st ${STATUS_CLASS[f.status] || ''}">${esc(f.status_text)}</span></td><td>${f.issue ? `<a href="${esc(issue(f.issue))}">#${Number(f.issue)}</a>` : ''}</td><td>${f.pull ? `<a href="${esc(pull(f.pull))}">#${Number(f.pull)}</a>${f.pull_draft ? ' <span class="muted">draft</span>' : ''}` : '<span class="muted">none yet</span>'}</td></tr>`).join('')}</tbody></table></div></section>`
    : '';

  const finding = T.merged === 0 ? `Nothing merged yet: ${T.items} work items lined up in ${(d.waves || []).length} waves` : `${T.merged} of ${T.items} work items merged`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Salesforce currency build: progress</title>
<meta name="claude:search" content="A progress page for a long software build that brings a Salesforce tool up to date. It shows how many work items, defects and audit ids are merged, what is waiting for a decision, and a table per wave with links to each issue and pull request. A project tracker, burn-up and status board in one page.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;700&display=swap" rel="stylesheet">
<style>
:root{color-scheme:light dark;--bg:light-dark(#e9eaec,#141517);--card:light-dark(#f7f7f8,#1d1f22);--ink:light-dark(#0b0b0c,#ececee);--mute:light-dark(#5b5e66,#9a9da5);--line:light-dark(#c9cbd0,#33363b);--acc:light-dark(#d94300,#ff7a33);--fill:light-dark(#0b0b0c,#ececee);--track:light-dark(#d5d7db,#2a2c30)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 Geist,system-ui,-apple-system,"Segoe UI",sans-serif;overflow-x:clip}
a{color:inherit;text-decoration-color:var(--acc);text-underline-offset:3px}
a:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
code{font:0.92em ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.band{padding-block:clamp(24px,4vw,56px);padding-left:max(5vw,16px,env(safe-area-inset-left,0px));padding-right:max(5vw,16px,env(safe-area-inset-right,0px))}
.in{max-width:1240px;margin:0 auto}
.muted{color:var(--mute)}
header h1{font-size:clamp(30px,5vw,48px);line-height:1.05;font-weight:700;margin:0 0 10px;letter-spacing:-0.01em}
header .lede{font-size:clamp(17px,2vw,20px);margin:0 0 6px}
header .upd{margin:0;color:var(--mute);font-size:15px}
.scale{display:flex;gap:10px;margin:28px 0 6px}
.seg{display:flex;flex-direction:column;gap:6px}
.seg p{margin:0;font-size:14px;font-weight:500}
.cells{display:flex;gap:3px;height:clamp(34px,6vw,56px)}
.cell{flex:1;background:var(--track);border-radius:2px}
.cell.on{background:var(--fill)}.cell.half{background:linear-gradient(to top,var(--fill) 50%,var(--track) 50%)}.cell.off{background:repeating-linear-gradient(45deg,var(--track) 0 4px,transparent 4px 8px)}
.figs{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:1px;background:var(--line);border:1px solid var(--line);margin-top:26px}
.fig{background:var(--card);padding:16px 18px}
.fig p{margin:0}
.num{font-size:clamp(34px,5vw,46px);font-weight:700;line-height:1.05;font-variant-numeric:tabular-nums}
.of{font-size:0.45em;font-weight:500;color:var(--mute)}
.lab{font-size:15px;margin-top:4px!important}
.meter{height:6px;background:var(--track);border-radius:3px;margin-top:12px;overflow:hidden}
.meter i{display:block;height:100%;background:var(--acc)}
.meter.wide{height:8px;margin:4px 0 16px}
.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:clamp(20px,3vw,40px)}
h2{font-size:clamp(22px,3vw,28px);line-height:1.1;margin:0 0 12px}
.wait{list-style:none;margin:0;padding:0}
.wait li{padding:12px 0;border-top:1px solid var(--line);font-weight:500}
.wait li:last-child{border-bottom:1px solid var(--line)}
.dues{list-style:none;margin:0;padding:0}
.dues li{display:grid;grid-template-columns:minmax(0,10.5em) minmax(0,1fr);column-gap:14px;padding:12px 0;border-top:1px solid var(--line)}
.dues li:last-child{border-bottom:1px solid var(--line)}
.dues .date{font-weight:700;color:var(--acc);grid-row:span 2}
.dues li.met .date{color:var(--mute);text-decoration:line-through}
.dues .muted{font-size:14px}
.wave{margin-top:clamp(28px,4vw,48px)}
.wh{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;column-gap:16px}
.wh h2{margin:0}
.wnum{margin:0}
.wnum b{font-size:1.3em}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:15px;background:var(--card)}
th{text-align:start;font-weight:500;color:var(--mute);font-size:13px;padding:8px 10px;border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}
td.n{white-space:nowrap;font-variant-numeric:tabular-nums}
tr.due td{background:light-dark(#fff1e8,#2a1d14)}
tr.due td:first-child{box-shadow:inset 4px 0 0 var(--acc)}
.tag{display:inline-block;margin-inline-start:8px;padding:1px 8px;border-radius:999px;background:var(--acc);color:light-dark(#fff,#141517);font-size:13px;font-weight:600;white-space:nowrap}
.st{display:inline-block;padding:1px 8px;border-radius:999px;border:1px solid var(--line);font-size:13px;white-space:nowrap}
.st-done{background:var(--fill);color:var(--bg);border-color:var(--fill)}
.st-part{border-color:var(--fill);font-weight:600}
.st-act,.st-go{border-color:var(--acc);color:var(--acc);font-weight:600}
.st-wait{border-style:dashed}
.st-np{text-decoration:line-through;color:var(--mute)}
footer{border-top:1px solid var(--line)}
footer ul{display:flex;flex-wrap:wrap;gap:8px 28px;list-style:none;margin:0;padding:0}
footer p{margin:14px 0 0;font-size:14px}
@media(max-width:600px){.fig:last-child:nth-child(odd){grid-column:1/-1}table{font-size:14px}.stack thead{display:none}.stack tr{display:grid;padding-block:10px;border-bottom:1px solid var(--line)}.stack td{display:flow-root;border:0;padding:3px 10px;padding-inline-start:calc(8em + 10px);text-align:start}.stack td::before{content:attr(data-l);float:inline-start;width:7.5em;margin-inline-start:-8em;white-space:normal;color:var(--mute);font-size:13px}.stack td:empty{display:none}tr.due td:first-child{box-shadow:none}.stack tr.due{border-left:4px solid var(--acc)}.dues li{grid-template-columns:minmax(0,1fr)}.dues .date{grid-row:auto}}
</style>
<script>new MutationObserver(()=>{for(const c of document.querySelectorAll('.stack td:not([data-l])')){let i=0,p=c;while(p=p.previousElementSibling)i+=p.colSpan;c.dataset.l=c.closest('table').rows[0].cells[i]?.textContent||''}}).observe(document,{childList:true,subtree:true})</script>
</head>
<body>
<header class="band"><div class="in">
<h1>Salesforce currency build: progress</h1>
<p class="lede">${esc(finding)}.</p>
<p class="upd">Last updated <time datetime="${esc(d.generated_at)}">${esc(stamp(d.generated_at))}</time>, from the work-item issues.</p>
<div class="scale" role="img" aria-label="${T.merged} of ${T.items} work items merged, by wave">${scale}</div>
<div class="figs">${figHtml}</div>
</div></header>
<main class="band" style="padding-top:0"><div class="in">
<div class="two">
<section id="waiting"><h2>Waiting for you</h2>${waiting}</section>
${due.length ? `<section id="dates"><h2>Dates to keep</h2>${dueHtml}</section>` : ''}
</div>
${waves}
${followHtml}
</div></main>
<footer class="band"><div class="in">
<ul>
<li><a href="${esc(issue(d.tracker_issue))}">Tracker issue #${Number(d.tracker_issue)}</a></li>
<li><a href="${esc(issue(d.decisions_issue))}">Decisions issue #${Number(d.decisions_issue)}</a></li>
<li><a href="${esc(issue(d.release_issue))}">Release checklist issue #${Number(d.release_issue)}</a></li>
</ul>
<p class="muted">An item counts as merged when its issue is closed as done. Ids merged counts the ticked audit ids in each issue.</p>
</div></footer>
<script type="application/json" id="progress-data">${JSON.stringify(d).replace(/</g, '\\u003c')}</script>
</body>
</html>
`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args['--data'] || !args['--out']) throw new Error(`Pass --data <progress.json> and --out <dir>.\n\n${USAGE}`);
  const out = outsideRepo(args['--out']);
  const data = JSON.parse(fs.readFileSync(args['--data'], 'utf8'));
  const html = render(data);
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, 'index.html');
  fs.writeFileSync(file, html);
  console.log(`Wrote ${file}: ${data.totals.merged} of ${data.totals.items} items merged, ${(data.items || []).length} item rows.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
