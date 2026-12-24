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

// The installed CLI prints a line on stderr on every call, --json included. CAPTURED from the
// installed CLI: `sf config list --json 2>stderr-update-warning.txt` (no org involved).
const UPDATE_WARNING = fs.readFileSync(path.join(FIXTURES, 'stderr-update-warning.txt'), 'utf8').trimEnd();

// Like the real CLI: coverage is in the result only when --code-coverage was passed.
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
    // Both answers lack orgWideCoverage, as when the org returns no coverage.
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
