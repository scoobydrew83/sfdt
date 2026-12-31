/**
 * The coverage gate in scripts/ops/preflight.sh reads `sf apex run test --json`. These tests run
 * the real script in a temporary git repository with a fake `sf` on PATH.
 *
 * Fixtures (test/fixtures/sf-2.161.16), Salesforce CLI 2.161.16, TAKEN FROM THE SOURCE of the
 * installed plugin-apex 4.4.7 (lib/reporters/jsonReporter.js) and apex-node 9.1.19
 * (lib/src/tests/utils.js, calculateCodeCoverage): summary.orgWideCoverage ("NN%") is set only
 * when the run asks for code coverage (`--code-coverage`). apex-run-test-pass.json is a run
 * without it, apex-run-test-pass-coverage.json a run with it. No org was signed in to.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ops', 'preflight.sh');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const UPDATE_WARNING = fs.readFileSync(path.join(FIXTURES, 'stderr-update-warning.txt'), 'utf8').trimEnd();

const FAKE_SF = `#!/usr/bin/env bash
echo "$*" >> "$SF_LOG"
if [ -n "\${FAKE_STDERR:-}" ]; then echo "$FAKE_STDERR" >&2; fi
if [ "$1 $2 $3" = "apex run test" ]; then
  case " $* " in
    *" --code-coverage "*) cat "$FAKE_WITH_COVERAGE" ;;
    *) cat "$FAKE_WITHOUT_COVERAGE" ;;
  esac
  exit 0
fi
exit 0
`;

suite('preflight.sh coverage gate', () => {
  let dir;
  let bin;

  const run = (env = {}) => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    return spawnSync('bash', [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...clean,
        PATH: `${bin}:${process.env.PATH}`,
        SF_LOG: path.join(dir, 'sf.log'),
        FAKE_WITH_COVERAGE: path.join(FIXTURES, 'apex-run-test-pass-coverage.json'),
        FAKE_WITHOUT_COVERAGE: path.join(FIXTURES, 'apex-run-test-pass.json'),
        SFDT_PREFLIGHT_ENFORCE_TESTS: 'true',
        SFDT_DEFAULT_ORG: 'target',
        SFDT_COVERAGE_THRESHOLD: '75',
        ...env,
      },
    });
  };
  const checks = (stdout) =>
    stdout
      .split('\n')
      .filter((l) => l.startsWith('SFDT_LOG:check:'))
      .map((l) => l.slice('SFDT_LOG:check:'.length));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-preflight-'));
    bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}]}');
    fs.writeFileSync(path.join(dir, '.gitignore'), 'bin/\nsf.log\n');
    const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'test');
    git('config', 'commit.gpgsign', 'false');
    git('add', '.');
    git('commit', '-q', '-m', 'init');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U034: the test run asks for coverage, and coverage above the threshold passes the gate', () => {
    const res = run();
    const call = fs.readFileSync(path.join(dir, 'sf.log'), 'utf8').trim();
    expect(call).toContain('apex run test');
    expect(call).toContain('--code-coverage');
    expect(checks(res.stdout)).toContain('Code coverage 82% meets threshold (75%):PASS:');
    expect(res.stdout).not.toMatch(/Code coverage 0%/);
    expect(res.status).toBe(0);
  });

  it('U034: a result with no coverage figure is a warning, not 0% and a failure', () => {
    const res = run({ FAKE_WITH_COVERAGE: path.join(FIXTURES, 'apex-run-test-pass.json') });
    expect(res.stdout).not.toMatch(/Code coverage 0%/);
    expect(checks(res.stdout).some((c) => c.startsWith('Code coverage') && c.includes(':FAIL:'))).toBe(false);
    expect(checks(res.stdout).some((c) => /coverage/i.test(c) && c.includes(':WARN:'))).toBe(true);
  });

  it('U034: a warning sf prints on stderr does not stop the coverage from being read', () => {
    const res = run({ FAKE_STDERR: UPDATE_WARNING });
    expect(checks(res.stdout)).toContain('All Apex tests passed:PASS:in target');
    expect(checks(res.stdout)).toContain('Code coverage 82% meets threshold (75%):PASS:');
    expect(res.stdout).toMatch(/PREFLIGHT:/);
    expect(res.status).toBe(0);
  });

  it('U036: an alias that is not signed in is "org unreachable" by the error name sf gives it', () => {
    const res = run({ FAKE_WITH_COVERAGE: path.join(FIXTURES, 'apex-run-test-no-org.json') });
    const skipped = checks(res.stdout).filter((c) => c.startsWith('Apex tests skipped — org unreachable:WARN:target: '));
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toContain('No authorization information found for no-such-org');
    expect(checks(res.stdout).some((c) => c.includes(':FAIL:'))).toBe(false);
    expect(checks(res.stdout).some((c) => /coverage/i.test(c))).toBe(false);
  });

  it.each(['NoDefaultEnvError', 'DomainNotFoundError', 'RefreshTokenAuthError'])(
    'U036: the error name %s is "org unreachable" whatever its text says',
    (name) => {
      const envelope = path.join(dir, 'error.json');
      fs.writeFileSync(envelope, JSON.stringify({ name, message: 'Etwas ist schiefgegangen.', exitCode: 1, status: 1 }));
      const res = run({ FAKE_WITH_COVERAGE: envelope });
      expect(checks(res.stdout)).toContain('Apex tests skipped — org unreachable:WARN:target: Etwas ist schiefgegangen.');
    },
  );

  it('U036: an error under another name is a failed run, also when its text says "not found"', () => {
    const envelope = path.join(dir, 'error.json');
    fs.writeFileSync(envelope, JSON.stringify({ name: 'SomeOtherError', message: 'The class ExampleTest was not found.', exitCode: 1, status: 1 }));
    const res = run({ FAKE_WITH_COVERAGE: envelope });
    expect(checks(res.stdout)).toContain('Apex test run failed:FAIL:target: The class ExampleTest was not found.');
    expect(checks(res.stdout).some((c) => c.startsWith('Apex tests skipped'))).toBe(false);
    expect(res.status).toBe(1);
  });

  it('U036: a connection that fails without an error name of its own is a failed run', () => {
    const res = run({ FAKE_WITH_COVERAGE: path.join(FIXTURES, 'apex-run-test-fetch-failed-real.json') });
    expect(checks(res.stdout)).toContain('Apex test run failed:FAIL:target: fetch failed');
    expect(res.status).toBe(1);
  });

  it('U034: output that is not JSON is a recorded failure, not a silent abort', () => {
    const garbage = path.join(dir, 'garbage.txt');
    fs.writeFileSync(garbage, 'this is not json {');
    const res = run({ FAKE_WITH_COVERAGE: garbage, FAKE_STDERR: 'sf: a line only on stderr' });
    expect(checks(res.stdout).some((c) => c.startsWith('Apex test run failed') && c.includes(':FAIL:'))).toBe(true);
    expect(res.stdout + res.stderr).toContain('sf: a line only on stderr');
    expect(res.stdout).toMatch(/PREFLIGHT: NO-GO/);
    expect(res.status).toBe(1);
  });
});
