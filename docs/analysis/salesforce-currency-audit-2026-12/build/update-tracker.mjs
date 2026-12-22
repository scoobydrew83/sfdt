#!/usr/bin/env node
// Rewrites the "[Build] Tracker" issue from the current state of the work-item
// issues and open pull requests. Run it after every merge and whenever the
// status of an item changes.
//
// It changes one thing only: the body of the tracker issue.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TITLES, MARKERS, parseArgs, detectRepo, write, collectState } from './lib.mjs';

const USAGE = `Usage: node update-tracker.mjs [--repo owner/name] [--dry-run] [--page-url <url>]

  --dry-run    print the new issue text; change nothing
  --repo       the repository; defaults to the origin remote
  --page-url   set the progress page address (it is kept on later runs)`;

function render(state, pageUrl) {
  const kept = state.tracker.body.split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith('Progress page:'));
  const pageLine = pageUrl ? `Progress page: ${pageUrl}` : kept || 'Progress page: not created yet';
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const out = [MARKERS.tracker, pageLine, '', `Updated ${stamp} UTC by \`update-tracker.mjs\`. Do not edit by hand, except for the "Progress page:" line.`, ''];

  out.push('## Waiting for you', '', ...(state.waiting.length ? state.waiting.map((w) => `- ${w.text}: #${w.number}`) : ['Nothing right now.']), '');

  const t = state.totals;
  const extra = [t.partly_merged ? `${t.partly_merged} partly merged` : null, t.not_planned ? `${t.not_planned} closed as not planned` : null].filter(Boolean);
  out.push('## Progress', '');
  out.push(`- Work items merged: ${t.merged} of ${t.items}${extra.length ? ` (${extra.join(', ')})` : ''}`);
  out.push(`- Confirmed defects fixed: ${t.defects_fixed} of ${t.defects}`);
  out.push(`- Audit ids merged: ${t.ids_done} of ${t.ids}${t.ids_not_planned ? ` (${t.ids_not_planned} not planned)` : ''}`);
  if (state.decisions_issue) {
    out.push(`- Decisions open: ${state.decisions.open} of ${state.decisions.total} (#${state.decisions_issue})`);
    out.push(`- Org checks open: ${state.org_checks.open} of ${state.org_checks.total}`);
    if (state.org_checks.open_session.length) out.push(`- Org checks the build session still has to run: ${state.org_checks.open_session.join(', ')}`);
  }
  if (state.release_issue) out.push(`- What each release must mirror: #${state.release_issue}`);
  out.push('');

  for (const wave of state.waves) {
    const np = wave.not_planned ? `, ${wave.not_planned} not planned` : '';
    out.push(`### ${wave.title}: ${wave.merged} of ${wave.total} merged${np}`, '', '| Item | Work item | Size | Ids merged | Status | Issue | Pull request |', '|---|---|---|---|---|---|---|');
    for (const it of state.items.filter((i) => i.wave === wave.id)) {
      const due = it.due && it.status !== 'done' && it.status !== 'not-planned' ? ` (due ${it.due})` : '';
      const pull = it.pull ? `#${it.pull}${it.pull_draft ? ' (draft)' : ''}` : '';
      out.push(`| ${it.id} | ${it.title.replace(/\|/g, '\\|')}${due} | ${it.size} | ${it.boxes_done} of ${it.boxes_total} | ${it.status_text} | ${it.issue ? `#${it.issue}` : ''} | ${pull} |`);
    }
    out.push('');
  }

  if (state.follow_ups.length) {
    out.push('### Follow-ups', '', '| Item | Title | Status | Issue | Pull request |', '|---|---|---|---|---|');
    for (const f of state.follow_ups) {
      const pull = f.pull ? `#${f.pull}${f.pull_draft ? ' (draft)' : ''}` : '';
      out.push(`| ${f.id} | ${f.title.replace(/\|/g, '\\|')} | ${f.status_text} | #${f.issue} | ${pull} |`);
    }
    out.push('');
  }
  return out.join('\n').trimEnd() + '\n';
}

function main() {
  const args = parseArgs({ '--dry-run': 'flag', '--repo': 'value', '--page-url': 'value' }, USAGE);
  const pageUrl = args['--page-url'] || null;
  if (pageUrl && !/^https:\/\/\S+$/.test(pageUrl)) throw new Error('--page-url must be an https address.');
  const repo = detectRepo(args['--repo']);
  const state = collectState(repo);
  if (!state.tracker) throw new Error(`No tracker issue found. Its body must start with the line ${MARKERS.tracker}, or its title must be "${TITLES.tracker}". If neither exists, run seed-tracking.mjs.`);
  const body = render(state, pageUrl);
  if (args['--dry-run']) {
    process.stdout.write(body);
    return;
  }
  write('PATCH', `repos/${repo}/issues/${state.tracker.number}`, { body });
  console.log(`Updated tracker issue #${state.tracker.number} (${body.length} characters).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
