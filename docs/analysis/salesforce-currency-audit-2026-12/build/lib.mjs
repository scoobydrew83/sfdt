// Shared helpers for the build tracking scripts. Only REST endpoints are used,
// through the `gh` CLI, which must be signed in with access to the repository.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const roadmap = JSON.parse(fs.readFileSync(path.join(HERE, 'roadmap.json'), 'utf8'));

export const TITLES = {
  tracker: '[Build] Tracker',
  decisions: '[Build] Decisions and org checks',
  release: '[Build] Release checklist',
};

// A hidden first line that identifies each build issue even if its title is edited.
export const MARKERS = {
  tracker: '<!-- currency-build:tracker -->',
  decisions: '<!-- currency-build:decisions -->',
  release: '<!-- currency-build:release -->',
};

// ---------------------------------------------------------------- arguments

// spec maps each accepted option to 'flag' or 'value'. Anything else is an error,
// so a mistyped option can never start a real run.
export function parseArgs(spec, usage) {
  const out = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    let name = argv[i];
    let val = null;
    if (name.includes('=')) [name, val] = [name.slice(0, name.indexOf('=')), name.slice(name.indexOf('=') + 1)];
    if (name === '--help' || name === '-h') {
      console.log(usage);
      process.exit(0);
    }
    if (!spec[name]) throw new Error(`Unknown option ${name}.\n\n${usage}`);
    if (spec[name] === 'flag') {
      if (val !== null) throw new Error(`${name} takes no value.`);
      out[name] = true;
      continue;
    }
    if (val === null) val = argv[++i];
    if (!val || val.startsWith('--')) throw new Error(`${name} needs a value.`);
    out[name] = val;
  }
  return out;
}

export function detectRepo(given) {
  if (given) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(given)) throw new Error('--repo must look like owner/name');
    return given;
  }
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: HERE, encoding: 'utf8' });
  const m = (r.stdout || '').trim().replace(/\.git$/, '').match(/([^/:]+)\/([^/]+)$/);
  if (!m) throw new Error('Cannot work out the repository; pass --repo owner/name');
  return `${m[1]}/${m[2]}`;
}

// Refuses a directory inside the repository: these files name the repository
// and must never be committed.
export function outsideRepo(dir, option) {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: HERE, encoding: 'utf8' });
  const root = (r.stdout || '').trim();
  const target = path.resolve(dir);
  if (root && !path.relative(root, target).startsWith('..')) {
    throw new Error(`${option} must point outside the repository (${root}); got ${target}.`);
  }
  return target;
}

// ---------------------------------------------------------------- GitHub

export function gh(method, endpoint, body) {
  const cmd = ['api', '-X', method, endpoint];
  if (body) cmd.push('--input', '-');
  const r = spawnSync('gh', cmd, { input: body ? JSON.stringify(body) : undefined, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`Cannot run the gh CLI: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`gh api ${method} ${endpoint} failed: ${(r.stderr || r.stdout || '').slice(0, 400)}`);
  return r.stdout ? JSON.parse(r.stdout) : null;
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Every write goes through here: a pause between writes, and up to three
// retries when GitHub answers with a rate limit.
export function write(method, endpoint, body) {
  for (let attempt = 1; ; attempt++) {
    try {
      const made = gh(method, endpoint, body);
      pause(1200);
      return made;
    } catch (err) {
      if (attempt > 3 || !/rate limit|HTTP 403|HTTP 429/i.test(err.message)) throw err;
      console.error(`Rate limited; waiting 60 seconds (retry ${attempt} of 3).`);
      pause(60000);
    }
  }
}

// `gh api --paginate` can stop after the first page, so page by hand.
export function listAll(endpoint) {
  const out = [];
  for (let page = 1; ; page++) {
    if (page > 50) throw new Error(`${endpoint}: more than 5000 rows; refusing to guess.`);
    const sep = endpoint.includes('?') ? '&' : '?';
    const batch = gh('GET', `${endpoint}${sep}per_page=100&page=${page}`);
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

// The work item id at the start of an issue title: "[N1] ..." gives "N1",
// "[N12-R] ..." gives "N12-R" (a removal follow-up).
export const itemIdOf = (title) => (title.match(/^\[([NXL]\d+(?:-R)?)\]/) || [])[1] || null;

// A build issue is found by the marker that opens its body, or by its exact
// title. An issue that only quotes the marker somewhere in its text is not one.
export function findBuildIssue(issues, key) {
  const found = issues.find((i) => (i.body || '').trimStart().startsWith(MARKERS[key])) || issues.find((i) => i.title === TITLES[key]);
  if (found || key !== 'tracker') return found || null;
  // A tracker whose marker and title were both edited away is still the one
  // issue labelled "tracker" that carries the "Progress page:" line.
  return issues.find((i) => (i.labels || []).some((l) => l.name === 'tracker') && /^Progress page:/m.test(i.body || '')) || null;
}

// ---------------------------------------------------------------- build state

// Status labels in the order they win when an issue carries more than one.
export const STATUS = [
  ['status:needs-human', 'needs-human', 'Needs the owner'],
  ['status:in-review', 'in-review', 'In review'],
  ['status:needs-org-check', 'needs-org-check', 'Draft, waiting for an org check'],
  ['status:building', 'building', 'Building'],
  ['status:hold-notice', 'hold-notice', 'Held until the notice ships'],
  ['status:partly-merged', 'partly-merged', 'Partly merged; work remains'],
  ['status:blocked-decision', 'blocked-decision', 'Waiting for a decision'],
  ['status:waits-for-salesforce', 'waits-for-salesforce', 'Waiting for Salesforce'],
];

// `met` holds the ids of items whose dependents may start: closed items and
// items of which a pull request has merged (status:partly-merged, or any
// ticked box, whatever label a later pull request sets).
export function statusOf(issue, item, met) {
  if (issue.state === 'closed') {
    return ['not_planned', 'duplicate'].includes(issue.state_reason) ? { key: 'not-planned', text: 'Not planned' } : { key: 'done', text: 'Done' };
  }
  const names = issue.labels.map((l) => l.name);
  const hit = STATUS.find(([label]) => names.includes(label));
  if (hit) return { key: hit[1], text: hit[2] };
  const waiting = (item ? item.depends_on : []).filter((d) => !met.has(d));
  if (waiting.length) return { key: 'waiting-dependency', text: `Waiting for ${waiting.join(', ')}` };
  return { key: 'not-started', text: 'Not started' };
}

// Reads markdown task boxes whose bold id matches `idPattern`, for example
// "- [x] **U012** ...". In a work-item issue a ticked box means the id is
// merged: the build session ticks it after the merge. A ticked box whose text
// starts "not planned" after the id ("- [x] **G26** not planned (DEC-16): ...")
// is counted apart.
export function boxes(body, idPattern) {
  const re = new RegExp(`^- \\[([ xX])\\] \\*\\*(${idPattern})\\*\\*(.*)$`);
  const out = { total: 0, ticked: new Set(), open: new Set(), notPlanned: new Set() };
  for (const raw of (body || '').split(/\r?\n/)) {
    const m = raw.match(re);
    if (!m) continue;
    out.total++;
    if (m[1] === ' ') out.open.add(m[2]);
    else if (/^\s*not planned\b/i.test(m[3])) out.notPlanned.add(m[2]);
    else out.ticked.add(m[2]);
  }
  return out;
}

const BOX_IDS = '(?:[UVG]\\d+|[NXL]\\d+-[a-z])';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Reads issues and open pull requests once and returns the state every
// tracking script reports from. It changes nothing.
export function collectState(repo) {
  const issues = listAll(`repos/${repo}/issues?state=all`).filter((i) => !i.pull_request);
  const pulls = listAll(`repos/${repo}/pulls?state=open`);
  const tracker = findBuildIssue(issues, 'tracker');
  const decisions = findBuildIssue(issues, 'decisions');
  const release = findBuildIssue(issues, 'release');

  const byItem = new Map();
  const followUpIssues = [];
  for (const issue of issues) {
    const id = itemIdOf(issue.title);
    if (!id) continue;
    if (roadmap.items.some((i) => i.id === id)) byItem.set(id, issue);
    else followUpIssues.push(issue);
  }
  const hasLabel = (issue, name) => issue.labels.some((l) => l.name === name);
  const met = new Set([...byItem].filter(([, i]) => i.state === 'closed' || hasLabel(i, 'status:partly-merged') || boxes(i.body, BOX_IDS).ticked.size > 0).map(([id]) => id));

  // A pull request belongs to an issue when its body says "Part of #<issue>",
  // or, failing that, when its branch is the one the roadmap names.
  const partOf = (issue) => (issue ? pulls.find((p) => new RegExp(`\\bPart of #${issue.number}\\b`).test(p.body || '')) : null);
  const pullFor = (item, issue) => partOf(issue) || pulls.find((p) => new RegExp(`^${escapeRe(item.branch)}(-\\d+)?$`).test(p.head.ref)) || null;

  const items = roadmap.items.map((item) => {
    const issue = byItem.get(item.id) || null;
    const pull = pullFor(item, issue);
    const status = issue ? statusOf(issue, item, met) : { key: 'no-issue', text: 'No issue' };
    const b = boxes(issue ? issue.body : '', BOX_IDS);
    const all = [...item.ids.map((e) => e.id), ...item.extra_checks.map((x) => x.id)];
    // What counts as merged: the ticked boxes, and every box of an item closed
    // as completed, except those marked not planned.
    const done = new Set(status.key === 'done' ? all.filter((id) => !b.notPlanned.has(id)) : status.key === 'not-planned' ? [] : [...b.ticked]);
    const notPlanned = new Set(status.key === 'not-planned' ? all : [...b.notPlanned]);
    return {
      id: item.id, wave: item.wave, title: item.title, size: item.size, risk: item.risk, tier: item.tier,
      needs_org: item.needs_org, due: item.due ? item.due.date : null,
      status: status.key, status_text: status.text,
      issue: issue ? issue.number : null, pull: pull ? pull.number : null, pull_draft: pull ? Boolean(pull.draft) : false,
      boxes_total: all.length, boxes_done: done.size, boxes_not_planned: notPlanned.size,
      _done: done, _notPlanned: notPlanned,
    };
  });
  const stateOf = new Map(items.map((i) => [i.id, i]));

  // An audit id can be listed in two items. It is done when it is done in
  // every item that lists it, and not planned when no item will build it.
  const listings = new Map();
  for (const item of roadmap.items) for (const e of item.ids) listings.set(e.id, [...(listings.get(e.id) || []), item.id]);
  let idsDone = 0;
  let idsNotPlanned = 0;
  for (const [id, where] of listings) {
    if (where.every((w) => stateOf.get(w)._notPlanned.has(id))) idsNotPlanned++;
    else if (where.every((w) => stateOf.get(w)._done.has(id) || stateOf.get(w)._notPlanned.has(id))) idsDone++;
  }
  // A defect is fixed when the box of its upgrade id is ticked, that is, merged.
  let defectsFixed = 0;
  for (const item of roadmap.items) {
    const s = stateOf.get(item.id);
    for (const e of item.ids) if (e.defect && s._done.has(e.id)) defectsFixed++;
  }

  const waiting = [];
  const d = boxes(decisions ? decisions.body : '', 'DEC-\\d+');
  const c = boxes(decisions ? decisions.body : '', 'CHK-\\d+');
  if (d.open.size) waiting.push({ kind: 'decisions', text: `${d.open.size} of ${d.total} decisions are open`, number: decisions.number });
  const whoOf = new Map(roadmap.org_checks.map((k) => [k.id, k.who]));
  const ownerChecks = [...c.open].filter((id) => whoOf.get(id) !== 'session');
  const sessionChecks = [...c.open].filter((id) => whoOf.get(id) === 'session');
  if (ownerChecks.length) waiting.push({ kind: 'org-checks', text: `${ownerChecks.length} org checks need you (${ownerChecks.join(', ')})`, number: decisions.number });
  for (const p of pulls.filter((x) => x.head.ref.startsWith('claude/build-plan-'))) {
    waiting.push({ kind: 'planner', text: `FEATURES.json entries for the ${p.head.ref.replace('claude/build-plan-', '')} wave are ready to merge`, number: p.number });
  }
  for (const it of items) {
    if (it.status === 'in-review') waiting.push({ kind: 'merge', text: `${it.id} is ready to merge${it.pull_draft ? ' (draft)' : ''}`, number: it.pull || it.issue });
    if (it.status === 'needs-org-check') waiting.push({ kind: 'org-check', text: `${it.id} is a draft waiting for an org check`, number: it.pull || it.issue });
    if (it.status === 'needs-human') waiting.push({ kind: 'needs-human', text: `${it.id} needs you`, number: it.issue });
  }
  const followUps = followUpIssues.map((issue) => {
    const status = statusOf(issue, null, met);
    const id = itemIdOf(issue.title);
    const pull = partOf(issue) || pulls.find((p) => p.head.ref.startsWith(`claude/remove-${id.replace(/-R$/, '').toLowerCase()}-`)) || null;
    if (status.key === 'hold-notice') waiting.push({ kind: 'hold-notice', text: `${id} is held until its notice ships`, number: issue.number });
    if (status.key === 'in-review') waiting.push({ kind: 'merge', text: `${id} is ready to merge`, number: pull ? pull.number : issue.number });
    if (status.key === 'needs-org-check') waiting.push({ kind: 'org-check', text: `${id} is a draft waiting for an org check`, number: pull ? pull.number : issue.number });
    if (status.key === 'needs-human') waiting.push({ kind: 'needs-human', text: `${id} needs you`, number: issue.number });
    return { id, title: issue.title.replace(/^\[[^\]]+\]\s*/, ''), status: status.key, status_text: status.text, issue: issue.number, pull: pull ? pull.number : null, pull_draft: pull ? Boolean(pull.draft) : false };
  });

  const count = (key) => items.filter((i) => i.status === key).length;
  for (const it of items) {
    delete it._done;
    delete it._notPlanned;
  }
  return {
    repo,
    tracker: tracker ? { number: tracker.number, body: tracker.body || '' } : null,
    decisions_issue: decisions ? decisions.number : null,
    release_issue: release ? release.number : null,
    decisions: { total: d.total, open: d.open.size },
    org_checks: { total: c.total, open: c.open.size, open_owner: ownerChecks, open_session: sessionChecks },
    totals: {
      items: items.length, merged: count('done'), partly_merged: count('partly-merged'), not_planned: count('not-planned'),
      defects: roadmap.totals.defects, defects_fixed: defectsFixed,
      ids: roadmap.totals.ids, ids_done: idsDone, ids_not_planned: idsNotPlanned,
    },
    waves: roadmap.waves.map((w) => {
      const mine = items.filter((i) => i.wave === w.id);
      return { id: w.id, title: w.title, total: mine.length, merged: mine.filter((i) => i.status === 'done').length, not_planned: mine.filter((i) => i.status === 'not-planned').length };
    }),
    items, waiting, follow_ups: followUps,
  };
}
