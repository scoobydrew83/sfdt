#!/usr/bin/env node
// Writes the data file behind the private progress page: one JSON file built
// from the work-item issues and open pull requests. It changes nothing on GitHub.
//
// The file names the repository, so it must be written outside the repository
// and is meant for the private page only.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, detectRepo, outsideRepo, collectState } from './lib.mjs';

const USAGE = `Usage: node progress-data.mjs --out <dir> [--repo owner/name]

  --out    directory outside the repository; progress.json is written there
  --repo   the repository; defaults to the origin remote`;

function main() {
  const args = parseArgs({ '--out': 'value', '--repo': 'value' }, USAGE);
  if (!args['--out']) throw new Error(`Pass --out <dir>, a directory outside the repository.\n\n${USAGE}`);
  const out = outsideRepo(args['--out'], '--out');
  const state = collectState(detectRepo(args['--repo']));
  const data = {
    generated_at: new Date().toISOString(),
    repo: state.repo,
    issue_base: `https://github.com/${state.repo}/issues/`,
    pull_base: `https://github.com/${state.repo}/pull/`,
    tracker_issue: state.tracker ? state.tracker.number : null,
    decisions_issue: state.decisions_issue,
    release_issue: state.release_issue,
    decisions: state.decisions,
    org_checks: state.org_checks,
    totals: state.totals,
    waves: state.waves,
    items: state.items,
    waiting: state.waiting,
    follow_ups: state.follow_ups,
  };
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, 'progress.json');
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  console.log(`Wrote ${file}: ${data.totals.merged} of ${data.totals.items} items merged, ${data.waiting.length} thing(s) waiting for the owner.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
