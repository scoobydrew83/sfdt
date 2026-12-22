#!/usr/bin/env node
// Creates the GitHub tracking for the Salesforce currency build from roadmap.json:
// three milestones, the labels, one issue per work item and three build issues.
//
// Without --apply it changes nothing: it reads GitHub and prints what exists and
// what it would create. It is safe to re-run: an item issue is recognised by the
// id at the start of its title, a build issue by a marker line in its body, so
// nothing is created twice and nothing existing is overwritten.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { roadmap, TITLES, MARKERS, parseArgs, detectRepo, outsideRepo, gh, write, listAll, itemIdOf, findBuildIssue } from './lib.mjs';

const USAGE = `Usage: node seed-tracking.mjs [--repo owner/name] [--apply] [--dump <dir>] [--offline]

  (no option)  read GitHub and print what exists and what would be created
  --apply      create what is missing; needs --repo, and the repository must be private
  --repo       the repository; without --apply it defaults to the origin remote
  --dump       also write every issue body to <dir> (outside the repository), for review
  --offline    do not read GitHub; treat everything as missing (for --dump)`;

// ---------------------------------------------------------------- labels

const LABELS = [
  ['currency-build', '0b6e99', 'Salesforce currency build work item'],
  ['tracker', '5319e7', 'Build tracking issue, not a work item'],
  ['wave:now', '1d76db', 'Roadmap wave: Now'],
  ['wave:next', '5a8fd8', 'Roadmap wave: Next'],
  ['wave:later', 'a9c4ec', 'Roadmap wave: Later'],
  ['size:S', 'c2e0c6', 'Small'],
  ['size:M', '8fce9b', 'Medium'],
  ['size:L', '3fa34d', 'Large'],
  ['risk:low', 'e6e6e6', 'Low risk'],
  ['risk:medium', 'f9d67a', 'Medium risk'],
  ['risk:high', 'd93f0b', 'High risk'],
  ['needs-org', 'bfd4f2', 'Acceptance needs checks in an org'],
  ['status:blocked-decision', 'fbca04', 'Waiting for an owner decision'],
  ['status:waits-for-salesforce', 'fef2c0', 'Waiting for a Salesforce feature to reach GA'],
  ['status:building', '0e8a16', 'A builder or verifier is on it'],
  ['status:in-review', '6f42c1', 'Pull request ready, waiting for the owner'],
  ['status:needs-org-check', 'c5def5', 'Draft pull request waiting for an org check'],
  ['status:partly-merged', 'd4c5f9', 'First pull request merged; work remains'],
  ['status:hold-notice', 'e99695', 'Removal held until its notice has shipped'],
  ['status:needs-human', 'b60205', 'Needs the owner'],
];

// ---------------------------------------------------------------- text

// Audit text is written into issue bodies. Outside code spans, GitHub would
// read "<alias>" as an HTML tag, "@scope/name" as a mention and a pair of "*"
// as emphasis, so escape all three.
function md(text) {
  return String(text)
    .split(/(`[^`]*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(/\*/g, '\\*').replace(/</g, '&lt;').replace(/(^|[^\w`])(@[A-Za-z][\w-]*(?:\/[\w.-]+)?)/g, '$1`$2`')))
    .join('');
}

// What must never be left in a body, outside code spans and the marker comments.
function unsafe(body) {
  const bare = body.replace(/<!-- currency-build:[a-z]+ -->/g, '').split(/(`[^`]*`)/).filter((_, i) => i % 2 === 0).join('');
  const hits = [];
  if (/<[A-Za-z/!]/.test(bare)) hits.push('an HTML tag');
  if (/(^|[^\w`])@[A-Za-z]/m.test(bare)) hits.push('a mention');
  return hits;
}

// ---------------------------------------------------------------- bodies

const WAVE_TITLE = Object.fromEntries(roadmap.waves.map((w) => [w.id, w.title]));
const WHO = { session: 'build session', owner: 'owner', both: 'build session and owner' };

function idLine(entry) {
  const also = entry.also_in && entry.also_in.length ? ` (also listed in ${entry.also_in.join(', ')})` : '';
  let line;
  if (entry.kind === 'upgrade') {
    const facts = [entry.defect ? `defect ${entry.defect}` : null, entry.severity, entry.effort].filter(Boolean).join(' · ');
    line = `- [ ] **${entry.id}** (${facts}) ${md(entry.text)} Where: \`${entry.ref}\`${also}`;
  } else if (entry.kind === 'take-away') {
    line = `- [ ] **${entry.id}** (${entry.verdict}) ${md(entry.text)}. Deprecation path from the audit: ${md(entry.path)}${also}`;
  } else {
    const maturity = entry.maturity ? ` Salesforce maturity it rests on: ${md(entry.maturity)}.` : '';
    line = `- [ ] **${entry.id}** (new) ${md(entry.text)}${maturity}${also}`;
  }
  const extra = [];
  if (entry.note) extra.push(`  - Note: ${md(entry.note)}`);
  if (entry.waits) extra.push(`  - Waits: ${md(entry.waits)}`);
  if (entry.gated_by && entry.gated_by.length) extra.push(`  - Waits for your decision: ${entry.gated_by.join(', ')}. The rest of the item is built without it.`);
  return [line, ...extra].join('\n');
}

function itemBody(item, numbers) {
  const facts = [
    `**Wave:** ${WAVE_TITLE[item.wave]}`,
    `**Size:** ${item.size}`,
    `**Risk:** ${item.risk === 'unrated' ? 'not rated in the audit' : item.risk}${item.risk_if_left ? ` to do, ${item.risk_if_left} if left` : ''}`,
    `**Impact:** ${md(item.impact)}`,
    `**Builder tier:** ${item.tier}`,
    `**Needs an org check:** ${item.needs_org ? 'yes' : 'no'}`,
    `**Serves:** ${item.serves.join(', ')}`,
  ];
  if (item.due) facts.push(`**Due:** ${item.due.date} (${md(item.due.why)})`);

  const lines = [facts.join(' · '), ''];
  if (item.due_note) lines.push(`**Deadline:** ${md(item.due_note)}`, '');
  if (item.related_issues.length) lines.push(`**Related:** ${item.related_issues.map((n) => `#${n}`).join(', ')} was opened earlier for the same work. Decide with the owner whether to close it in favour of this issue.`, '');
  lines.push('## Outcome', '', md(item.summary), '');

  lines.push('## What must be true', '', 'A ticked box means the change for that id is merged into `develop`; the build session ticks it after the merge. Each id needs a test that fails before the change and passes after it, and a pass from the verifier. An id marked "checked by review" has no such test; the verifier passes it by reading the change. For an id the owner closes as not planned, tick the box and write `not planned (DEC-nn):` right after the bold id.', '');
  for (const entry of item.ids) lines.push(idLine(entry));
  for (const x of item.extra_checks) lines.push(`- [ ] **${x.id}** (from the roadmap row; it has no audit id) ${md(x.text)}`);
  lines.push('');

  lines.push('## Guard rails', '', md(item.risk_note), '');
  if (item.effort_note !== item.size) lines.push(`Effort note from the audit: ${md(item.effort_note)}.`, '');

  if (item.waits_for_salesforce) lines.push('## Waits for Salesforce', '', md(item.waits_for_salesforce), '');

  if (item.depends_on.length) {
    lines.push('## Depends on', '', 'Do not start until the first pull request of each of these has merged:', '');
    for (const dep of item.depends_on) {
      const other = roadmap.items.find((i) => i.id === dep);
      lines.push(`- ${dep}: ${md(other.title)}${numbers[dep] ? ` (#${numbers[dep]})` : ''}`);
    }
    lines.push('');
  }
  if (item.after.length) {
    lines.push('## Preferred order', '', `Better built after ${item.after.join(', ')}. This is an ordering preference, not a block.`, '');
  }

  if (item.needs_org_why) {
    const source = item.needs_org_why.source === 'audit' ? 'From the audit' : 'Added when the roadmap was turned into work items';
    lines.push('## Why it needs an org', '', `${source}: ${md(item.needs_org_why.text)}`, '');
  }

  const gatesHere = (d) => d.gates.filter((g) => g.startsWith(`${item.id}:`)).map((g) => g.split(':')[1]);
  const decisions = roadmap.decisions.filter((d) => d.blocks.includes(item.id) || gatesHere(d).length || d.applies_to.includes(item.id));
  if (decisions.length) {
    lines.push('## Decisions', '');
    for (const d of decisions) {
      const scope = d.blocks.includes(item.id) ? 'blocks the whole item' : gatesHere(d).length ? `blocks only ${gatesHere(d).join(', ')}` : 'shapes this item, does not block it';
      lines.push(`- **${d.id}** (${scope}): ${md(d.question)}`);
    }
    lines.push('', `Answers are recorded in the issue "${TITLES.decisions}".`, '');
  }

  const checks = roadmap.org_checks.filter((c) => c.decides.includes(item.id));
  if (checks.length) {
    lines.push('## Org checks', '');
    for (const c of checks) lines.push(`- **${c.id}** (${WHO[c.who]}): ${md(c.question)} What it decides: ${md(c.decides_note)} How: ${md(c.how)}`);
    lines.push('');
  }

  lines.push(
    '## Evidence and rules',
    '',
    `- Roadmap row and reasoning: [audit report, section 9](${AUDIT}.md#9-roadmap)`,
    `- Per-id detail: [upgrade backlog](${AUDIT}/upgrade-backlog.md), [defect checks](${AUDIT}/defect-checks.md), [take-away checks](${AUDIT}/take-away-checks.md), [build ideas](${AUDIT}/build-ideas.md)`,
    `- How to build, verify and hand over: [playbook](${AUDIT}/build/PLAYBOOK.md)`,
    `- Branch: \`${item.branch}\``,
    '',
    '## Done when',
    '',
    'Every id above is verified and merged (its box is ticked), `npm test` and all contract checks pass, CI is green, and the org checks have run if this item needs one. An id that waits for Salesforce or for a decision may stay open; the issue then stays open too. The full definition is in the playbook, section 6.',
  );
  return lines.join('\n');
}

function decisionsBody() {
  const lines = [
    MARKERS.decisions,
    'The build session records the owner\'s answers here. A ticked box means answered. Do not delete lines; the progress scripts count the boxes.',
    '',
    'The owner may answer "use the recommended answers" for any decision that has one. A decision marked "no recommendation" needs an explicit choice.',
    '',
  ];
  const HEAD = { now: 'Decisions for the Now wave', next: 'Decisions for the Next wave', later: 'Decisions for the Later wave (these can wait until Next is under way)' };
  for (const wave of roadmap.waves) {
    lines.push(`## ${HEAD[wave.id]}`, '');
    for (const d of roadmap.decisions.filter((x) => x.wave === wave.id)) {
      lines.push(`- [ ] **${d.id}** ${md(d.topic)}: ${md(d.question)}`);
      d.options.forEach((o, i) => lines.push(`  - Option ${String.fromCharCode(97 + i)}: ${md(o)}${d.recommended === i ? ' (recommended)' : ''}`));
      if (d.multi) lines.push('  - More than one option may be chosen.');
      lines.push(`  - ${d.recommended === null ? 'No recommendation' : 'Why this recommendation'}: ${md(d.basis)}`);
      const blocks = [...d.blocks.map((b) => `all of ${b}`), ...d.gates.map((g) => `${g.split(':')[1]} in ${g.split(':')[0]}`)];
      lines.push(`  - Blocks: ${blocks.join(', ') || 'nothing'}`);
      if (d.applies_to.length) lines.push(`  - Also shapes: ${d.applies_to.join(', ')}`);
      if (d.after_check) lines.push(`  - Best answered after org check ${d.after_check}.`);
      if (d.note) lines.push(`  - Note: ${md(d.note)}`);
      lines.push('  - Answer: open');
    }
    lines.push('');
  }
  lines.push('## Org checks', '', 'Questions the audit could not settle without an org or a hands-on session.', '');
  for (const c of roadmap.org_checks) {
    lines.push(`- [ ] **${c.id}** ${md(c.question)}`);
    lines.push(`  - Decides: ${md(c.decides_note)}`);
    lines.push(`  - Who: ${WHO[c.who]}`);
    lines.push(`  - How: ${md(c.how)}`);
    lines.push('  - Result: open');
  }
  return lines.join('\n');
}

function releaseBody() {
  return [
    MARKERS.release,
    'What each merged work item needs when it ships. The build session adds one row per merged pull request. Releases, the docs site and the skills mirror stay with the repository owner.',
    '',
    '| Item | Pull request | What users will notice | Docs site | Skills mirror | Notice or removal |',
    '|---|---|---|---|---|---|',
    '',
    '## Removals waiting for a shipped notice',
    '',
    'A removal pull request stays a draft until its deprecation notice has shipped in a release. List each one here with the notice it waits for.',
    '',
    '| Removal | Draft pull request | Notice shipped in |',
    '|---|---|---|',
  ].join('\n');
}

function trackerBody() {
  return [
    MARKERS.tracker,
    'Progress page: not created yet',
    '',
    'This issue is rewritten by `update-tracker.mjs`. Do not edit it by hand, except for the "Progress page:" line.',
  ].join('\n');
}

// ---------------------------------------------------------------- run

let AUDIT = '';

function main() {
  const args = parseArgs({ '--apply': 'flag', '--repo': 'value', '--dump': 'value', '--offline': 'flag' }, USAGE);
  const APPLY = Boolean(args['--apply']);
  const OFFLINE = Boolean(args['--offline']);
  if (APPLY && OFFLINE) throw new Error('--apply and --offline cannot be used together.');
  if (APPLY && !args['--repo']) throw new Error('A real run needs an explicit --repo owner/name.');
  const REPO = detectRepo(args['--repo']);
  const DUMP = args['--dump'] ? outsideRepo(args['--dump'], '--dump') : null;
  AUDIT = `https://github.com/${REPO}/blob/develop/docs/analysis/salesforce-currency-audit-2026-12`;

  if (APPLY) {
    const info = gh('GET', `repos/${REPO}`);
    console.log(`Target repository: ${info.full_name} (${info.private ? 'private' : 'PUBLIC'})`);
    if (!info.private) throw new Error('Refusing to create the tracking in a public repository.');
  }

  const milestones = OFFLINE ? [] : listAll(`repos/${REPO}/milestones?state=all`);
  const labels = OFFLINE ? [] : listAll(`repos/${REPO}/labels`);
  const issues = OFFLINE ? [] : listAll(`repos/${REPO}/issues?state=all`).filter((i) => !i.pull_request);

  const numbers = {};
  const report = [];
  const created = [];
  let exists = 0;
  const say = (what, state) => report.push(`  ${state.padEnd(12)} ${what}`);

  // Check every body before the first write, so a bad one cannot leave half a seed behind.
  const existingItem = (item) => issues.find((i) => itemIdOf(i.title) === item.id) || null;
  const BUILD = [['decisions', decisionsBody()], ['release', releaseBody()], ['tracker', trackerBody()]];
  const problems = [];
  for (const item of roadmap.items) {
    const body = itemBody(item, Object.fromEntries(roadmap.items.map((i) => [i.id, 99999])));
    if (body.length > 60000) problems.push(`${item.id}: body is ${body.length} characters, over the GitHub limit`);
    for (const hit of unsafe(body)) problems.push(`${item.id}: body still holds ${hit} outside a code span`);
  }
  for (const [key, body] of BUILD) {
    if (body.length > 60000) problems.push(`${key}: body is ${body.length} characters, over the GitHub limit`);
    for (const hit of unsafe(body)) problems.push(`${key}: body still holds ${hit} outside a code span`);
  }
  if (problems.length) throw new Error(`Nothing was created. Fix these first:\n  ${problems.join('\n  ')}`);

  if (DUMP) fs.mkdirSync(DUMP, { recursive: true });

  try {
    const milestoneNumber = {};
    for (const wave of roadmap.waves) {
      const found = milestones.find((m) => m.title === wave.milestone);
      if (found) {
        milestoneNumber[wave.id] = found.number;
        exists++;
        continue;
      }
      const count = roadmap.items.filter((i) => i.wave === wave.id).length;
      if (APPLY) {
        const made = write('POST', `repos/${REPO}/milestones`, { title: wave.milestone, description: `Salesforce currency build, ${wave.title} wave: ${count} work items from the December 2026 audit.` });
        milestoneNumber[wave.id] = made.number;
        created.push(`milestone ${wave.milestone}`);
      }
      say(`milestone ${wave.milestone}`, APPLY ? 'created' : 'would create');
    }

    for (const [name, color, description] of LABELS) {
      if (labels.find((l) => l.name === name)) {
        exists++;
        continue;
      }
      if (APPLY) {
        write('POST', `repos/${REPO}/labels`, { name, color, description });
        created.push(`label ${name}`);
      }
      say(`label ${name}`, APPLY ? 'created' : 'would create');
    }

    for (const item of roadmap.items) {
      const title = `[${item.id}] ${item.title}`;
      const existing = existingItem(item);
      if (existing) {
        numbers[item.id] = existing.number;
        exists++;
        if (existing.title !== title) say(`issue #${existing.number} is titled "${existing.title}"; the roadmap says "${title}"`, 'check title');
        continue;
      }
      const body = itemBody(item, numbers);
      const itemLabels = ['currency-build', `wave:${item.wave}`, `size:${item.size}`];
      if (item.risk !== 'unrated') itemLabels.push(`risk:${item.risk}`);
      if (item.needs_org) itemLabels.push('needs-org');
      if (item.decisions.length) itemLabels.push('status:blocked-decision');
      else if (item.waits_for_salesforce) itemLabels.push('status:waits-for-salesforce');
      if (DUMP) fs.writeFileSync(path.join(DUMP, `${item.id}.md`), `# ${title}\n\nLabels: ${itemLabels.join(', ')}\n\n${body}\n`);
      if (APPLY) {
        const made = write('POST', `repos/${REPO}/issues`, { title, body, labels: itemLabels, milestone: milestoneNumber[item.wave] });
        numbers[item.id] = made.number;
        created.push(`issue #${made.number} ${title}`);
      }
      say(`issue ${title} [${itemLabels.join(', ')}] ${body.length} chars`, APPLY ? `created #${numbers[item.id]}` : 'would create');
    }

    for (const [key, body] of BUILD) {
      const existing = findBuildIssue(issues, key);
      if (existing) {
        numbers[key] = existing.number;
        exists++;
        continue;
      }
      if (DUMP) fs.writeFileSync(path.join(DUMP, `build-${key}.md`), `# ${TITLES[key]}\n\n${body}\n`);
      if (APPLY) {
        const made = write('POST', `repos/${REPO}/issues`, { title: TITLES[key], body, labels: ['tracker'] });
        numbers[key] = made.number;
        created.push(`issue #${made.number} ${TITLES[key]}`);
      }
      say(`issue ${TITLES[key]} [tracker] ${body.length} chars`, APPLY ? `created #${numbers[key]}` : 'would create');
    }
  } catch (err) {
    console.error(`Stopped after creating ${created.length} thing(s):`);
    for (const c of created) console.error(`  ${c}`);
    console.error('Run the same command again to continue; nothing is created twice.');
    throw err;
  }

  const todo = report.filter((r) => !r.includes('check title')).length;
  console.log(`${REPO}: ${exists} thing(s) already exist; ${APPLY ? 'created' : 'would create'} ${todo}.${OFFLINE ? ' (offline: GitHub was not read)' : ''}`);
  for (const r of report) console.log(r);
  if (numbers.tracker) console.log(`Tracker #${numbers.tracker}, decisions #${numbers.decisions}, release checklist #${numbers.release}`);
  if (!APPLY && todo) console.log('Nothing was changed. Add --apply and --repo owner/name to create these.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
