/**
 * The production paths of scripts/core/deployment-assistant.sh (#130).
 *
 * Until #130 the script took every org for a sandbox (with jq installed), so
 * everything behind `IS_PRODUCTION=true` had never run in `sfdt deploy`: the
 * warnings, the test-level menu without "Skip Tests", the production line above
 * "Are you sure?". These tests walk every path of the script for a production
 * org and for a sandbox: the three interactive flows and the non-interactive
 * full deploy, dry run and quick deploy.
 *
 * The real script runs against a temporary project with a fake `sf` on PATH.
 * The org's answer comes from the fixtures of test/fixtures/sf-2.161.16 (see its
 * README); no org is involved. The interactive flows get their answers on
 * standard input: a line for each menu and question, one character for each
 * (y/n) question (the script reads those with `read -n 1`). Without a terminal
 * bash does not print the text of a `read -p` question, so the tests do not
 * look for "Are you sure?": they show that the answer decides (y deploys, n and
 * no answer do not), and, for the non-interactive runs, that a waiting "n" is
 * never read.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'core', 'deployment-assistant.sh');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');
const JOB_ID = '0Af000000000001AAA';

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const PACKAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Package xmlns="http://soap.sforce.com/2006/04/metadata">
  <types><members>ExampleClass</members><name>ApexClass</name></types>
  <version>68.0</version>
</Package>
`;

const ORG = {
  production: ['data-query-organization-production.json', 0],
  sandbox: ['data-query-organization-sandbox.json', 0],
  // An alias the Salesforce CLI cannot ask: nobody knows what the org is.
  unknown: ['data-query-no-org.json', 2],
};

// Each call is logged with every argument in brackets. `project deploy validate` prints what
// the installed CLI prints on success; `project deploy report` plays a captured report (every
// line covered). Deploys exit with the code the test sets.
const FAKE_SF = `#!/bin/bash
{ for a in "$@"; do printf '[%s]' "$a"; done; echo; } >> "$SF_LOG"
case "$1 $2 $3" in
  "data query "*)
    cat "$FAKE_ORG_ANSWER"
    exit "\${FAKE_ORG_ANSWER_EXIT:-0}"
    ;;
  "org display "*)
    echo '{"status":0,"result":{"username":"user@example.invalid","id":"00D000000000000AAA"}}'
    ;;
  "org list "*)
    exit 1
    ;;
  "project deploy validate")
    echo "Deploy ID: ${JOB_ID}"
    echo "Successfully validated the deployment (${JOB_ID})."
    ;;
  "project deploy report")
    cat "$FAKE_REPORT"
    ;;
  "project deploy quick")
    exit "\${FAKE_QUICK_EXIT:-0}"
    ;;
  "project deploy start")
    exit "\${FAKE_START_EXIT:-0}"
    ;;
esac
exit 0
`;

suite('deployment-assistant.sh: production and sandbox on every path', () => {
  let dir;
  let bin;
  let log;

  const run = ({ org, input = '', env = {} }) => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && !k.startsWith('FAKE_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    const [answer, answerExit] = ORG[org];
    const res = spawnSync('bash', [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      input,
      // A run that waited for an answer nobody gives would end here, with status null.
      timeout: 30000,
      env: {
        ...clean,
        PATH: `${bin}:${process.env.PATH}`,
        SF_LOG: log,
        FAKE_ORG_ANSWER: path.join(FIXTURES, answer),
        FAKE_ORG_ANSWER_EXIT: String(answerExit),
        FAKE_REPORT: path.join(FIXTURES, 'project-deploy-report-validated.json'),
        ...env,
      },
    });
    // Menus and questions are written to stderr, everything else to stdout.
    return { ...res, text: `${res.stdout}\n${res.stderr}` };
  };
  const sfCalls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  const call = (prefix) => sfCalls().find((l) => l.startsWith(prefix));
  const orgQuestions = () => sfCalls().filter((l) => l.startsWith('[data][query]'));
  const archived = () => fs.existsSync(path.join(dir, 'manifest', 'release', 'deployed', 'rl-1.0.0-package.xml'));
  const count = (text, part) => text.split(part).length - 1;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-prod-paths-'));
    bin = path.join(dir, 'bin');
    log = path.join(dir, 'sf.log');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
    fs.mkdirSync(path.join(dir, 'manifest', 'release'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest', 'release', 'rl-1.0.0-package.xml'), PACKAGE_XML);
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0]\n\n- First release.\n');
    fs.writeFileSync(path.join(dir, '.gitignore'), 'bin/\nsf.log\n');
    // The script commits when it archives the manifest, so the project is a git repository
    // on main with nothing uncommitted. git runs in the temporary project and nowhere else.
    const real = fs.realpathSync(dir);
    if (!real.startsWith(fs.realpathSync(os.tmpdir()) + path.sep) || real.startsWith(ROOT)) {
      throw new Error(`refusing to run git outside a temporary project: ${real}`);
    }
    const git = (...a) => {
      const r = spawnSync('git', a, { cwd: real, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${a.join(' ')} failed: ${r.stderr}`);
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'test');
    git('config', 'commit.gpgsign', 'false');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // ── Interactive ────────────────────────────────────────────────────────────
  // Menu entry, manifest 1, "Skip tagging" (3), the org typed by hand.
  const upToOrg = (menu) => `${menu}\n1\n3\ntarget\n`;

  describe('interactive: Validate & Quick Deploy', () => {
    it('I130: production: warns, offers no "Skip Tests", refuses choice 5, names production above "Are you sure?", then promotes', () => {
      // 5 is "Skip Tests" in a sandbox; here it is no entry, so the menu asks again and gets 2.
      const res = run({ org: 'production', input: `${upToOrg(1)}5\n2\nyy` });

      expect(res.status).toBe(0);
      expect(res.stdout).toContain('WARNING: This is a PRODUCTION org!');
      expect(res.stdout).not.toContain('This is a sandbox org');
      expect(res.stdout).toContain('Production deployments require test execution');
      expect(res.stdout).toContain('For metadata-only deployments, use RunLocalTests');
      expect(res.stderr).toContain('4) RunRelevantTests');
      expect(res.text).not.toContain('Skip Tests');
      expect(res.stdout).toContain('Invalid selection. Please try again.');
      expect(res.stdout).toContain('Selected test level: RunLocalTests');
      expect(call('[project][deploy][validate]')).toContain('[--test-level][RunLocalTests]');
      // The production line stands between the target line and the question.
      expect(res.stdout).toMatch(/You are about to deploy to: target[\s\S]*THIS IS A PRODUCTION ORG![\s\S]*Deployment succeeded!/);
      expect(call('[project][deploy][quick]')).toBe(`[project][deploy][quick][--job-id][${JOB_ID}][--target-org][target]`);
      expect(call('[project][deploy][start]')).toBeUndefined();
      expect(archived()).toBe(true);
      // The org is asked once.
      expect(orgQuestions()).toHaveLength(1);
    });

    it('I130: production: "n" at "Are you sure?" deploys nothing and exits 1', () => {
      const res = run({ org: 'production', input: `${upToOrg(1)}2\nyn` });

      expect(res.status).toBe(1);
      expect(res.stdout).toContain('THIS IS A PRODUCTION ORG!');
      expect(res.stdout).toContain('Quick deploy cancelled - nothing was deployed');
      expect(call('[project][deploy][quick]')).toBeUndefined();
      expect(call('[project][deploy][start]')).toBeUndefined();
      expect(archived()).toBe(false);
    });

    it('I130: production: no answer at "Are you sure?" (input ends) deploys nothing and exits 1', () => {
      const res = run({ org: 'production', input: `${upToOrg(1)}2\ny` });

      expect(res.status).toBe(1);
      expect(call('[project][deploy][quick]')).toBeUndefined();
      expect(archived()).toBe(false);
    });

    it('I130: sandbox: says so, offers "Skip Tests" as choice 5, and a skipped-tests run goes on to a full deploy without --test-level', () => {
      // Validation without tests cannot be promoted: the script offers the full deploy.
      const res = run({ org: 'sandbox', input: `${upToOrg(1)}5\nyy` });

      expect(res.status).toBe(0);
      expect(res.stdout).toContain('This is a sandbox org');
      expect(res.text).not.toContain('PRODUCTION');
      expect(res.stdout).not.toContain('Production deployments require test execution');
      expect(res.stderr).toContain('5) Skip Tests (No Apex deployments)');
      expect(res.stdout).toContain('Selected test level: Skip Tests (No Apex deployments)');
      expect(call('[project][deploy][validate]')).toBe(
        '[project][deploy][validate][--manifest][manifest/release/rl-1.0.0-package.xml][--target-org][target]',
      );
      expect(res.stdout).toContain('Quick deploy is not available (validation ran without tests)');
      expect(call('[project][deploy][start]')).toBe(
        '[project][deploy][start][--manifest][manifest/release/rl-1.0.0-package.xml][--target-org][target]',
      );
      expect(archived()).toBe(true);
    });

    it('I130: sandbox: with a test level it validates, then promotes after "Are you sure?", without a production line', () => {
      const res = run({ org: 'sandbox', input: `${upToOrg(1)}2\nyy` });

      expect(res.status).toBe(0);
      expect(res.text).not.toContain('PRODUCTION');
      expect(call('[project][deploy][validate]')).toContain('[--test-level][RunLocalTests]');
      expect(call('[project][deploy][quick]')).toContain(`[--job-id][${JOB_ID}]`);
    });

    it('I130: an org that cannot be asked is handled as production, and the script says once that it could not tell', () => {
      const res = run({ org: 'unknown', input: `${upToOrg(1)}5\n2\nyy` });

      expect(res.status).toBe(0);
      expect(count(res.stderr, 'Could not tell whether target is a sandbox')).toBe(1);
      expect(res.stderr).toContain('Treating it as production.');
      expect(res.stdout).not.toContain('Could not tell');
      expect(res.stdout).toContain('WARNING: This is a PRODUCTION org!');
      expect(res.text).not.toContain('Skip Tests');
      expect(res.stdout).toContain('THIS IS A PRODUCTION ORG!');
      // sf's error envelope is not shown.
      expect(res.text).not.toContain('NamedOrgNotFoundError');
    });
  });

  describe('interactive: Full Deployment (No Validation)', () => {
    it('I130: production: no "Skip Tests", the production line above "Are you sure?", and "y" deploys with the chosen test level', () => {
      const res = run({ org: 'production', input: `${upToOrg(2)}2\ny` });

      expect(res.status).toBe(0);
      expect(res.stdout).toContain('WARNING: This is a PRODUCTION org!');
      expect(res.text).not.toContain('Skip Tests');
      expect(res.stdout).toContain('THIS IS A PRODUCTION ORG!');
      expect(call('[project][deploy][start]')).toBe(
        '[project][deploy][start][--manifest][manifest/release/rl-1.0.0-package.xml][--target-org][target][--test-level][RunLocalTests]',
      );
      expect(call('[project][deploy][validate]')).toBeUndefined();
      expect(archived()).toBe(true);
    });

    it('I130: production: "n" at "Are you sure?" deploys nothing and exits 1', () => {
      const res = run({ org: 'production', input: `${upToOrg(2)}2\nn` });

      expect(res.status).toBe(1);
      expect(res.stdout).toContain('THIS IS A PRODUCTION ORG!');
      expect(res.stdout).toContain('Deployment cancelled');
      expect(call('[project][deploy][start]')).toBeUndefined();
      expect(archived()).toBe(false);
    });

    it('I130: production: a capital "Y" at "Are you sure?" deploys too; any other key does not', () => {
      const yes = run({ org: 'production', input: `${upToOrg(2)}2\nY` });
      expect(yes.status).toBe(0);
      expect(call('[project][deploy][start]')).toContain('[--target-org][target][--test-level][RunLocalTests]');

      fs.rmSync(log);
      const other = run({ org: 'production', input: `${upToOrg(2)}2\nj` });
      expect(other.status).toBe(1);
      expect(call('[project][deploy][start]')).toBeUndefined();
    });

    it('I130: production: input that ends at the test level menu deploys nothing and exits 1', () => {
      const res = run({ org: 'production', input: upToOrg(2) });

      expect(res.status).toBe(1);
      expect(res.signal).toBeNull();
      expect(res.stdout).toContain('Production deployments require test execution');
      expect(call('[project][deploy][start]')).toBeUndefined();
      expect(archived()).toBe(false);
    });

    it('I130: sandbox: "Skip Tests" deploys without --test-level and without a production line', () => {
      const res = run({ org: 'sandbox', input: `${upToOrg(2)}5\ny` });

      expect(res.status).toBe(0);
      expect(res.text).not.toContain('PRODUCTION');
      expect(call('[project][deploy][start]')).toBe(
        '[project][deploy][start][--manifest][manifest/release/rl-1.0.0-package.xml][--target-org][target]',
      );
    });
  });

  describe('interactive: Quick Deploy Only (Manual Job ID)', () => {
    // Menu entry 3, the job id, the org typed by hand, then the (y/n) answer.
    it('I130: production: warns at the org, names production above "Are you sure?", and "y" promotes the job', () => {
      const res = run({ org: 'production', input: `3\n${JOB_ID}\ntarget\ny` });

      expect(res.status).toBe(0);
      expect(res.stdout).toContain('WARNING: This is a PRODUCTION org!');
      expect(res.stdout).toContain('THIS IS A PRODUCTION ORG!');
      expect(call('[project][deploy][quick]')).toBe(`[project][deploy][quick][--job-id][${JOB_ID}][--target-org][target]`);
      // This flow asks "is it production?" twice; the org is asked once.
      expect(orgQuestions()).toHaveLength(1);
    });

    it('I130: production: "n" promotes nothing and exits 1', () => {
      const res = run({ org: 'production', input: `3\n${JOB_ID}\ntarget\nn` });
      expect(res.status).toBe(1);
      expect(res.stdout).toContain('Quick deploy cancelled - nothing was deployed');
      expect(call('[project][deploy][quick]')).toBeUndefined();
    });

    it('I130: sandbox: no production line; an org that cannot be asked is told once', () => {
      const sandbox = run({ org: 'sandbox', input: `3\n${JOB_ID}\ntarget\ny` });
      expect(sandbox.status).toBe(0);
      expect(sandbox.text).not.toContain('PRODUCTION');
      expect(sandbox.stdout).toContain('This is a sandbox org');

      fs.rmSync(log);
      const unknown = run({ org: 'unknown', input: `3\n${JOB_ID}\ntarget\ny` });
      expect(unknown.status).toBe(0);
      expect(count(unknown.stderr, 'Could not tell whether target is a sandbox')).toBe(1);
      expect(unknown.stdout).toContain('THIS IS A PRODUCTION ORG!');
      expect(orgQuestions()).toHaveLength(1);
    });
  });

  // ── Non-interactive (CI, the dashboard, the MCP tools) ─────────────────────
  // Nothing may ask, and nothing may wait. Standard input holds "n" for every question
  // the interactive flows ask: a run that read one would cancel ("Are you sure?") or
  // loop on an invalid menu choice until the timeout. One that deploys read none.
  const nonInteractive = (org, env = {}) =>
    run({ org, input: 'n\n'.repeat(20), env: { SFDT_NON_INTERACTIVE: 'true', SFDT_TARGET_ORG: 'target', ...env } });
  const asksNothing = (res) => {
    expect(res.signal).toBeNull();
    expect(res.error).toBeUndefined();
    expect(res.text).not.toContain('cancelled');
    expect(res.text).not.toContain('Invalid selection');
    expect(res.text).not.toContain('Choice:');
  };

  describe('non-interactive', () => {
    it('I130: full deploy to production: says so twice, asks nothing, deploys with RunLocalTests, exits 0', () => {
      const res = nonInteractive('production');

      expect(res.status).toBe(0);
      asksNothing(res);
      expect(res.stdout).toContain('Production environment detected');
      expect(res.stdout).toContain('THIS IS A PRODUCTION ORG!');
      expect(call('[project][deploy][start]')).toBe(
        '[project][deploy][start][--manifest][manifest/release/rl-1.0.0-package.xml][--target-org][target][--test-level][RunLocalTests]',
      );
      expect(archived()).toBe(true);
      expect(orgQuestions()).toHaveLength(1);
    });

    it('I130: full deploy to a sandbox: no production line, asks nothing, same deploy', () => {
      const res = nonInteractive('sandbox');

      expect(res.status).toBe(0);
      asksNothing(res);
      expect(res.text).not.toMatch(/production/i);
      expect(call('[project][deploy][start]')).toContain('[--test-level][RunLocalTests]');
    });

    it('I130: a failed deploy to production exits with the code sf gave and archives nothing', () => {
      const res = nonInteractive('production', { FAKE_START_EXIT: '1' });

      expect(res.status).toBe(1);
      asksNothing(res);
      expect(res.stdout).toContain('THIS IS A PRODUCTION ORG!');
      expect(res.stdout).not.toContain('Deployment succeeded');
      expect(archived()).toBe(false);
    });

    it('I130: the test level a caller names is passed on unchanged for production, NoTestRun included', () => {
      // The script does not replace it: a Developer Edition org answers "not a sandbox" too
      // and takes NoTestRun. Whether the org accepts the level is the org's decision (the
      // fake sf accepts it here and refuses it below).
      const accepted = nonInteractive('production', { SFDT_TEST_LEVEL: 'NoTestRun' });
      expect(accepted.status).toBe(0);
      expect(call('[project][deploy][start]')).toContain('[--test-level][NoTestRun]');

      fs.rmSync(log);
      const refused = nonInteractive('production', { SFDT_TEST_LEVEL: 'NoTestRun', FAKE_START_EXIT: '1' });
      expect(refused.status).toBe(1);
      asksNothing(refused);
    });

    it('I130: dry run against production: validates, deploys nothing, asks nothing, and prints the first production line alone', () => {
      const res = nonInteractive('production', { SFDT_DRY_RUN: 'true' });

      expect(res.status).toBe(0);
      asksNothing(res);
      expect(res.stdout).toContain('Production environment detected');
      // The second line stands above a deploy or a quick deploy; a validation has neither.
      expect(res.text).not.toContain('THIS IS A PRODUCTION ORG!');
      expect(call('[project][deploy][validate]')).toContain('[--test-level][RunLocalTests]');
      expect(call('[project][deploy][start]')).toBeUndefined();
      expect(call('[project][deploy][quick]')).toBeUndefined();
      expect(archived()).toBe(false);
    });

    it('I130: dry run against a sandbox: the same validation, no production line', () => {
      const res = nonInteractive('sandbox', { SFDT_DRY_RUN: 'true' });

      expect(res.status).toBe(0);
      asksNothing(res);
      expect(res.text).not.toMatch(/production environment|PRODUCTION ORG/i);
      expect(call('[project][deploy][validate]')).toContain('[--test-level][RunLocalTests]');
      expect(call('[project][deploy][start]')).toBeUndefined();
    });

    it('I130: quick deploy to production: says so, asks nothing, promotes the job', () => {
      const res = nonInteractive('production', { SFDT_VALIDATION_JOB_ID: JOB_ID });

      expect(res.status).toBe(0);
      asksNothing(res);
      expect(res.stdout).toContain('Production environment detected');
      expect(res.stdout).toContain('THIS IS A PRODUCTION ORG!');
      expect(call('[project][deploy][quick]')).toBe(`[project][deploy][quick][--job-id][${JOB_ID}][--target-org][target]`);
      expect(archived()).toBe(true);
    });

    it('I130: quick deploy to a sandbox: no production line; a failed promotion exits non-zero for either', () => {
      const res = nonInteractive('sandbox', { SFDT_VALIDATION_JOB_ID: JOB_ID });
      expect(res.status).toBe(0);
      asksNothing(res);
      expect(res.text).not.toMatch(/production/i);

      for (const org of ['sandbox', 'production']) {
        const failed = nonInteractive(org, { SFDT_VALIDATION_JOB_ID: JOB_ID, FAKE_QUICK_EXIT: '1' });
        expect(failed.status).toBe(1);
        asksNothing(failed);
      }
    });

    it('I130: an org that cannot be asked: says it could not tell, treats it as production, asks nothing, still deploys', () => {
      const res = nonInteractive('unknown');

      expect(res.status).toBe(0);
      asksNothing(res);
      expect(count(res.stderr, 'Could not tell whether target is a sandbox')).toBe(1);
      expect(res.stdout).toContain('Production environment detected');
      expect(res.stdout).toContain('THIS IS A PRODUCTION ORG!');
      expect(res.text).not.toContain('NamedOrgNotFoundError');
      expect(call('[project][deploy][start]')).toContain('[--test-level][RunLocalTests]');
    });

    it('I130: a source-directory deploy does not ask whether the org is production (it never did)', () => {
      fs.mkdirSync(path.join(dir, 'force-app'));
      const res = nonInteractive('production', { SFDT_DEPLOY_SOURCE_DIR: 'force-app' });

      expect(res.status).toBe(0);
      asksNothing(res);
      expect(orgQuestions()).toEqual([]);
      expect(res.text).not.toMatch(/production/i);
      expect(call('[project][deploy][start]')).toBe('[project][deploy][start][--source-dir][force-app][--target-org][target][--test-level][RunLocalTests]');
    });
  });
});
