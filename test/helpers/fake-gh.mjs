#!/usr/bin/env node
import fs from 'node:fs';

const argv = process.argv.slice(2);
const file = process.env.GH_STATE;
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const valueOf = (flag) => argv[argv.indexOf(flag) + 1];
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};
if (argv[0] === '--version') process.exit(0);
state.calls.push(argv);
save();
if (state.signedOut) fail('To get started with GitHub CLI, please run:  gh auth login');
const verb = argv.slice(0, 2).join(' ');
if (verb === 'pr list') {
  process.stdout.write(JSON.stringify(state.prs.filter((pr) => pr.state === 'OPEN' && pr.headRefName === valueOf('--head'))));
} else if (verb === 'pr create') {
  if (state.createFails) fail(state.createFails);
  const number = state.prs.length + 1;
  const url = `https://github.com/${valueOf('--repo')}/pull/${number}`;
  state.prs.push({ number, url, state: 'OPEN', headRefName: valueOf('--head'), baseRefName: valueOf('--base'), isCrossRepository: false, title: valueOf('--title'), body: valueOf('--body') });
  save();
  process.stdout.write(`${url}\n`);
} else fail(`no behaviour for ${argv.join(' ')}`);
