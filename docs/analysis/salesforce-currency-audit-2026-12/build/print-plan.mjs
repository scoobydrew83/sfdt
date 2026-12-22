#!/usr/bin/env node
// Prints the planning fields of roadmap.json in a compact form. roadmap.json is
// large; read the plan through this script instead of loading the whole file.
// It reads one local file and nothing else.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { roadmap, parseArgs } from './lib.mjs';

const USAGE = `Usage: node print-plan.mjs [--item <id>] [--decisions] [--checks]

  (no option)   one line per work item, then the ids that are held
  --item <id>   everything about one work item, for example --item X2
  --decisions   the owner decisions, with what each one blocks
  --checks      the org checks, with who runs each one`;

const list = (a) => (a && a.length ? a.join(',') : '-');

function overview() {
  console.log('id   wave   order tier size org due         depends_on  after     blocking-decisions  waits-for-salesforce');
  for (const i of roadmap.items) {
    console.log(
      [
        i.id.padEnd(4), i.wave.padEnd(6), String(i.order).padEnd(5), String(i.tier).padEnd(4), i.size.padEnd(4), (i.needs_org ? 'yes' : 'no').padEnd(3),
        (i.due ? i.due.date : '-').padEnd(11), list(i.depends_on).padEnd(11), list(i.after).padEnd(9), list(i.decisions).padEnd(19), i.waits_for_salesforce ? 'yes' : '-',
      ].join(' '),
    );
  }
  console.log('\nHeld ids (the rest of the item is built without them):');
  for (const i of roadmap.items) {
    for (const e of i.ids) {
      if (e.gated_by.length) console.log(`  ${i.id} ${e.id}: waits for ${e.gated_by.join(', ')}`);
      if (e.waits) console.log(`  ${i.id} ${e.id}: waits: ${e.waits}`);
    }
  }
  console.log('\nIds accepted by review, not by a test:');
  console.log(`  ${roadmap.items.flatMap((i) => i.ids.filter((e) => e.check === 'review').map((e) => `${i.id} ${e.id}`)).join('; ')}`);
  console.log('\nOrg checks that decide an item:');
  for (const c of roadmap.org_checks) console.log(`  ${c.id} (${c.who}): decides ${list(c.decides)}`);
  const t = roadmap.totals;
  console.log(`\nTotals: ${t.items} items, ${t.ids} audit ids, ${t.boxes} boxes, ${t.defects} defects, ${t.decisions} decisions, ${t.org_checks} org checks.`);
}

function oneItem(id) {
  const item = roadmap.items.find((i) => i.id.toLowerCase() === id.toLowerCase());
  if (!item) throw new Error(`No work item ${id}. Ids run N1 to N13, X1 to X18 and L1 to L8.`);
  const gates = (d) => d.gates.filter((g) => g.startsWith(`${item.id}:`)).map((g) => g.split(':')[1]);
  const decisions = roadmap.decisions
    .filter((d) => d.blocks.includes(item.id) || gates(d).length || d.applies_to.includes(item.id))
    .map((d) => ({ id: d.id, scope: d.blocks.includes(item.id) ? 'blocks the item' : gates(d).length ? `blocks ${gates(d).join(', ')}` : 'shapes the item', question: d.question }));
  const checks = roadmap.org_checks.filter((c) => c.decides.includes(item.id));
  console.log(JSON.stringify({ ...item, decisions_in_scope: decisions, org_checks: checks }, null, 2));
}

function main() {
  const args = parseArgs({ '--item': 'value', '--decisions': 'flag', '--checks': 'flag' }, USAGE);
  if (args['--item']) return oneItem(args['--item']);
  if (args['--decisions']) return console.log(JSON.stringify(roadmap.decisions, null, 2));
  if (args['--checks']) return console.log(JSON.stringify(roadmap.org_checks, null, 2));
  return overview();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
