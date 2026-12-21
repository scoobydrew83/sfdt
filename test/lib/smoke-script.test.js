/**
 * scripts/ops/smoke.sh reads `sf apex run test --json` and checks key classes in the org. These
 * tests run the real script against a temporary project with a fake `sf` on PATH.
 *
 * Fixtures (test/fixtures/sf-2.161.16), Salesforce CLI 2.161.16:
 * - commands.json is CAPTURED from the installed CLI: it lists `org:list:metadata` and has no
 *   `apex:list` (only `apex:list:log`).
 * - apex-run-test-*.json are TAKEN FROM THE SOURCE of the installed plugin-apex 4.4.7
 *   (lib/reporters/jsonReporter.js): each test has Outcome, FullName, Message, MethodName and
 *   ApexClass.Name, capitalised; a run with failures exits 100.
 * - org-list-metadata-apexclass.json is TAKEN FROM THE SOURCE of the installed plugin-org 7.0.20
 *   (lib/commands/org/list/metadata.js returns the Metadata API list() result, FileProperties
 *   with fullName and type).
 * No org was signed in to; every id, name and URL is a placeholder.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ops', 'smoke.sh');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');
const SF_COMMANDS = new Set(
  JSON.parse(fs.readFileSync(path.join(FIXTURES, 'commands.json'), 'utf8')).map((c) => c.id),
);

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

// The installed CLI prints a line on stderr on every call, --json included. CAPTURED from the
// installed CLI: `sf config list --json 2>stderr-update-warning.txt` (no org involved).
const UPDATE_WARNING = fs.readFileSync(path.join(FIXTURES, 'stderr-update-warning.txt'), 'utf8').trimEnd();

// Answers only real commands of the installed CLI; anything else fails like an unknown command.
const FAKE_SF = `#!/usr/bin/env bash
echo "$*" >> "$SF_LOG"
if [ -n "\${FAKE_STDERR:-}" ]; then echo "$FAKE_STDERR" >&2; fi
case "$1 $2 $3" in
  "apex run test")
    cat "$FAKE_TEST_RESULT"
    exit "$(jq -r '.status' "$FAKE_TEST_RESULT")"
    ;;
  "org list metadata")
    cat "$FAKE_METADATA_LIST"
    exit 0
    ;;
esac
echo '{"status":1,"name":"CommandNotFound","message":"command not found"}'
exit 1
`;

suite('smoke.sh reads the Salesforce CLI output', () => {
  let dir;
  let bin;

  const run = (env = {}, input = '') => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    return spawnSync('bash', [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      input,
      env: {
        ...clean,
        PATH: `${bin}:${process.env.PATH}`,
        SF_LOG: path.join(dir, 'sf.log'),
        FAKE_TEST_RESULT: path.join(FIXTURES, 'apex-run-test-pass.json'),
        FAKE_METADATA_LIST: path.join(FIXTURES, 'org-list-metadata-apexclass.json'),
        SFDT_NON_INTERACTIVE: 'true',
        SFDT_TARGET_ORG: 'target',
        SFDT_SMOKE_TESTS: 'ExampleSmokeTest',
        SFDT_CONFIG_DIR: path.join(dir, '.sfdt'),
        ...env,
      },
    });
  };
  const sfCalls = () => fs.readFileSync(path.join(dir, 'sf.log'), 'utf8').trim().split('\n');
  const writeConfig = (cfg) => {
    fs.mkdirSync(path.join(dir, '.sfdt'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.sfdt', 'config.json'), JSON.stringify(cfg));
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-smoke-'));
    bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U037: passing tests are recorded as PASS under their names', () => {
    const res = run();
    expect(res.stdout).toContain('[PASS] ExampleSmokeTest.createsRecord');
    expect(res.stdout).toContain('[PASS] ExampleSmokeTest.readsRecord');
    expect(res.stdout).toContain('SMOKE TESTS: ALL PASSED');
    expect(res.status).toBe(0);
  });

  it('U037: a failing test is recorded as FAIL with its message', () => {
    const res = run({ FAKE_TEST_RESULT: path.join(FIXTURES, 'apex-run-test-fail.json') });
    expect(res.stdout).toContain('[PASS] ExampleSmokeTest.createsRecord');
    expect(res.stdout).toContain('[FAIL] ExampleSmokeTest.readsRecord - System.AssertException: Assertion Failed');
    expect(res.status).toBe(1);
  });

  it('U038: key classes are checked with sf org list metadata, a command the installed CLI has', () => {
    writeConfig({ deployment: { keyClasses: ['ExampleService', 'MissingClass'] } });
    const res = run();
    expect(res.stdout).toContain('[PASS] Key class exists: ExampleService');
    expect(res.stdout).toContain('[FAIL] Key class missing: MissingClass');

    const listCall = sfCalls().find((l) => l.includes('--metadata-type'));
    expect(listCall).toBe('org list metadata --metadata-type ApexClass --target-org target --json');
    // Every command the script ran exists in the captured command list of the installed CLI.
    for (const call of sfCalls()) {
      const words = call.split(' ').filter((w) => !w.startsWith('-'));
      const id = words.slice(0, 3).join(':');
      expect(SF_COMMANDS.has(id), `sf ${call}`).toBe(true);
    }
  });

  it('U038: a key-class list that cannot be read fails the check instead of reporting every class missing', () => {
    writeConfig({ deployment: { keyClasses: ['ExampleService'] } });
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{"status":1,"name":"Error","message":"boom"}');
    const res = run({ FAKE_METADATA_LIST: bad, FAKE_STDERR: 'sf: a line only on stderr' });
    expect(res.stdout).not.toContain('Key class missing: ExampleService');
    expect(res.stdout).toContain('[FAIL] Key class check');
    // The list call's stderr is not thrown away: it is shown with the failure.
    expect(res.stderr).toContain('sf: a line only on stderr');
    expect(res.status).toBe(1);
  });

  it('U037: a warning sf prints on stderr does not stop the test results from being read', () => {
    const res = run({ FAKE_STDERR: UPDATE_WARNING });
    expect(res.stdout).toContain('[PASS] ExampleSmokeTest.createsRecord');
    expect(res.stdout).toContain('[PASS] ExampleSmokeTest.readsRecord');
    expect(res.stdout).not.toContain('returned no test results');
    expect(res.stdout).toContain('SMOKE TESTS: ALL PASSED');
    expect(res.status).toBe(0);
  });

  it('U037: when sf prints no result, its stderr is shown with the failure', () => {
    const empty = path.join(dir, 'empty.json');
    fs.writeFileSync(empty, '');
    const res = run({ FAKE_TEST_RESULT: empty, FAKE_STDERR: 'sf: a line only on stderr' });
    expect(res.stdout).toContain('[FAIL] Smoke test execution');
    expect(res.stdout + res.stderr).toContain('sf: a line only on stderr');
    expect(res.status).toBe(1);
  });

  it('U037: the RunLocalTests fallback reads its result when sf warns on stderr', () => {
    // No smoke classes configured, interactive: the script offers RunLocalTests and gets "y".
    const res = run({ SFDT_SMOKE_TESTS: '', SFDT_NON_INTERACTIVE: '', FAKE_STDERR: UPDATE_WARNING }, 'y\n');
    expect(sfCalls()[0]).toContain('apex run test --test-level RunLocalTests');
    expect(res.stdout).toContain('[PASS] RunLocalTests - 2 passed, 0 failed');
    expect(res.status).toBe(0);
  });
});
