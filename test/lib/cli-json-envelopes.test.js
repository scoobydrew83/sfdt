/**
 * The `--json` envelopes of deploy, preflight, manifest, test, pull and agent-test, end to end:
 * the real CLI and the real scripts in a temporary project, with a fake `sf` on
 * PATH. The fake answers `sf apex run test` with the scrubbed 2.161.16
 * fixtures; the job ids are placeholders. No org is involved.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, '../../bin/sfdt.js');
const FIXTURES = path.resolve(HERE, '../fixtures/sf-2.161.16');
const JOB_ID = '0Af000000000001AAA';
const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const FAKE_SF = `#!/usr/bin/env bash
echo "$*" >> "$SF_LOG"
case "$1 $2 $3" in
  "org display "*) echo '{"status":0,"result":{"username":"user@example.invalid","id":"00D000000000000AAA"}}' ;;
  "project deploy validate"|"project deploy start"|"project deploy quick")
    echo "Deploy ID: ${JOB_ID}"
    if [ -n "$SF_DEPLOY_FAILS" ]; then echo "Error: ExampleClass has a compile error"; exit 1; fi
    echo "Successfully done (${JOB_ID})."
    ;;
  "project deploy report")
    echo '{"status":0,"result":{"details":{"runTestResult":{"codeCoverage":[{"numLocations":10,"numLocationsNotCovered":1}]}}}}' ;;
  "project retrieve start")
    # The JSON shape of plugin-deploy-retrieve 3.x (retrieveResultFormatter.js):
    # exit 0 also when a component failed, which is then only a file with state Failed.
    echo "$SF_RETRIEVE_OUT"; exit "\${SF_RETRIEVE_EXIT:-0}" ;;
  "agent test run") cat "$SF_AGENT_OUT"; exit "\${SF_AGENT_EXIT:-0}" ;;
  "apex run test")
    [ -n "$SF_TEST_OUT" ] && cat "$SF_TEST_OUT"
    exit "\${SF_TEST_EXIT:-0}" ;;
esac
exit 0
`;

suite('--json envelopes of the script-backed commands', () => {
  let dir;
  let env;
  const sfLog = () => (fs.existsSync(env.SF_LOG) ? fs.readFileSync(env.SF_LOG, 'utf8') : '');
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  const sfdt = (args, extra = {}) => {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: dir, env: { ...env, ...extra }, encoding: 'utf8', input: '', timeout: 90_000,
    });
    let body;
    try {
      body = JSON.parse(r.stdout);
    } catch {
      throw new Error(`stdout is not one JSON envelope: ${r.stdout}\nstderr: ${r.stderr}`);
    }
    return { code: r.status, body };
  };

  beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-envelopes-')));
    env = {
      ...process.env,
      HOME: dir,
      PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
      SF_LOG: path.join(dir, 'sf.log'),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Example', GIT_AUTHOR_EMAIL: 'user@example.invalid',
      GIT_COMMITTER_NAME: 'Example', GIT_COMMITTER_EMAIL: 'user@example.invalid',
    };
    for (const k of Object.keys(env)) if (k.startsWith('SFDT_') || k === 'SFDX_AUTH_URL') delete env[k];
    const w = (rel, text, opts) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text, opts);
    };
    w('bin/sf', FAKE_SF, { mode: 0o755 });
    w('.gitignore', 'bin/\nsf.log\nlogs/\n.cache/\n.local/\n.sf/\n.config/\n');
    w('.sfdt/config.json', JSON.stringify({ defaultOrg: 'target', features: {} }));
    w('.sfdt/test-config.json', JSON.stringify({ testClasses: ['ExampleSmokeTest'] }));
    w('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"66.0"}');
    w('CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n- A thing.\n');
    w('manifest/release/rl-1.0.0-package.xml', '<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata"><version>66.0</version></Package>\n');
    w('force-app/main/default/classes/One.cls', 'public class One {}\n');
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'first');
    git('checkout', '-q', '-b', 'topic');
    w('force-app/main/default/classes/Two.cls', 'public class Two {}\n');
    fs.rmSync(path.join(dir, 'force-app/main/default/classes/One.cls'));
    git('add', '-A');
    git('commit', '-q', '-m', 'second');
  });
  beforeEach(() => fs.rmSync(env.SF_LOG, { force: true }));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  describe('deploy', () => {
    const manifest = 'manifest/release/rl-1.0.0-package.xml';

    it('U159: a validation returns the job id, and says nothing was deployed', () => {
      const { code, body } = sfdt(['deploy', '--skip-preflight', '--json'], { SFDT_DRY_RUN: 'true', SFDT_MANIFEST_PATH: manifest, SFDT_TARGET_ORG: 'uat' });
      expect(code).toBe(0);
      expect(body).toMatchObject({ status: 0, result: { operation: 'validate', org: 'uat', validated: true, deployed: false, jobId: JOB_ID } });
      expect(body.result.output).toContain(`Deploy ID: ${JOB_ID}`);
      expect(body.result.output).not.toContain('\u001b');
      expect(sfLog()).toMatch(/project deploy validate .*--target-org uat/);
    }, 90_000);

    it('U159: a refused validation is an error envelope that keeps the output of the run', () => {
      const { code, body } = sfdt(['deploy', '--skip-preflight', '--json'], { SFDT_DRY_RUN: 'true', SFDT_MANIFEST_PATH: manifest, SF_DEPLOY_FAILS: '1' });
      expect(code).toBe(1);
      expect(body).toMatchObject({ status: 1, data: { operation: 'validate', org: 'target' } });
      expect(body.message).toMatch(/^Validation failed/);
      expect(body.data.output).toContain('compile error');
      expect(body.result).toBeUndefined();
    }, 90_000);

    it('U159: a deploy and a quick deploy name what they did; --org is the org that receives it', () => {
      const m = path.join(dir, 'manifest/release');
      const quick = sfdt(['deploy', '--skip-preflight', '--json', '--org', 'uat'], { SFDT_VALIDATION_JOB_ID: JOB_ID, SFDT_MANIFEST_PATH: manifest });
      expect(quick.body).toMatchObject({ status: 0, result: { operation: 'quick-deploy', org: 'uat', deployed: true, jobId: JOB_ID } });
      expect(sfLog()).toMatch(/project deploy quick .*--target-org uat/);
      fs.rmSync(path.join(m, 'deployed'), { recursive: true, force: true });
      git('checkout', '-q', 'topic', '--', 'manifest');
      git('reset', '-q', '--hard', 'topic');

      const full = sfdt(['deploy', '--skip-preflight', '--json', '--org', 'uat'], { SFDT_MANIFEST_PATH: manifest, SFDT_TEST_LEVEL: 'RunLocalTests' });
      expect(full.body).toMatchObject({ status: 0, result: { operation: 'deploy', org: 'uat', deployed: true, validated: null } });
      git('reset', '-q', '--hard');
      git('clean', '-fdq');
    }, 120_000);

    it('U159: --json refuses the modes it cannot report', () => {
      const { code, body } = sfdt(['deploy', '--json', '--dry-run']);
      expect(code).toBe(1);
      expect(body.message).toContain('--dry-run');
      expect(sfLog()).toBe('');
    }, 90_000);
  });

  describe('preflight', () => {
    it('U159: returns every check with its status', () => {
      const { code, body } = sfdt(['preflight', '--json']);
      expect(code).toBe(0);
      expect(body.result.passed).toBe(true);
      expect(body.result.checks).toContainEqual({ name: 'sfdx-project.json exists', status: 'PASS', message: '' });
      expect(body.result.counts.fail).toBe(0);
      expect(body.result.counts.warn).toBe(body.warnings.length);
    }, 90_000);

    it('U159: a NO-GO is an error envelope with the checks', () => {
      const { code, body } = sfdt(['preflight', '--json', '--strict']);
      expect(code).toBe(1);
      expect(body.status).toBe(1);
      expect(body.message).toMatch(/NO-GO/);
      expect(body.data.passed).toBe(false);
      expect(body.data.checks.some((c) => c.status === 'WARN')).toBe(true);
    }, 90_000);
  });

  describe('manifest', () => {
    it('U159: returns the file and what is in it, deletions included', () => {
      const { code, body } = sfdt(['manifest', '--json']);
      expect(code).toBe(0);
      expect(body.result).toMatchObject({
        base: 'main',
        head: 'HEAD',
        manifest: 'manifest/release/preview-package.xml',
        additive: { ApexClass: ['Two'] },
        destructive: { ApexClass: ['One'] },
        destructiveManifest: null,
        ignored: [],
      });
      expect(body.result).not.toHaveProperty('unmapped');
      expect(body.warnings.join(' ')).toMatch(/--destructive/);
      expect(fs.existsSync(path.join(dir, 'manifest/release/preview-package.xml'))).toBe(true);
    }, 90_000);

    it('U011: a removed component that is not deleted is in the envelope with its reason', () => {
      git('checkout', '-q', '-b', 'parked', 'topic');
      try {
        fs.writeFileSync(path.join(dir, '.forceignore'), 'force-app/parked/**\n');
        fs.mkdirSync(path.join(dir, 'force-app/parked/classes'), { recursive: true });
        git('mv', 'force-app/main/default/classes/Two.cls', 'force-app/parked/classes/Two.cls');
        git('add', '-A');
        git('commit', '-q', '-m', 'park a class');

        const { code, body } = sfdt(['manifest', '--json', '--base', 'topic', '--name', 'parked']);

        expect(code).toBe(0);
        expect(body.result.destructive).toEqual({});
        expect(body.result.notDeleted).toEqual([
          {
            type: 'ApexClass',
            member: 'Two',
            code: 'in-source-not-deployed',
            reason: 'still in the source at force-app/parked/classes/Two.cls, which is not deployed (.forceignore or __tests__)',
            path: 'force-app/parked/classes/Two.cls',
          },
        ]);
        expect(sfdt(['manifest', '--json', '--base', 'main', '--head', 'topic', '--name', 'plain']).body.result).toMatchObject({
          destructive: { ApexClass: ['One'] },
          notDeleted: [],
        });
      } finally {
        git('checkout', '-q', '-f', 'topic');
        git('branch', '-q', '-D', 'parked');
        git('clean', '-fdq', 'manifest', 'force-app');
      }
    }, 90_000);

    it('U159: no change writes no manifest and says so; a bad ref is an error', () => {
      const none = sfdt(['manifest', '--json', '--base', 'HEAD', '--name', 'none']);
      expect(none.code).toBe(0);
      expect(none.body.result.manifest).toBeNull();
      expect(none.body.warnings).toContain('No metadata changes detected between refs.');
      const bad = sfdt(['manifest', '--json', '--base', 'no-such-ref']);
      expect(bad.code).toBe(1);
      expect(bad.body.status).toBe(1);
      expect(bad.body.message).toMatch(/git diff failed/);
    }, 90_000);
  });

  describe('test', () => {
    const run = (fixture, exit, ...args) =>
      sfdt(['test', '--json', ...args], { SF_TEST_OUT: fixture ? path.join(FIXTURES, fixture) : '', SF_TEST_EXIT: String(exit) });

    it('U167: --org is the org the tests run in, and the result has counts and coverage', () => {
      const { code, body } = run('apex-run-test-pass-coverage.json', 0, '--org', 'uat', '--class-names', 'ExampleSmokeTest');
      expect(code).toBe(0);
      expect(body.result).toMatchObject({
        org: 'uat', passed: 2, failed: 0, skipped: 0, failures: [], coverage: { testRun: 90, orgWide: 82 },
      });
      expect(sfLog()).toMatch(/apex run test --target-org uat --class-names ExampleSmokeTest/);
    }, 90_000);

    it('U167: failing tests are an error envelope with each failure', () => {
      const { code, body } = run('apex-run-test-fail.json', 100);
      expect(code).toBe(1);
      expect(body.message).toBe('1 of 2 Apex tests failed.');
      expect(body.data).toMatchObject({ org: 'target', passed: 1, failed: 1 });
      expect(body.data.failures).toEqual([
        { name: 'ExampleSmokeTest.readsRecord', message: 'System.AssertException: Assertion Failed: Expected: 1, Actual: 0' },
      ]);
    }, 90_000);

    it('U167: a run that never started, or cannot be read, is a failure that keeps the raw text', () => {
      const noOrg = run('apex-run-test-no-org.json', 2);
      expect(noOrg.code).not.toBe(0);
      expect(noOrg.body.message).toMatch(/could not be read|did not run/);
      expect(noOrg.body.data.output).toContain('No authorization information found');
      expect(noOrg.body.data.passed).toBeUndefined();

      const nothing = run('', 0);
      expect(nothing.code).toBe(1);
      expect(nothing.body.message).toMatch(/could not be read|did not run/);
    }, 120_000);

    it('U167: an older result on disk is never reported as this run', () => {
      expect(run('apex-run-test-pass-coverage.json', 0).code).toBe(0);
      const later = run('apex-run-test-no-org.json', 2);
      expect(later.body.status).not.toBe(0);
      expect(later.body.data.passed).toBeUndefined();
    }, 120_000);

    it('U167: --json refuses the runners whose result it cannot return', () => {
      for (const flag of ['--logic', '--lwc', '--dry-run']) {
        const { code, body } = sfdt(['test', '--json', flag]);
        expect(code, flag).toBe(1);
        expect(body.message).toContain(flag);
      }
      expect(sfLog()).toBe('');
    }, 120_000);
  });

  describe('pull of named metadata', () => {
    const file = (over) => ({ fullName: 'One', type: 'ApexClass', state: 'Created', filePath: path.join(dir, 'force-app/main/default/classes/One.cls'), ...over });
    const reply = (result) => JSON.stringify({ status: 0, result, warnings: [] });

    it('G07: returns the files that were written, and asks the org that was named for exactly that metadata', () => {
      const { code, body } = sfdt(
        ['pull', '--json', '--org', 'uat', '--metadata', 'ApexClass:One', '--metadata', 'Layout'],
        { SF_RETRIEVE_OUT: reply({ status: 'Succeeded', success: true, files: [file()] }) },
      );
      expect(code).toBe(0);
      expect(body.result).toEqual({
        org: 'uat',
        retrieved: 1,
        files: [{ type: 'ApexClass', fullName: 'One', state: 'Created', filePath: 'force-app/main/default/classes/One.cls' }],
      });
      expect(sfLog().trim()).toBe('project retrieve start --metadata ApexClass:One --metadata Layout --target-org uat --json');
    }, 90_000);

    it('G07: a component that failed is a failure although sf exits 0, and what was written is still listed', () => {
      const { code, body } = sfdt(['pull', '--json', '--metadata', 'ApexClass'], {
        SF_RETRIEVE_OUT: reply({ status: 'Succeeded', success: true, files: [file(), { fullName: 'Nope', type: 'ApexClass', state: 'Failed', error: 'cannot be found', problemType: 'Error' }] }),
      });
      expect(code).toBe(1);
      expect(body.status).toBe(1);
      expect(body.message).toMatch(/ApexClass Nope: cannot be found/);
      expect(body.data).toMatchObject({ org: 'target', retrieved: 1, failed: [{ type: 'ApexClass', fullName: 'Nope', error: 'cannot be found' }] });
    }, 90_000);

    it('G07: nothing retrieved, a refusal by sf and an unreadable answer are failures', () => {
      const nothing = sfdt(['pull', '--json', '--metadata', 'ApexClass'], { SF_RETRIEVE_OUT: reply({ files: [] }) });
      expect(nothing.code).toBe(1);
      expect(nothing.body.message).toMatch(/Nothing was retrieved/);
      const conflict = sfdt(['pull', '--json', '--metadata', 'ApexClass'], {
        SF_RETRIEVE_OUT: JSON.stringify({ status: 1, name: 'SourceConflictError', message: '1 conflicts detected' }), SF_RETRIEVE_EXIT: '1',
      });
      expect(conflict.code).toBe(1);
      expect(conflict.body.message).toMatch(/1 conflicts detected/);
      const garbled = sfdt(['pull', '--json', '--metadata', 'ApexClass'], { SF_RETRIEVE_OUT: 'not json' });
      expect(garbled.code).toBe(1);
      expect(garbled.body.message).toMatch(/could not be read/);
      expect(garbled.body.data.output).toBe('not json');
    }, 120_000);

    it('G15: --agent with --json returns the files of the agent', () => {
      const version = { fullName: 'Good_Agent#1', type: 'AiAgentDefinitionVersion', state: 'Created', filePath: path.join(dir, 'force-app/main/default/aiAgentDefinitionVersions/Good_Agent#1/Good_Agent#1.aiAgentDefinitionVersion-meta.xml') };
      const { code, body } = sfdt(['pull', '--json', '--org', 'uat', '--agent', 'Good_Agent'], {
        SF_RETRIEVE_OUT: reply({ status: 'Succeeded', success: true, files: [version] }),
      });
      expect(code).toBe(0);
      expect(body.result.retrieved).toBe(1);
      expect(body.result.files[0]).toMatchObject({ type: 'AiAgentDefinitionVersion', fullName: 'Good_Agent#1' });
      expect(sfLog().trim()).toBe(
        'project retrieve start --metadata AiAgentDefinition:Good_Agent --metadata AiAgentDefinitionVersion:Good_Agent#* --metadata AiAuthoringBundle:Good_Agent_[0-9]* --root-type-with-dependencies AiAgentDefinitionVersion --target-org uat --json',
      );
    }, 90_000);

    it('G15: --agent with a name that is not an agent name is an error envelope, and sf is not run', () => {
      const bad = sfdt(['pull', '--json', '--agent', 'Good Agent']);
      expect(bad.code).toBe(1);
      expect(bad.body.message).toMatch(/Not an agent name/);
      expect(sfLog()).toBe('');
    }, 90_000);

    it('G07: refuses options that do not go together, and a value that is not metadata, before sf runs', () => {
      for (const args of [
        ['--json'],
        ['--json', '--org', 'uat'],
        ['--json', '--metadata', 'ApexClass', '--manifest', 'manifest/package.xml'],
        ['--json', '--metadata', 'ApexClass', '--dry-run'],
        ['--json', '--metadata', '--ignore-conflicts'],
      ]) {
        const { code, body } = sfdt(['pull', ...args]);
        expect(code, args.join(' ')).toBe(1);
        expect(body.status).toBe(1);
      }
      expect(sfLog()).toBe('');
    }, 120_000);
  });

  describe('agent-test', () => {
    const run = (fixture, extra = {}, ...args) =>
      sfdt(['agent-test', '--json', '--spec', 'ExampleEval', ...args], { SF_AGENT_OUT: path.join(FIXTURES, fixture), ...extra });

    it('G07: a pass returns the verdict and the result of sf with its assertions', () => {
      const { code, body } = run('agent-test-run-legacy-pass.json');
      expect(code).toBe(0);
      expect(body.result).toMatchObject({ spec: 'ExampleEval', org: 'target', outcome: 'pass', passed: true });
      expect(body.result.testCases.length).toBe(body.result.passRate.total);
    }, 90_000);

    it('G07: a failed assertion is a failure although sf exits 0, and the cases say which', () => {
      for (const fixture of ['agent-test-run-legacy-assertion-failure.json', 'agent-test-run-studio-failure.json']) {
        const { code, body } = run(fixture);
        expect(code, fixture).toBe(1);
        expect(body.message).toMatch(/Pass rate/);
        expect(body.data).toMatchObject({ outcome: 'fail', passed: false });
        expect(body.data.testCases.length).toBeGreaterThan(0);
      }
    }, 90_000);

    it('G07: with --reruns the verdict of the vote and sf\'s test cases are in one envelope', () => {
      const { code, body } = run('agent-test-run-legacy-assertion-failure.json', {}, '--reruns', '1', '--scorer-threshold', 'topic_assertion=50');
      expect(code).toBe(1);
      expect(body.data).toMatchObject({ outcome: 'fail', passed: false, runs: 2, gradedRuns: 2 });
      expect(body.data.votes.length).toBeGreaterThan(0);
      expect(body.data.votes[0]).toMatchObject({ passed: 0, runs: 2 });
      expect(body.data.scorerChecks).toHaveLength(1);
      expect(body.data.testCases.length).toBeGreaterThan(0);
      expect(body.data).not.toHaveProperty('cases');
      expect(body.data).not.toHaveProperty('error');
    }, 60_000);

    it('G07: a run that did not finish, or did not start, is a failure with what sf said', () => {
      const open = run('agent-test-run-in-progress.json');
      expect(open.code).toBe(1);
      expect(open.body.data).toMatchObject({ outcome: 'unfinished', passed: false });
      expect(open.body.data.resume).toMatch(/sf agent test resume --job-id/);
      const noOrg = run('agent-test-run-no-org.json', { SF_AGENT_EXIT: '1' });
      expect(noOrg.code).not.toBe(0);
      expect(noOrg.body.data.outcome).toBe('error');
    }, 90_000);
  });
});
