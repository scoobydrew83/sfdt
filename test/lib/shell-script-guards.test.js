import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createGitRepo, gitEnv, writeApexClass } from '../helpers/git-repo.js';

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts');
const JOB_ID = '0Af000000000001AAA';
const PACKAGE_XML = '<Package><types><members>Demo</members><name>ApexClass</name></types></Package>';

const ready = spawnSync('bash', ['-c', '[ "${BASH_VERSINFO:-0}" -ge 4 ] && command -v jq'], { encoding: 'utf8' }).status === 0;

const FAKE_SF = `#!/usr/bin/env bash
echo "sf $*" >> "$CALLS"
while [ $# -gt 0 ]; do
  case "$1" in --manifest) cp "$2" "$SENT_MANIFEST" ;; esac
  ARGS="\${ARGS:-} $1"; shift
done
case "$ARGS" in
  " data query"*)
    [ -n "\${ORG_QUERY_FAILS:-}" ] && exit 1
    printf '{"status":0,"result":{"records":[{"IsSandbox":true}]}}' ;;
  " project deploy validate"*) echo "Deploy ID: ${JOB_ID}" ;;
  " project deploy report"*) echo "$REPORT" ;;
  " apex run test"*) echo "$TEST_RESULT"; exit "\${TEST_EXIT:-0}" ;;
  " code-analyzer"*)
    [ -n "\${NO_ANALYZER:-}" ] && exit 1 ;;
esac
exit 0
`;
const fakeTool = (name) => `#!/usr/bin/env bash\necho "${name} $*" >> "$CALLS"\nexit "\${${name.toUpperCase()}_EXIT:-0}"\n`;

describe.skipIf(!ready)('the shell scripts keep their workarounds', { timeout: 60_000 }, () => {
  let repo;
  let tools;
  const file = (...p) => path.join(repo.root, ...p);

  beforeEach(async () => {
    repo = await createGitRepo('sfdt-shell-guards-');
    tools = path.join(repo.root, '.git', 'fake-bin');
    fs.mkdirSync(tools);
    fs.writeFileSync(path.join(tools, 'sf'), FAKE_SF, { mode: 0o755 });
    for (const name of ['sfdt', 'gh', 'sleep']) fs.writeFileSync(path.join(tools, name), fakeTool(name), { mode: 0o755 });
    await writeApexClass(repo, 'force-app/main/default', 'Demo');
    repo.commit('start');
  });

  afterEach(() => repo.cleanup());

  const run = (args, env = {}, input = '') => {
    const clean = Object.fromEntries(Object.entries(gitEnv()).filter(([k]) => !k.startsWith('SFDT_')));
    return spawnSync('bash', args, {
      cwd: repo.root,
      encoding: 'utf8',
      input,
      timeout: 30_000,
      env: {
        ...clean,
        PATH: `${tools}:${process.env.PATH}`,
        CALLS: path.join(tools, 'calls.log'),
        SENT_MANIFEST: path.join(tools, 'sent.xml'),
        SFDT_TARGET_ORG: 'target',
        SFDT_PROJECT_ROOT: repo.root,
        ...env,
      },
    });
  };
  const script = (name, env, input) => run([path.join(SCRIPTS, name)], env, input);
  const deploy = (env, input) => script('core/deployment-assistant.sh', { SFDT_NON_INTERACTIVE: 'true', ...env }, input);
  const calls = (start = '') => {
    const log = path.join(tools, 'calls.log');
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter((l) => l.startsWith(start)) : [];
  };

  describe('deployment-assistant.sh', () => {
    const sourceDryRun = { SFDT_DEPLOY_SOURCE_DIR: 'force-app', SFDT_DRY_RUN: 'true' };
    const coverage = (codeCoverage) => JSON.stringify({ status: 0, result: { details: { runTestResult: { codeCoverage } } } });

    it('does not pass a coverage threshold too long for a number', () => {
      const res = deploy({
        ...sourceDryRun,
        SFDT_COVERAGE_THRESHOLD: '18446744073709551616',
        REPORT: coverage([{ numLocations: 10, numLocationsNotCovered: 1 }]),
      });
      expect(res.status).not.toBe(0);
      expect(res.stdout + res.stderr).toContain('is below required');
    });

    it('keeps a successful validation when the report has no coverage and nobody can answer', () => {
      const res = deploy({ ...sourceDryRun, REPORT: coverage([]) });
      expect(res.stdout).toContain('continuing with coverage unverified');
      expect(res.status, res.stderr).toBe(0);
    });

    it.each([
      ['validates', { SFDT_DRY_RUN: 'true', REPORT: '{}' }, 'validate'],
      ['deploys', {}, 'start'],
    ])('a run that only deletes %s an empty manifest', async (_name, env, verb) => {
      await repo.write('manifest/release/rl-1.0.0-package.xml', PACKAGE_XML);
      await repo.write('manifest/release/rl-1.0.0-destructiveChanges.xml', PACKAGE_XML);
      deploy({ SFDT_DESTRUCTIVE_TIMING: 'only', ...env });
      expect(calls(`sf project deploy ${verb}`)[0]).toContain('--post-destructive-changes manifest/release/rl-1.0.0-destructiveChanges.xml');
      const sent = fs.readFileSync(path.join(tools, 'sent.xml'), 'utf8');
      expect(sent).toContain('<Package');
      expect(sent).not.toContain('<members>');
    });

    it('archives below the package folder when the manifest path starts with a dot', async () => {
      await repo.write('manifest/release/core/rl-1.0.0-package.xml', PACKAGE_XML);
      const res = deploy({ SFDT_MANIFEST_LAYOUT: 'subpath', SFDT_MANIFEST_PATH: './manifest/release/core/rl-1.0.0-package.xml' });
      expect(res.status, res.stderr).toBe(0);
      expect(fs.readdirSync(file('manifest/release/deployed/core'))).toEqual(['rl-1.0.0-package.xml']);
    });

    it('neither notifies nor opens a pull request unless asked', async () => {
      repo.git('checkout', '-q', '-b', 'work');
      await repo.write('manifest/release/rl-1.0.0-package.xml', PACKAGE_XML);
      const res = deploy({});
      expect(res.status, res.stderr).toBe(0);
      expect(calls('sfdt')).toEqual([]);
      expect(calls('gh')).toEqual([]);
    });

    it('a deployment stays a success when the notification fails', async () => {
      await repo.write('manifest/release/rl-1.0.0-package.xml', PACKAGE_XML);
      const res = deploy({ SFDT_NOTIFY_SLACK: 'true', SFDT_EXIT: '1' });
      expect(calls('sfdt notify deploy-success')).toHaveLength(1);
      expect(res.status, res.stderr).toBe(0);
    });

    it('leaves a manifest for a rollback after a source folder was deployed', () => {
      deploy({ SFDT_DEPLOY_SOURCE_DIR: 'force-app' });
      expect(calls('sf project generate manifest')[0]).toMatch(/--source-dir force-app --name source-dir-\d{8}_\d{6} --output-dir manifest\/release\/deployed$/);
    });

    it('picks a manifest that still waits, not one that was deployed', async () => {
      await repo.write('manifest/release/core/rl-1.0.0-package.xml', PACKAGE_XML);
      await repo.write('manifest/release/deployed/rl-9.0.0-package.xml', PACKAGE_XML);
      await repo.write('manifest/release/deploy/rl-8.0.0-package.xml', PACKAGE_XML);
      deploy({ SFDT_MANIFEST_LAYOUT: 'subpath' });
      expect(calls('sf project deploy start')[0]).toContain('--manifest manifest/release/core/rl-1.0.0-package.xml');
    });

    it('never picks a list of deletions as the manifest', async () => {
      await repo.write('manifest/release/package.xml', PACKAGE_XML);
      await repo.write('manifest/release/z-destructiveChanges.xml', PACKAGE_XML);
      await repo.write('manifest/release/z-no-overwrite.xml', PACKAGE_XML);
      deploy({});
      expect(calls('sf project deploy start')[0]).toContain('--manifest manifest/release/package.xml');
    });

    it('offers release manifests first and leaves out deployed ones', async () => {
      await repo.write('manifest/release/a-package.xml', PACKAGE_XML);
      await repo.write('manifest/release/core/rl-1.0.0-package.xml', PACKAGE_XML);
      await repo.write('manifest/release/deployed/rl-9.0.0-package.xml', PACKAGE_XML);
      const res = deploy({ SFDT_NON_INTERACTIVE: 'false', SFDT_MANIFEST_LAYOUT: 'subpath' }, '2\n');
      const offered = [...res.stderr.matchAll(/\d\) (manifest\S+)/g)].map((m) => m[1]);
      expect(offered).toEqual(['manifest/release/core/rl-1.0.0-package.xml', 'manifest/release/a-package.xml']);
    });
  });

  it('waits between two batches of tests, because an org limits its calls', () => {
    script('core/enhanced-test-runner.sh', {
      SFDT_NON_INTERACTIVE: 'true',
      SFDT_TEST_CLASSES: 'A_Test,B_Test,C_Test',
      SFDT_LOG_DIR: file('logs'),
      TEST_RESULT: '{}',
    });
    expect(calls('sf apex run test')).toHaveLength(3);
    expect(calls('sleep')).toEqual(['sleep 1', 'sleep 1']);
  });

  it('an org name with a line break does not answer for another org', () => {
    const res = run(['-c', `source "${SCRIPTS}/lib/org-kind.sh"
      sfdt_org_is_sandbox $'prod\\nx' || true
      export ORG_QUERY_FAILS=1
      sfdt_org_is_sandbox prod && echo sandbox || echo "$SFDT_ORG_KIND"`]);
    expect(res.stdout.trim()).toBe('unknown');
  });

  describe('rollback.sh', () => {
    const rollback = (env) => script('ops/rollback.sh', { SFDT_NON_INTERACTIVE: 'true', SFDT_BACKUP_BEFORE_ROLLBACK: 'false', ...env });
    const archive = async (name, when) => {
      await repo.write(`manifest/release/deployed/${name}`, PACKAGE_XML);
      repo.git('add', '-A');
      const res = spawnSync('git', ['commit', '-qm', name], { cwd: repo.root, env: gitEnv({ GIT_COMMITTER_DATE: when, GIT_AUTHOR_DATE: when }) });
      expect(res.status).toBe(0);
    };

    it('orders manifests by the commit that archived them, not by the file time', async () => {
      await archive('rl-2.0-package.xml', '2026-01-01T00:00:00Z');
      await archive('rl-1.0-package.xml', '2026-02-01T00:00:00Z');
      fs.utimesSync(file('manifest/release/deployed/rl-1.0-package.xml'), 1, 1);
      rollback();
      expect(calls('sf project deploy start')[0]).toContain('--manifest manifest/release/deployed/rl-2.0-package.xml');
    });

    it('says on standard error that the org could not be asked', async () => {
      await archive('rl-1.0-package.xml', '2026-01-01T00:00:00Z');
      const res = rollback({ ORG_QUERY_FAILS: '1', SFDT_CONFIRM_ORG: 'target' });
      expect(res.stderr).toContain('Could not tell whether');
      expect(res.stdout).not.toContain('Could not tell whether');
    });
  });

  it('records the result of the fallback tests although sf exits with 100', () => {
    const res = script('ops/smoke.sh', {
      TEST_RESULT: '{"status":100,"result":{"summary":{"outcome":"Failed","passing":3,"failing":1}}}',
      TEST_EXIT: '100',
    }, 'y\n');
    expect(res.stdout + res.stderr).toContain('outcome: Failed, 3 passed, 1 failed');
  });

  describe('code-analyzer.sh', () => {
    it('reports a scan that did not run as skipped', () => {
      const res = script('quality/code-analyzer.sh', { NO_ANALYZER: '1' });
      expect(JSON.parse(res.stdout.split('\n').find((l) => l.startsWith('{')))).toMatchObject({ status: 'skipped', result: [] });
    });

    it('does not start Code Analyzer when its config is refused', () => {
      const reason = 'code-analyzer.yml sets "x"';
      const res = script('quality/code-analyzer.sh', { SFDT_ANALYZER_REFUSED: reason });
      expect(JSON.parse(res.stdout.split('\n').find((l) => l.startsWith('{')))).toMatchObject({ status: 'skipped', reason, result: [] });
      expect(calls('sf code-analyzer run')).toEqual([]);
    });

    it.skipIf(!fs.existsSync('/bin/bash'))('runs Code Analyzer with the bash of macOS and names the files as it needs', () => {
      const res = spawnSync('/bin/bash', [path.join(SCRIPTS, 'quality/code-analyzer.sh')], {
        cwd: repo.root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${tools}:${process.env.PATH}`, CALLS: path.join(tools, 'calls'), SFDT_PROJECT_ROOT: repo.root, SFDT_SOURCE_PATH: 'force-app', },
      });
      expect(res.stderr).not.toMatch(/unbound variable|integer expression/);
      const run = fs.readFileSync(path.join(tools, 'calls'), 'utf8').split('\n').find((l) => l.startsWith('sf code-analyzer run'));
      expect(run).toMatch(/--config-file \S+\.json --output-file \S+\.json$/);
    });

    it('does not run Code Analyzer when its config cannot be written', () => {
      fs.writeFileSync(path.join(tools, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      const res = script('quality/code-analyzer.sh', { SFDT_SOURCE_PATH: 'force-app' });
      expect(res.stdout).toContain('"status":"skipped"');
      expect(calls('sf code-analyzer run')).toHaveLength(0);
    });

    it('scans a project that has no Apex classes', () => {
      fs.mkdirSync(file('lwc-only'));
      fs.mkdirSync(file('.sfdt'), { recursive: true });
      for (const name of ['config', 'environments', 'pull-config', 'test-config']) fs.writeFileSync(file('.sfdt', `${name}.json`), '{}');
      const res = script('quality/code-analyzer.sh', { SFDT_SOURCE_PATH: 'lwc-only', SFDT_CONFIG_DIR: file('.sfdt') });
      expect(res.stderr).not.toMatch(/unbound variable|integer expression/);
      expect(calls('sf code-analyzer run')).toHaveLength(1);
    });

    it('also writes the file that was asked for', () => {
      script('quality/code-analyzer.sh', { SFDT_ANALYZER_OUTPUT_FILE: 'out.sarif' });
      expect(calls('sf code-analyzer run')[0]).toMatch(/--output-file out\.sarif .*--output-file \S+\.json$/);
    });
  });
});
