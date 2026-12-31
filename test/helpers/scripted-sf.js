import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLI = `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
const log = process.env.SCRIPTED_SF_LOG;
const before = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
fs.appendFileSync(log, JSON.stringify(argv) + '\\n');
fs.appendFileSync(log + '.pids', JSON.stringify({ pid: process.pid, argv }) + '\\n');
const rules = JSON.parse(fs.readFileSync(process.env.SCRIPTED_SF_RULES, 'utf8'));
const fits = (rule, args) => rule.match.every((word, i) => args[i] === word)
  && (rule.has ?? []).every((word) => args.includes(word))
  && (rule.text ?? []).every((part) => args.some((arg) => arg.includes(part)));
const rule = rules.find((r) => fits(r, argv));
if (!rule) {
  process.stderr.write('scripted sf: no rule for ' + argv.join(' ') + '\\n');
  process.exit(97);
}
const earlier = before.filter((args) => rules.find((r) => fits(r, args)) === rule).length;
const answers = rule.answers ?? [rule];
const answer = answers[Math.min(earlier, answers.length - 1)];
const end = () => {
  if (answer.dieOf) {
    setInterval(() => {}, 1000);
    process.kill(process.pid, answer.dieOf);
    return;
  }
  if (answer.writes) fs.writeFileSync(argv[argv.indexOf(answer.writes.flag) + 1], answer.writes.content);
  if (answer.stderr) process.stderr.write(answer.stderr);
  if (answer.stdout !== undefined) {
    const text = typeof answer.stdout === 'string' ? answer.stdout : JSON.stringify(answer.stdout);
    process.stdout.write(text.replaceAll('__NOW__', new Date().toISOString()).replaceAll('__IN_AN_HOUR__', new Date(Date.now() + 3600000).toISOString()));
  }
  process.exit(answer.exitCode ?? 0);
};
if (answer.sleepMs) setTimeout(end, answer.sleepMs);
else end();
`;

export function createScriptedSf(rules = []) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-scripted-sf-')));
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'calls.jsonl');
  const rulesFile = path.join(root, 'rules.json');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'sf'), CLI, { mode: 0o755 });
  const setRules = (next) => fs.writeFileSync(rulesFile, JSON.stringify(next));
  setRules(rules);
  const env = (extra = {}) => ({
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SF_|SFDT_|SFDX_)/.test(k))),
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    SCRIPTED_SF_LOG: log,
    SCRIPTED_SF_RULES: rulesFile,
    NO_COLOR: '1',
    ...extra,
  });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
  const pids = () => (fs.existsSync(`${log}.pids`) ? fs.readFileSync(`${log}.pids`, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  return { root, bin, env, calls, pids, setRules, cleanup };
}

export const sfEnvelope = (result) => ({ stdout: { status: 0, result, warnings: [] } });
