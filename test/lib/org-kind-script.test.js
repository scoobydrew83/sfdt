/**
 * Sandbox or production in the shell scripts (#130).
 *
 * scripts/lib/org-kind.sh is the one rule for the scripts; `readSandboxStatus`
 * in src/lib/org-session.js is the same rule for the CLI. These tests run both
 * against one fake `sf` on PATH and compare them, then run the two scripts that
 * decide on production (the deploy assistant and the rollback) against the same
 * answers. The answers are the fixtures of test/fixtures/sf-2.161.16 (see its
 * README): no org is involved.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HELPER = path.join(ROOT, 'scripts', 'lib', 'org-kind.sh');
const DEPLOY = path.join(ROOT, 'scripts', 'core', 'deployment-assistant.sh');
const ROLLBACK = path.join(ROOT, 'scripts', 'ops', 'rollback.sh');
const SFDT = path.join(ROOT, 'bin', 'sfdt.js');
const ORG_SESSION = pathToFileURL(path.join(ROOT, 'src', 'lib', 'org-session.js')).href;
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
const UPDATE_WARNING = fixture('stderr-update-warning.txt').trimEnd();

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

// Records every call with each argument in brackets, so an argument that was
// split or run by the shell shows. `data query` plays what the test set up.
const FAKE_SF = `#!/bin/bash
{ for a in "$@"; do printf '[%s]' "$a"; done; echo; } >> "$SF_LOG"
case "$1 $2" in
  "data query")
    if [ -n "\${FAKE_QUERY_STDERR:-}" ]; then echo "$FAKE_QUERY_STDERR" >&2; fi
    if [ -n "\${FAKE_QUERY_SLEEP:-}" ]; then exec sleep "$FAKE_QUERY_SLEEP"; fi
    # A child process that outlives this one and holds on to its standard output.
    if [ -n "\${FAKE_QUERY_CHILD_SLEEP:-}" ]; then sleep "$FAKE_QUERY_CHILD_SLEEP" & wait; fi
    if [ -n "\${FAKE_QUERY_FILE:-}" ]; then cat "$FAKE_QUERY_FILE"; fi
    exit "\${FAKE_QUERY_EXIT:-0}"
    ;;
  "org list")
    # What the local sign-in files say: the opposite of the org, to show nobody reads it.
    if [ -n "\${FAKE_ORG_LIST:-}" ]; then cat "$FAKE_ORG_LIST"; else exit 1; fi
    ;;
  "org display")
    echo '{"status":0,"result":{"username":"user@example.invalid","id":"00D000000000000AAA"}}'
    ;;
esac
exit 0
`;

const rows = (...records) => JSON.stringify({ status: 0, result: { records, totalSize: records.length, done: true }, warnings: [] });

/** An answer of one Organization row whose `totalSize` is the given text, valid JSON or not. */
const withTotalSize = (text, isSandbox = true) => `{"status":0,"result":{"records":[{"IsSandbox":${isSandbox}}],"totalSize":${text},"done":true}}`;

/** Every answer the org, or sf, can give: [label, what sf prints, exit code, kind]. */
const ANSWERS = [
  ['a sandbox or scratch org (IsSandbox true)', fixture('data-query-organization-sandbox.json'), 0, 'sandbox'],
  ['production (IsSandbox false)', fixture('data-query-organization-production.json'), 0, 'production'],
  ['an alias that is not signed in', fixture('data-query-no-org.json'), 2, 'unknown'],
  ['a failure without output', '', 1, 'unknown'],
  ['empty output with exit 0', '', 0, 'unknown'],
  ['output that is not JSON', 'IsSandbox: true', 0, 'unknown'],
  ['no rows', rows(), 0, 'unknown'],
  ['two rows', rows({ IsSandbox: true }, { IsSandbox: true }), 0, 'unknown'],
  ['a row that is not an object', rows('IsSandbox true'), 0, 'unknown'],
  ['the text "true"', rows({ IsSandbox: 'true' }), 0, 'unknown'],
  ['the number 1', rows({ IsSandbox: 1 }), 0, 'unknown'],
  ['null', rows({ IsSandbox: null }), 0, 'unknown'],
  ['no IsSandbox field', rows({ Name: 'Example' }), 0, 'unknown'],
  ['the sf org display shape', '{"status":0,"result":{"isSandbox":true}}', 0, 'unknown'],
  ['true, but the command failed', fixture('data-query-organization-sandbox.json'), 1, 'unknown'],
  // jq reads more than JSON has; JSON.parse, which the CLI uses, does not. An answer that
  // says "true" but is not plain JSON is not believed by either.
  ['"true" after a byte-order mark', `\uFEFF${fixture('data-query-organization-sandbox.json')}`, 0, 'unknown'],
  ['"true" with NaN elsewhere', withTotalSize('NaN'), 0, 'unknown'],
  ['"true" with nan elsewhere', withTotalSize('nan'), 0, 'unknown'],
  ['"true" with Infinity elsewhere', withTotalSize('Infinity'), 0, 'unknown'],
  ['"true" with -Infinity elsewhere', withTotalSize('-Infinity'), 0, 'unknown'],
  ['"true" with a number that starts with a zero', withTotalSize('01'), 0, 'unknown'],
  ['"true" with a number that starts with a plus sign', withTotalSize('+1'), 0, 'unknown'],
  ['"true" with a number that starts with a point', withTotalSize('.5'), 0, 'unknown'],
  ['"true" with a number that ends with a point', withTotalSize('1.'), 0, 'unknown'],
  ['"true" with a tab inside a string', withTotalSize('1,"warnings":["a\tb"]'), 0, 'unknown'],
  ['"true" with a NUL byte inside a string', withTotalSize('1,"warnings":["a\u0000b"]'), 0, 'unknown'],
  ['"true" with a form feed between two values', withTotalSize('1,\f"warnings":[]'), 0, 'unknown'],
  // Plain JSON that only looks odd is still believed.
  ['"true" with NaN, Infinity, brackets and quotes inside strings', withTotalSize('1,"warnings":["NaN Infinity nan \\" ] } [ { : , \\\\ \\u00e9 é"]'), 0, 'sandbox'],
  ['"true" with numbers in every form JSON has', withTotalSize('[0,-0,10,-1.5,1.5e+10,-0.5E-3,2e5]'), 0, 'sandbox'],
  ['"false" with the same numbers', withTotalSize('[0,-0,10,-1.5,1.5e+10,-0.5E-3,2e5]', false), 0, 'production'],
];

suite('scripts/lib/org-kind.sh', () => {
  let dir;
  let bin;
  let log;

  const env = (extra = {}) => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && !k.startsWith('FAKE_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    return { ...clean, PATH: `${bin}:${process.env.PATH}`, SF_LOG: log, ...extra };
  };
  const answer = (stdout, exitCode = 0) => {
    const file = path.join(dir, 'answer.json');
    fs.writeFileSync(file, stdout);
    return { FAKE_QUERY_FILE: file, FAKE_QUERY_EXIT: String(exitCode) };
  };
  /** Source the helper and ask about one org; prints kind, reason and the return code. */
  const ask = (extraEnv, { org = 'target', secs = '', script } = {}) =>
    spawnSync(
      'bash',
      [
        '-c',
        script ??
          'set -euo pipefail; source "$1"; rc=0; sfdt_org_is_sandbox "$2" ${3:+"$3"} || rc=$?; printf "%s|%s|%s\\n" "$SFDT_ORG_KIND" "$SFDT_ORG_KIND_REASON" "$rc"',
        'bash',
        HELPER,
        org,
        secs,
      ],
      { cwd: dir, encoding: 'utf8', timeout: 20000, env: env(extraEnv) },
    );
  /** The same question through the CLI's function, in a process of its own (real execa, the same fake sf). */
  const askJs = (extraEnv, { org = 'target', timeoutMs } = {}) => {
    const res = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { readSandboxStatus } = await import(process.argv[1]);
         const options = process.argv[3] ? { timeoutMs: Number(process.argv[3]) } : undefined;
         console.log(JSON.stringify(await readSandboxStatus(process.argv[2], options)));`,
        ORG_SESSION,
        org,
        timeoutMs ? String(timeoutMs) : '',
      ],
      { cwd: dir, encoding: 'utf8', timeout: 20000, env: env(extraEnv) },
    );
    return { ...res, status: JSON.parse(res.stdout || 'null') };
  };
  const sfCalls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  const queries = () => sfCalls().filter((l) => l.startsWith('[data][query]'));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-org-kind-'));
    bin = path.join(dir, 'bin');
    log = path.join(dir, 'sf.log');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it.each(ANSWERS)('I130: %s: the script rule and the CLI rule give the same answer', (_label, stdout, exitCode, kind) => {
    const sh = ask(answer(stdout, exitCode));
    expect(sh.status).toBe(0);
    const [shKind, reason, rc] = sh.stdout.trim().split('|');
    expect(shKind).toBe(kind);
    expect(rc).toBe(kind === 'sandbox' ? '0' : '1');
    // "unknown" comes with a reason on one line; a clear answer has none.
    expect(reason === '').toBe(kind !== 'unknown');

    const js = askJs(answer(stdout, exitCode)).status;
    expect(js.isSandbox).toBe(kind === 'sandbox');
    expect(js.known).toBe(kind !== 'unknown');
    expect(js.reason === null).toBe(kind !== 'unknown');
  });

  it('I130: both ask the org with the same query, and neither reads sf org display or sf org list', () => {
    ask(answer(fixture('data-query-organization-sandbox.json')));
    askJs(answer(fixture('data-query-organization-sandbox.json')));
    const expected = '[data][query][--query][SELECT IsSandbox FROM Organization LIMIT 1][--target-org][target][--json]';
    expect(sfCalls()).toEqual([expected, expected]);
  });

  it('I130: the org name is passed as one argument: a space or shell syntax in it runs nothing', () => {
    const marker = path.join(dir, 'pwned');
    const org = `my org"; touch ${marker}; echo "`;
    const res = ask(answer(fixture('data-query-organization-production.json')), { org });
    expect(res.stdout.trim()).toBe('production||1');
    expect(queries()).toEqual([`[data][query][--query][SELECT IsSandbox FROM Organization LIMIT 1][--target-org][${org}][--json]`]);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("I130: sf's own error text stays off the screen; the reason carries its message on one line", () => {
    const res = ask({ ...answer(fixture('data-query-no-org.json'), 2), FAKE_QUERY_STDERR: UPDATE_WARNING });
    expect(res.stderr).toBe('');
    const [kind, reason] = res.stdout.trim().split('|');
    expect(kind).toBe('unknown');
    expect(reason).toBe('Parsing --target-org No authorization information found for no-such-alias-placeholder. See more help with --help');
    expect(res.stdout).not.toContain('NamedOrgNotFoundError');
  });

  it('I130: an org that does not answer in time is production, in the script and in the CLI', () => {
    const started = Date.now();
    const sh = ask({ FAKE_QUERY_SLEEP: '15' }, { secs: '1' });
    expect(sh.stdout.trim()).toBe('unknown|no answer within 1 seconds|1');
    const js = askJs({ FAKE_QUERY_SLEEP: '15' }, { timeoutMs: 1000 }).status;
    expect(js).toEqual({ isSandbox: false, known: false, reason: 'no answer within 1 seconds' });
    // Both gave up long before the 15 seconds the fake sf would have taken.
    expect(Date.now() - started).toBeLessThan(12000);
  });

  // A PATH with only what the helper needs: no timeout, no gtimeout.
  const leanPath = () => {
    const lean = path.join(dir, 'lean');
    fs.mkdirSync(lean);
    for (const tool of ['jq', 'sleep', 'cat', 'tr', 'cut', 'sed', 'grep', 'mktemp', 'rm']) {
      // The program itself: a wrapper earlier on PATH would look for it on the lean PATH.
      const real = spawnSync('bash', ['-c', `PATH="/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin:$PATH" command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
      fs.symlinkSync(real, path.join(lean, tool));
    }
    fs.copyFileSync(path.join(bin, 'sf'), path.join(lean, 'sf'));
    return lean;
  };
  const leanRun = (lean, extraEnv, secs) => {
    const bash = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim();
    return spawnSync(
      bash,
      ['-c', 'set -euo pipefail; command -v timeout gtimeout && exit 9; source "$1"; rc=0; sfdt_org_is_sandbox target "$2" || rc=$?; printf "%s|%s|%s\\n" "$SFDT_ORG_KIND" "$SFDT_ORG_KIND_REASON" "$rc"', 'bash', HELPER, secs],
      { cwd: dir, encoding: 'utf8', timeout: 20000, env: { ...env(extraEnv), PATH: lean } },
    );
  };

  it('I130: the time limit holds when sf leaves a child process behind that keeps its output open', () => {
    // sf is stopped at the limit; its child sleeps on for 8 seconds with sf's standard output.
    const slow = { FAKE_QUERY_CHILD_SLEEP: '8' };
    const timed = (fn) => {
      const started = Date.now();
      const res = fn();
      return { res, ms: Date.now() - started };
    };

    const withTimeout = timed(() => ask(slow, { secs: '1' }));
    expect(withTimeout.res.stdout.trim()).toBe('unknown|no answer within 1 seconds|1');
    expect(withTimeout.ms).toBeLessThan(5000);

    const lean = leanPath();
    const watchdog = timed(() => leanRun(lean, slow, '1'));
    expect(watchdog.res.stdout.trim()).toBe('unknown|no answer within 1 seconds|1');
    expect(watchdog.ms).toBeLessThan(5000);

    const js = timed(() => askJs(slow, { timeoutMs: 1000 }));
    expect(js.res.status).toEqual({ isSandbox: false, known: false, reason: 'no answer within 1 seconds' });
    // The process itself ends too: it does not wait for the child to let go.
    expect(js.ms).toBeLessThan(5000);
  });

  it('I130: without a timeout program (a Mac without coreutils) the script still gives up in time, and still reads an answer', () => {
    const lean = leanPath();
    const run = (extraEnv, secs) => leanRun(lean, extraEnv, secs);

    const slow = run({ FAKE_QUERY_SLEEP: '15' }, '1');
    expect(slow.stdout.trim()).toBe('unknown|no answer within 1 seconds|1');
    expect(slow.stderr).toBe('');
    expect(run(answer(fixture('data-query-organization-sandbox.json')), '5').stdout.trim()).toBe('sandbox||0');
    expect(run(answer(fixture('data-query-organization-production.json')), '5').stdout.trim()).toBe('production||1');
    expect(run(answer(fixture('data-query-no-org.json'), 2), '5').stdout.trim()).toMatch(/^unknown\|Parsing --target-org No authorization/);
  });

  it('I130: without jq the org is production and the reason says so', () => {
    const lean = path.join(dir, 'nojq');
    fs.mkdirSync(lean);
    fs.copyFileSync(path.join(bin, 'sf'), path.join(lean, 'sf'));
    const bash = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim();
    const res = spawnSync(
      bash,
      ['-c', 'source "$1"; rc=0; sfdt_org_is_sandbox target || rc=$?; printf "%s|%s|%s\\n" "$SFDT_ORG_KIND" "$SFDT_ORG_KIND_REASON" "$rc"', 'bash', HELPER],
      { cwd: dir, encoding: 'utf8', env: { ...env(answer(fixture('data-query-organization-sandbox.json'))), PATH: lean } },
    );
    expect(res.stdout.trim()).toBe('unknown|jq is not installed|1');
    expect(queries()).toEqual([]);
  });

  it('I130: a script asks each org once; another org is asked for itself', () => {
    const res = ask(answer(fixture('data-query-organization-sandbox.json')), {
      script:
        'source "$1"; for org in one one two one; do if sfdt_org_is_sandbox "$org"; then printf "%s=%s " "$org" "$SFDT_ORG_KIND"; fi; done; echo',
    });
    expect(res.stdout.trim()).toBe('one=sandbox one=sandbox two=sandbox one=sandbox');
    expect(queries().map((l) => l.match(/\[--target-org\]\[(\w+)\]/)[1])).toEqual(['one', 'two']);
  });

  it('I130: no org named is production without a call to sf', () => {
    expect(ask({}, { org: '' }).stdout.trim()).toBe('unknown|no org was named|1');
    expect(sfCalls()).toEqual([]);
  });

  // ── The two scripts that decide on production read that one rule ──────────

  const PACKAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Package xmlns="http://soap.sforce.com/2006/04/metadata">
  <types><members>ExampleClass</members><name>ApexClass</name></types>
  <version>68.0</version>
</Package>
`;
  // `sf org list --json` as the local sign-in files would have it (the entry shape is
  // described in rollback-redeploy.test.js). It is set up to say the opposite of the org.
  const orgList = (kind) => {
    const entry = { alias: 'target', username: 'user@example.invalid', orgId: '00D000000000000AAA', instanceUrl: 'https://example.invalid' };
    const nonScratchOrgs = kind === 'sandbox' ? [{ ...entry, isSandbox: true }] : kind === 'plain' ? [entry] : [];
    const scratchOrgs = kind === 'scratch' ? [entry] : [];
    const file = path.join(dir, 'org-list.json');
    fs.writeFileSync(file, JSON.stringify({ status: 0, result: { other: [], sandboxes: [], nonScratchOrgs, devHubs: [], scratchOrgs }, warnings: [] }));
    return { FAKE_ORG_LIST: file };
  };
  const project = () => {
    fs.mkdirSync(path.join(dir, 'manifest', 'release', 'deployed'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest', 'release', 'rl-1.0.0-package.xml'), PACKAGE_XML);
    for (const [name, secondsAgo] of [['package-1.0.xml', 200], ['package-1.1.xml', 100]]) {
      const file = path.join(dir, 'manifest', 'release', 'deployed', name);
      fs.writeFileSync(file, PACKAGE_XML);
      const t = new Date(Date.now() - secondsAgo * 1000);
      fs.utimesSync(file, t, t);
    }
  };
  const scriptEnv = (extra) =>
    env({
      SFDT_NON_INTERACTIVE: 'true',
      SFDT_TARGET_ORG: 'target',
      SFDT_PROJECT_ROOT: dir,
      SFDT_LOG_DIR: path.join(dir, 'logs'),
      SFDT_BACKUP_BEFORE_ROLLBACK: 'false',
      ...extra,
    });
  /** The deploy assistant, non-interactive, validating only (SFDT_DRY_RUN): nothing is deployed. */
  const deploy = (extra) =>
    spawnSync('bash', [DEPLOY], { cwd: dir, encoding: 'utf8', input: '', timeout: 30000, env: scriptEnv({ SFDT_DRY_RUN: 'true', ...extra }) });
  /** The rollback, non-interactive, without --confirm-org. */
  const rollback = (extra) => spawnSync('bash', [ROLLBACK], { cwd: dir, encoding: 'utf8', input: '', timeout: 30000, env: scriptEnv(extra) });
  const redeployed = () => sfCalls().find((l) => l.startsWith('[project][deploy][start]'));

  it.each(ANSWERS)('I130: %s: the deploy script and the rollback agree', (_label, stdout, exitCode, kind) => {
    project();
    const production = kind !== 'sandbox';

    const d = deploy(answer(stdout, exitCode));
    expect(d.status).toBe(0);
    expect(d.stdout.includes('Production environment detected')).toBe(production);
    expect(d.stderr.includes('Could not tell whether target is a sandbox')).toBe(kind === 'unknown');
    expect(d.stdout).not.toContain('Could not tell');

    const r = rollback(answer(stdout, exitCode));
    expect(r.status === 0).toBe(!production);
    expect(r.stdout.includes('--confirm-org target')).toBe(production);
    expect(r.stderr.includes('Could not tell whether "target" is a sandbox')).toBe(kind === 'unknown');
    expect(r.stdout).not.toContain('Could not tell');
    if (production) expect(redeployed()).toBeUndefined();
    else expect(redeployed()).toContain('[--test-level][NoTestRun]');
  });

  it('I130: the deploy script takes a production org for production (it said "sandbox" for every org)', () => {
    project();
    const res = deploy(answer(fixture('data-query-organization-production.json')));
    expect(res.stdout).toContain('Production environment detected');
    expect(res.stdout).not.toContain('Could not tell');
  });

  it("I130: the deploy script keeps sf's errors off the screen and says it could not tell", () => {
    project();
    const res = deploy({ ...answer(fixture('data-query-no-org.json'), 2), FAKE_QUERY_STDERR: 'Error (2): NamedOrgNotFoundError' });
    expect(res.stderr).toContain(
      'Could not tell whether target is a sandbox (Parsing --target-org No authorization information found for no-such-alias-placeholder. See more help with --help). Treating it as production.',
    );
    expect(res.stdout).toContain('Production environment detected');
    expect(res.stdout + res.stderr).not.toContain('NamedOrgNotFoundError');
  });

  it('I130: the rollback asks the org, not the sign-in files: a sandbox they do not flag needs no --confirm-org', () => {
    // A sandbox signed in with an auth URL or a JWT: `sf org list` has no isSandbox for it.
    project();
    const res = rollback({ ...answer(fixture('data-query-organization-sandbox.json')), ...orgList('plain') });
    expect(res.status).toBe(0);
    expect(redeployed()).toContain('[--test-level][NoTestRun]');
    expect(sfCalls().some((l) => l.startsWith('[org][list]'))).toBe(false);
  });

  it.each(['sandbox', 'scratch'])(
    'I130: the rollback asks the org, not the sign-in files: production listed there as a %s org is still production',
    (listedAs) => {
      project();
      const res = rollback({ ...answer(fixture('data-query-organization-production.json')), ...orgList(listedAs) });
      expect(res.status).not.toBe(0);
      expect(res.stdout).toContain('"target" is a production org');
      expect(res.stdout).toContain('--confirm-org target');
      expect(redeployed()).toBeUndefined();
    },
  );

  // ── "Could not tell" is said on standard error ─────────────────────────────
  // `sfdt rollback` captures the script's standard output and shows it only when the
  // script fails, so a line written there is lost in a run that succeeds.

  it('I130: the rollback says on stderr that it could not tell, in a run that goes on to deploy', () => {
    project();
    const res = rollback({ ...answer(fixture('data-query-no-org.json'), 2), SFDT_CONFIRM_ORG: 'target' });
    expect(res.status).toBe(0);
    expect(res.stderr).toContain('Could not tell whether "target" is a sandbox (Parsing --target-org No authorization');
    expect(res.stderr).toContain('Treating it as production.');
    expect(res.stdout).not.toContain('Could not tell');
    expect(redeployed()).toContain('[--test-level][RunLocalTests]');
  });

  it('I130: sfdt rollback shows "Could not tell" when the redeploy succeeds, and keeps it out of the --json envelope', () => {
    project();
    fs.mkdirSync(path.join(dir, '.sfdt'));
    fs.mkdirSync(path.join(dir, 'home'));
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"62.0"}');
    fs.writeFileSync(path.join(dir, '.sfdt', 'config.json'), JSON.stringify({ defaultOrg: 'default-org', features: {}, deployment: { backupBeforeRollback: false } }));
    const sfdt = (...args) =>
      spawnSync(process.execPath, [SFDT, 'rollback', '--org', 'target', '--confirm-org', 'target', ...args], {
        cwd: dir,
        encoding: 'utf8',
        input: '',
        timeout: 60000,
        env: env({ ...answer(fixture('data-query-no-org.json'), 2), SFDT_NON_INTERACTIVE: 'true', HOME: path.join(dir, 'home'), NO_COLOR: '1' }),
      });

    const plain = sfdt();
    expect(plain.status).toBe(0);
    expect(plain.stderr).toContain('Could not tell whether "target" is a sandbox (Parsing --target-org No authorization');
    expect(redeployed()).toContain('[--test-level][RunLocalTests]');

    const json = sfdt('--json');
    expect(json.status).toBe(0);
    expect(json.stderr).toContain('Could not tell whether "target" is a sandbox (');
    expect(json.stdout).not.toContain('Could not tell');
    expect(JSON.parse(json.stdout).status).toBe(0);
  });

  it('I130: the deploy script says on stderr that it could not tell', () => {
    project();
    const res = deploy(answer(fixture('data-query-no-org.json'), 2));
    expect(res.stderr).toContain('Could not tell whether target is a sandbox (Parsing --target-org No authorization');
    expect(res.stdout).not.toContain('Could not tell');
    expect(res.stdout).toContain('Production environment detected');
  });

  it('I130: a confirmed production rollback runs the local tests', () => {
    project();
    const res = rollback({ ...answer(fixture('data-query-organization-production.json')), SFDT_CONFIRM_ORG: 'target' });
    expect(res.status).toBe(0);
    expect(redeployed()).toContain('[--test-level][RunLocalTests]');
  });
});
