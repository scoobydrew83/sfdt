/**
 * `sfdt deploy --smart --ai-fix` end to end: the real CLI and the real execa, in a
 * temporary git project, with a stub `sf` and a stub AI CLI. No org and no AI
 * provider are involved: the PATH of every run holds only the stubs, node and git.
 *
 * The stub `sf` plays files: a `--json` document (the fixtures of
 * test/fixtures/sf-2.161.16), the text of a run without `--json`, and a stderr.
 * The stub AI CLI answers `--version`, writes its arguments to a log and exits.
 * What it is given is the point: sf's text is an argument of its command line,
 * and a NUL in an argument makes the call fail before the CLI runs at all.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { sfFixture } from '../helpers/sf-flags.js';

const SFDT = path.join(import.meta.dirname, '..', '..', 'bin', 'sfdt.js');

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => String.fromCharCode(from + i));
/** Every control character sfdt shows instead of passing on (docs/USAGE.md, "Control characters in what sf reports"). */
const EVERY = [...range(0x00, 0x1f), ...range(0x7f, 0x9f), '\u2028', '\u2029', ...range(0x202a, 0x202e), ...range(0x2066, 0x2069)];
const ALL = EVERY.join('');
/** How many of them a text holds raw. The line feed is the one sfdt writes itself. */
const rawCount = (text) => [...text].filter((char) => char !== '\n' && EVERY.includes(char)).length;

// What sf writes: every control character, then a screen clear, a window title and a bidirectional override.
const HOSTILE = `${ALL} \u001b[2J\u001b]0;owned\u0007 \u202egnp.exe`;
const SF_STDERR = `Warning: odd${HOSTILE}\r\nname\u0000\n`;
const SF_HUMAN = `Deploying ApexClass Odd${HOSTILE}\r\n\u001b[31mError\u001b[39m in N1FixA\u0000\n`;
// How the start of each reads once shown.
const STDERR_SHOWN = 'Warning: odd\\x00\\x01\\x02';
const HUMAN_SHOWN = 'Deploying ApexClass Odd\\x00\\x01\\x02';

const STUB_SF = `#!/usr/bin/env node
// Test stub for sf: plays files, contacts nothing.
const fs = require('fs');
const argv = process.argv.slice(2);
const play = (stream, file) => file && stream.write(fs.readFileSync(file));
if (argv[0] === 'org' && argv[1] === 'display') {
  process.stdout.write(JSON.stringify({ status: 0, result: { id: '00D000000000000AAA', username: 'user@example.invalid' } }));
} else if (argv[0] === 'data' && argv[1] === 'query') {
  // "Is it a sandbox?" (#130): the org says yes.
  process.stdout.write(JSON.stringify({ status: 0, result: { records: [{ attributes: { type: 'Organization' }, IsSandbox: true }], totalSize: 1, done: true }, warnings: [] }));
} else if (argv[0] === 'project' && argv[1] === 'deploy') {
  play(process.stderr, process.env.STUB_SF_STDERR);
  play(process.stdout, argv.includes('--json') ? process.env.STUB_SF_JSON : process.env.STUB_SF_HUMAN);
  process.exitCode = Number(process.env.STUB_SF_EXIT || 0);
} else {
  process.stderr.write('stub sf: not handled: ' + argv.join(' ') + '\\n');
  process.exitCode = 9;
}
`;

const STUB_AI = `#!/usr/bin/env node
// Test stub for the AI CLI: logs its arguments, calls nothing.
const fs = require('fs');
const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  process.stdout.write('0.0.0 (stub)\\n');
} else {
  fs.appendFileSync(process.env.STUB_AI_LOG, JSON.stringify(argv) + '\\n');
  process.stdout.write('stub answer\\n');
  process.exitCode = Number(process.env.STUB_AI_EXIT || 0);
}
`;

/** The first `name` on PATH, as an absolute path (null when there is none). */
function onPath(name) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // not in this folder
    }
  }
  return null;
}

const GIT = process.platform === 'win32' ? null : onPath('git');
const suite = GIT ? describe : describe.skip;

suite('deploy --smart --ai-fix with a stub sf and a stub AI CLI (U006)', () => {
  let root;
  let project;
  let pathWithAi;
  let pathWithoutAi;
  let aiLog;
  const files = {};

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-ai-fix-stub-')));
    const dir = (name) => {
      const made = path.join(root, name);
      fs.mkdirSync(made, { recursive: true });
      return made;
    };
    // PATH: the stubs, and a folder that holds node and git and nothing else, so
    // no sf and no AI CLI installed on this machine can ever be started.
    const tools = dir('tools');
    fs.symlinkSync(process.execPath, path.join(tools, 'node'));
    fs.symlinkSync(GIT, path.join(tools, 'git'));
    const sfBin = dir('sf-bin');
    fs.writeFileSync(path.join(sfBin, 'sf'), STUB_SF, { mode: 0o755 });
    const aiBin = dir('ai-bin');
    fs.writeFileSync(path.join(aiBin, 'claude'), STUB_AI, { mode: 0o755 });
    pathWithAi = [sfBin, aiBin, tools].join(path.delimiter);
    pathWithoutAi = [sfBin, tools].join(path.delimiter);
    aiLog = path.join(root, 'ai.log');

    const play = dir('play');
    const file = (name, content) => {
      files[name] = path.join(play, name);
      fs.writeFileSync(files[name], content);
    };
    file('stderr', SF_STDERR);
    file('human', SF_HUMAN);
    file('failed.json', sfFixture('project-deploy-start-dry-run-failed.json'));
    file('no-org.json', sfFixture('project-deploy-validate-no-org.json'));

    // A project with one class added on `feat`, so the delta main...feat is not empty.
    project = dir('project');
    const write = (name, content) => {
      fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
      fs.writeFileSync(path.join(project, name), content);
    };
    const git = (...args) => {
      const done = spawnSync(GIT, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
        cwd: project,
        env: { PATH: tools, HOME: dir('home') },
        encoding: 'utf8',
      });
      if (done.status !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr}`);
    };
    const meta = '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>\n';
    write('sfdx-project.json', JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' }));
    write('.sfdt/config.json', JSON.stringify({ defaultOrg: 'dev', features: { ai: true }, ai: { provider: 'claude' } }));
    write('.gitignore', 'logs/\n');
    write('force-app/main/default/classes/Keep.cls', 'public class Keep {}\n');
    write('force-app/main/default/classes/Keep.cls-meta.xml', meta);
    git('init', '-q');
    git('symbolic-ref', 'HEAD', 'refs/heads/main');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'feat');
    write('force-app/main/default/classes/N1FixA.cls', 'public class N1FixA {}\n');
    write('force-app/main/default/classes/N1FixA.cls-meta.xml', meta);
    git('add', '-A');
    git('commit', '-q', '-m', 'feat');
  }, 60_000);

  afterAll(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  /**
   * Run `sfdt deploy --smart --ai-fix --agent` in the project. The environment is
   * written out here: nothing of this machine's own (a token, the grant for the
   * write loop) reaches the run unless a test passes it.
   */
  function sfdt(args, env = {}) {
    fs.writeFileSync(aiLog, '');
    const done = spawnSync(
      process.execPath,
      [SFDT, 'deploy', '--smart', '--skip-preflight', '--delta-base', 'main', '--delta-head', 'feat', '--org', 'dev', '--ai-fix', '--agent', ...args],
      {
        cwd: project,
        env: {
          PATH: pathWithAi,
          HOME: path.join(root, 'home'),
          TMPDIR: os.tmpdir(),
          NO_COLOR: '1',
          SFDT_NON_INTERACTIVE: 'true',
          STUB_AI_LOG: aiLog,
          STUB_SF_STDERR: files.stderr,
          STUB_SF_HUMAN: files.human,
          ...env,
        },
        timeout: 100_000,
        maxBuffer: 1 << 26,
      },
    );
    const stdout = done.stdout.toString('utf8');
    const stderr = done.stderr.toString('utf8');
    // The same count on the bytes, whatever the decoding: C0 but the line feed, and DEL.
    const rawBytes = [...done.stdout, ...done.stderr].filter((byte) => (byte < 0x20 && byte !== 0x0a) || byte === 0x7f).length;
    const aiCalls = fs
      .readFileSync(aiLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    return { status: done.status, stdout, stderr, raw: rawCount(stdout) + rawCount(stderr) + rawBytes, aiCalls };
  }

  /** The prompt of one AI CLI call: the argument after `-p`. */
  const promptOf = (argv) => argv[argv.indexOf('-p') + 1];
  /** Nothing the AI CLI was started with holds a control character (a prompt has its line feeds). */
  const expectCleanCalls = (aiCalls) => {
    for (const argv of aiCalls) for (const arg of argv) expect(rawCount(arg), JSON.stringify(arg).slice(0, 300)).toBe(0);
  };
  const failed = { STUB_SF_JSON: 'failed.json', STUB_SF_EXIT: '1' };
  const withFile = (env) => ({ ...env, STUB_SF_JSON: files[env.STUB_SF_JSON] });

  it(
    "U006: a failed validation with every control character in sf's stderr reaches the AI CLI cleaned, and none is printed raw",
    () => {
      const run = sfdt(['--dry-run'], withFile(failed));

      expect(run.stderr).not.toMatch(/null bytes|Deployment failed/);
      expect(run.aiCalls).toHaveLength(1);
      expectCleanCalls(run.aiCalls);
      const prompt = promptOf(run.aiCalls[0]);
      expect(prompt).toContain('ApexClass N1FixA: Variable does not exist: missingValue (line 3:16)');
      expect(prompt).toContain(STDERR_SHOWN);
      expect(prompt).toContain('\\x1b[2J\\x1b]0;owned\\x07 \\u202egnp.exe');
      expect(run.stdout).toContain('AI Deploy-Error Analysis');
      expect(run.stderr).toContain(STDERR_SHOWN);
      expect(run.raw).toBe(0);
      expect(run.status).toBe(1);
    },
    120_000,
  );

  it(
    "U006: a failed real deploy with every control character in sf's output and stderr reaches the AI CLI cleaned, and none is printed raw",
    () => {
      const run = sfdt([], { STUB_SF_EXIT: '1' });

      expect(run.stderr).not.toMatch(/null bytes|Deployment failed/);
      expect(run.aiCalls).toHaveLength(1);
      expectCleanCalls(run.aiCalls);
      const prompt = promptOf(run.aiCalls[0]);
      expect(prompt).toContain(HUMAN_SHOWN);
      expect(prompt).toContain(STDERR_SHOWN);
      expect(prompt).toContain('Error in N1FixA\\x00');
      // sf's own output, printed after it was captured, is the same cleaned text.
      expect(run.stdout).toContain(HUMAN_SHOWN);
      expect(run.raw).toBe(0);
      expect(run.status).toBe(1);
    },
    120_000,
  );

  it(
    'U006: the write loop (SFDT_ALLOW_AI_WRITE=1) gives the AI CLI the failure and each re-validation cleaned, and none is printed raw',
    () => {
      const run = sfdt(['--dry-run', '--max-turns', '2'], { ...withFile(failed), SFDT_ALLOW_AI_WRITE: '1' });

      expect(run.stderr).not.toMatch(/null bytes|Deployment failed/);
      expect(run.aiCalls).toHaveLength(2);
      expectCleanCalls(run.aiCalls);
      // The write loop's own tools, so this was the loop and not the explanation.
      expect(run.aiCalls[0].join(' ')).toContain('Edit');
      // Turn 1 reads the failed validation; turn 2 reads what the re-validation (sf without --json) printed.
      expect(promptOf(run.aiCalls[0])).toContain(STDERR_SHOWN);
      expect(promptOf(run.aiCalls[1])).toContain(HUMAN_SHOWN);
      expect(run.stdout).toContain('AI agent could not fix the errors within 2 turn(s)');
      expect(run.raw).toBe(0);
      expect(run.status).toBe(1);
    },
    120_000,
  );

  it(
    "U006: with --json the run is one document with the outcome in data and the deploy's own exit code (2 for an unknown org)",
    () => {
      const noOrg = { STUB_SF_JSON: files['no-org.json'], STUB_SF_EXIT: '2' };
      const human = sfdt(['--dry-run', '--prod'], noOrg);
      const json = sfdt(['--dry-run', '--prod', '--json'], noOrg);

      expect(human.status).toBe(2);
      expect(json.status).toBe(2);
      const envelope = JSON.parse(json.stdout);
      expect(envelope).toMatchObject({ status: 2, exitCode: 2, name: 'Error', warnings: [] });
      expect(envelope.message).toContain('No authorization information found');
      expect(envelope.data).toMatchObject({ ok: false, validation: true, org: 'dev', failure: envelope.message });
      expect(envelope.data.details.actions).toHaveLength(1);
      for (const run of [human, json]) {
        expect(run.aiCalls).toHaveLength(1);
        expectCleanCalls(run.aiCalls);
        expect(promptOf(run.aiCalls[0])).toContain(STDERR_SHOWN);
        expect(run.raw).toBe(0);
      }
    },
    120_000,
  );

  it(
    'U006: an AI CLI that exits 1, or is not installed, leaves the deploy its result and its exit code',
    () => {
      const exitsOne = sfdt(['--dry-run'], { ...withFile(failed), STUB_AI_EXIT: '1' });
      expect(exitsOne.aiCalls).toHaveLength(1);
      expectCleanCalls(exitsOne.aiCalls);
      expect(exitsOne.stderr).toContain('Component failures [2]:');
      expect(exitsOne.stderr).not.toMatch(/null bytes|Deployment failed/);
      expect(exitsOne.raw).toBe(0);
      expect(exitsOne.status).toBe(1);

      const exitsOneJson = sfdt(['--dry-run', '--json'], { ...withFile(failed), STUB_AI_EXIT: '1' });
      const envelope = JSON.parse(exitsOneJson.stdout);
      expect(envelope).toMatchObject({ status: 1, name: 'Error' });
      expect(envelope.data.details.componentFailures).toHaveLength(2);
      expect(exitsOneJson.raw).toBe(0);
      expect(exitsOneJson.status).toBe(1);

      // No AI CLI on PATH: the explanation is skipped, and so is the AI call of each turn of the
      // write loop (the turn still re-validates).
      for (const env of [{}, { SFDT_ALLOW_AI_WRITE: '1' }]) {
        const missing = sfdt(['--dry-run', '--max-turns', '1'], { ...withFile(failed), ...env, PATH: pathWithoutAi });
        expect(missing.aiCalls).toHaveLength(0);
        expect(missing.stderr).toContain('Component failures [2]:');
        expect(missing.stderr).not.toMatch(/null bytes|Deployment failed/);
        expect(missing.raw).toBe(0);
        expect(missing.status).toBe(1);
      }
    },
    240_000,
  );

  it(
    "U006: an AI step that throws (a NUL in the project's own prompt) is one short line; the deploy keeps its exit code, and with --json its data plus a warning",
    () => {
      // The one text of the prompt sf does not supply: the project's prompt file, honoured
      // only with SFDT_ALLOW_UNSAFE_CONFIG=1. execa refuses the NUL in it.
      const prompts = path.join(project, '.sfdt', 'prompts.json');
      fs.writeFileSync(prompts, JSON.stringify({ 'deploy-error': 'Explain this failure.\u0000\u001b[2J SECOND-PART-OF-THE-PROMPT' }));
      const env = { STUB_SF_JSON: files['no-org.json'], STUB_SF_EXIT: '2', SFDT_ALLOW_UNSAFE_CONFIG: '1' };
      let human;
      let json;
      try {
        human = sfdt(['--dry-run', '--prod'], env);
        json = sfdt(['--dry-run', '--prod', '--json'], env);
      } finally {
        fs.rmSync(prompts, { force: true });
      }
      const LINE = 'The AI step of --ai-fix failed (TypeError: Arguments cannot contain null bytes ("\\0")); the deploy result is unchanged.';

      for (const run of [human, json]) {
        expect(run.aiCalls).toHaveLength(0);
        expect(run.status).toBe(2);
        expect(run.raw).toBe(0);
        expect(`${run.stdout}${run.stderr}`).not.toMatch(/Deployment failed|SECOND-PART-OF-THE-PROMPT|DEPLOYMENT OUTPUT/);
      }
      expect(human.stdout.split('\n').filter((line) => line.includes('AI step'))).toEqual([`  ${LINE}`]);
      const envelope = JSON.parse(json.stdout);
      expect(envelope).toMatchObject({ status: 2, exitCode: 2, name: 'Error', warnings: [LINE] });
      expect(envelope.message).toContain('No authorization information found');
      expect(envelope.data).toMatchObject({ ok: false, validation: true, failure: envelope.message });
      expect(json.stderr.split('\n').filter((line) => line.includes('AI step'))).toEqual([`  ${LINE}`]);
    },
    240_000,
  );
});
