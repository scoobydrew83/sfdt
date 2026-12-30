/**
 * Which org a preflight runs its Apex tests in (#130, reported as #103).
 *
 * With `deployment.preflight.enforceTests`, `sfdt deploy --smart --org <alias>`
 * ran the preflight Apex tests in the project's default org: the preflight
 * script read only SFDT_DEFAULT_ORG, and the deploy command did not tell it the
 * org of the run. The script now reads SFDT_TARGET_ORG ahead of
 * SFDT_DEFAULT_ORG (docs/ENV-VARS.md) and names the org; `sfdt deploy` gives its
 * preflight the org of the deploy that follows.
 *
 * Two layers, both with a fake `sf` first on PATH and no org:
 *   - scripts/ops/preflight.sh run directly;
 *   - the real CLI (`bin/sfdt.js`) in a temporary project. In the first group
 *     the fake `sf` reports one failing test, so every run stops at the
 *     preflight: nothing is deployed, and the log of `sf` calls shows the org
 *     that was tested. In the second group the tests pass and the run goes on:
 *     the log then shows the org that was tested and the org of the deploy.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ops', 'preflight.sh');
const SFDT = path.join(ROOT, 'bin', 'sfdt.js');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const FAKE_SF = `#!/bin/bash
{ for a in "$@"; do printf '[%s]' "$a"; done; echo; } >> "$SF_LOG"
if [ "$1 $2 $3" = "apex run test" ]; then
  cat "$FAKE_TEST_RESULT"
  exit "\${FAKE_TEST_EXIT:-0}"
fi
if [ "$1 $2" = "project deploy" ] || [ "$1 $2" = "project generate" ]; then
  exit 0
fi
cat "${path.join(FIXTURES, 'data-query-no-org.json')}"
exit 2
`;

const PACKAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Package xmlns="http://soap.sforce.com/2006/04/metadata">
  <types><members>ExampleClass</members><name>ApexClass</name></types>
  <version>68.0</version>
</Package>
`;

suite('preflight: the org the Apex tests run in', () => {
  let dir;
  let bin;
  let log;

  const cleanEnv = () => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && !k.startsWith('FAKE_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    return {
      ...clean,
      PATH: `${bin}:${process.env.PATH}`,
      HOME: path.join(dir, 'home'),
      NO_COLOR: '1',
      SF_LOG: log,
      FAKE_TEST_RESULT: path.join(FIXTURES, 'apex-run-test-pass-coverage.json'),
    };
  };
  const sfCalls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);
  const testRuns = () => sfCalls().filter((l) => l.startsWith('[apex][run][test]'));
  /** The value after --target-org of the one Apex test run. */
  const testedOrg = () => {
    const runs = testRuns();
    expect(runs).toHaveLength(1);
    return /\[--target-org\]\[([^\]]*)\]/.exec(runs[0])?.[1];
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-preflight-org-'));
    bin = path.join(dir, 'bin');
    log = path.join(dir, 'sf.log');
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(dir, 'home'));
    fs.mkdirSync(path.join(dir, '.sfdt'));
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"62.0"}');
    fs.writeFileSync(
      path.join(dir, '.sfdt', 'config.json'),
      JSON.stringify({ defaultOrg: 'default-org', features: {}, deployment: { preflight: { enforceTests: true } } }),
    );
    fs.writeFileSync(path.join(dir, '.gitignore'), 'bin/\nhome/\nlogs/\nsf.log\n');
    fs.mkdirSync(path.join(dir, 'manifest', 'release'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest', 'release', 'rl-1.0.0-package.xml'), PACKAGE_XML);
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0]\n\n- First release.\n');
    // GUARD(adr: 0038): git must never commit in this repository or in a real project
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

  describe('scripts/ops/preflight.sh', () => {
    const script = (env = {}) =>
      spawnSync('bash', [SCRIPT], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 30000,
        env: { ...cleanEnv(), SFDT_PREFLIGHT_ENFORCE_TESTS: 'true', ...env },
      });
    const checks = (stdout) =>
      stdout
        .split('\n')
        .filter((l) => l.startsWith('SFDT_LOG:check:'))
        .map((l) => l.slice('SFDT_LOG:check:'.length));

    it('I130: SFDT_TARGET_ORG is the org the tests run in, ahead of SFDT_DEFAULT_ORG, and the output names it', () => {
      const res = script({ SFDT_DEFAULT_ORG: 'default-org', SFDT_TARGET_ORG: 'named-org' });

      expect(testedOrg()).toBe('named-org');
      expect(res.stdout).toContain('Checking Apex tests in named-org...');
      expect(checks(res.stdout)).toContain('All Apex tests passed:PASS:in named-org');
      expect(res.stdout).not.toContain('default-org');
      expect(res.status).toBe(0);
    });

    it('I130: without SFDT_TARGET_ORG the tests run in SFDT_DEFAULT_ORG, as before, and the output names it', () => {
      const res = script({ SFDT_DEFAULT_ORG: 'default-org' });

      expect(testedOrg()).toBe('default-org');
      expect(res.stdout).toContain('Checking Apex tests in default-org...');
      expect(checks(res.stdout)).toContain('All Apex tests passed:PASS:in default-org');
      expect(res.status).toBe(0);
    });

    it('I130: an empty SFDT_TARGET_ORG counts as not set', () => {
      script({ SFDT_DEFAULT_ORG: 'default-org', SFDT_TARGET_ORG: '' });
      expect(testedOrg()).toBe('default-org');
    });

    it('I130: SFDT_TARGET_ORG alone is enough', () => {
      const res = script({ SFDT_TARGET_ORG: 'named-org' });
      expect(testedOrg()).toBe('named-org');
      expect(res.status).toBe(0);
    });

    it('I130: with neither set no test is run and the check is a warning', () => {
      const res = script();
      expect(testRuns()).toEqual([]);
      expect(checks(res.stdout).some((c) => c.startsWith('Apex tests skipped') && c.includes(':WARN:'))).toBe(true);
    });

    it('I130: an org name with a space, a quote and a semicolon reaches sf as one argument', () => {
      const odd = 'my org"; echo x';
      const res = script({ SFDT_DEFAULT_ORG: 'default-org', SFDT_TARGET_ORG: odd });
      expect(testedOrg()).toBe(odd);
      expect(sfCalls()).toHaveLength(1);
      expect(res.status).toBe(0);
    });

    it('I130: failing tests name the org they failed in', () => {
      const res = script({
        SFDT_DEFAULT_ORG: 'default-org',
        SFDT_TARGET_ORG: 'named-org',
        FAKE_TEST_RESULT: path.join(FIXTURES, 'apex-run-test-fail.json'),
        FAKE_TEST_EXIT: '100',
      });
      expect(checks(res.stdout)).toContain('Apex tests failed:FAIL:1 test(s) failing in named-org');
      expect(res.stdout).toMatch(/PREFLIGHT: NO-GO/);
      expect(res.status).toBe(1);
    });

    it('I130: a test run that sf refuses (an alias that is not signed in) names the org it could not reach', () => {
      const res = script({
        SFDT_DEFAULT_ORG: 'default-org',
        SFDT_TARGET_ORG: 'named-org',
        FAKE_TEST_RESULT: path.join(FIXTURES, 'apex-run-test-no-org.json'),
        FAKE_TEST_EXIT: '2',
      });
      expect(checks(res.stdout).some((c) => c.startsWith('Apex tests skipped — org unreachable:WARN:named-org: '))).toBe(true);
      expect(res.stdout).toMatch(/PREFLIGHT: GO WITH CAUTION/);
      expect(res.status).toBe(0);
    });

    it('U036: in strict mode an org that cannot be reached is a NO-GO', () => {
      const res = script({
        SFDT_TARGET_ORG: 'named-org',
        SFDT_PREFLIGHT_STRICT: 'true',
        FAKE_TEST_RESULT: path.join(FIXTURES, 'apex-run-test-no-org.json'),
        FAKE_TEST_EXIT: '2',
      });
      expect(res.stdout).toMatch(/PREFLIGHT: NO-GO \(strict mode/);
      expect(res.status).toBe(1);
    });

    it('U035: the one test run of the gate, with its coverage, is in the org of the run and not in the default org', () => {
      const res = script({ SFDT_DEFAULT_ORG: 'default-org', SFDT_TARGET_ORG: 'deploy-target' });

      expect(testedOrg()).toBe('deploy-target');
      expect(testRuns()[0]).toContain('[--code-coverage]');
      expect(sfCalls().some((l) => l.includes('default-org'))).toBe(false);
      expect(checks(res.stdout)).toContain('Code coverage 82% meets threshold (75%):PASS:');
    });
  });

  describe('the CLI', () => {
    const sfdt = (args, env = {}) => {
      const res = spawnSync(process.execPath, [SFDT, ...args], {
        cwd: dir,
        encoding: 'utf8',
        input: '',
        timeout: 60000,
        env: {
          ...cleanEnv(),
          SFDT_NON_INTERACTIVE: 'true',
          FAKE_TEST_RESULT: path.join(FIXTURES, 'apex-run-test-fail.json'),
          FAKE_TEST_EXIT: '100',
          ...env,
        },
      });
      return { ...res, text: `${res.stdout}\n${res.stderr}` };
    };
    const stoppedAtPreflight = (res) => {
      expect(res.status).toBe(1);
      expect(res.text).toContain('Preflight failed');
      expect(sfCalls().filter((l) => l.startsWith('[project][deploy]'))).toEqual([]);
    };

    it('I130: deploy --smart --org <alias> runs the preflight tests in that org, not in the default org (#103)', () => {
      const res = sfdt(['deploy', '--smart', '--org', 'named-org']);

      expect(testedOrg()).toBe('named-org');
      expect(res.text).toContain('Checking Apex tests in named-org...');
      expect(res.text).toContain('1 test(s) failing in named-org');
      stoppedAtPreflight(res);
    });

    it('U035: deploy --smart --org <alias> --json runs the preflight tests in that org as well', () => {
      const res = sfdt(['deploy', '--smart', '--org', 'named-org', '--json']);

      expect(testedOrg()).toBe('named-org');
      expect(res.status).toBe(1);
      expect(JSON.parse(res.stdout).data).toMatchObject({ ok: false, org: 'named-org' });
      expect(sfCalls().filter((l) => l.startsWith('[project][deploy]'))).toEqual([]);
    });

    it('I130: deploy --smart without --org tests the default org, the org it deploys to, whatever SFDT_TARGET_ORG says', () => {
      const res = sfdt(['deploy', '--smart'], { SFDT_TARGET_ORG: 'ambient-org' });

      expect(testedOrg()).toBe('default-org');
      stoppedAtPreflight(res);
    });

    it('I130: deploy without --org tests the org of an exported SFDT_TARGET_ORG (the MCP deploy tools), which the deploy script reads too', () => {
      const res = sfdt(['deploy'], { SFDT_TARGET_ORG: 'ambient-org' });

      expect(testedOrg()).toBe('ambient-org');
      stoppedAtPreflight(res);
    });

    it('I130: deploy with no org named anywhere tests the default org', () => {
      const res = sfdt(['deploy']);

      expect(testedOrg()).toBe('default-org');
      stoppedAtPreflight(res);
    });

    it('I130: sfdt preflight tests the default org, or the org of an exported SFDT_TARGET_ORG (the dashboard)', () => {
      const plain = sfdt(['preflight']);
      expect(testedOrg()).toBe('default-org');
      expect(plain.status).toBe(1);

      fs.rmSync(log);
      const named = sfdt(['preflight'], { SFDT_TARGET_ORG: 'ambient-org' });
      expect(testedOrg()).toBe('ambient-org');
      expect(named.text).toContain('1 test(s) failing in ambient-org');
      expect(named.status).toBe(1);
    });

    it('I130: deploy --dry-run (not smart) shows the same SFDT_TARGET_ORG, or none, for the preflight and for the deploy script', () => {
      const res = sfdt(['deploy', '--org', 'named-org', '--dry-run']);

      const [preflight, deploy] = res.text.split('[dry-run] Script :').slice(1);
      expect(preflight).toContain('ops/preflight.sh');
      expect(deploy).toContain('core/deployment-assistant.sh');
      const named = (block) => /SFDT_TARGET_ORG=(\S*)/.exec(block)?.[1] ?? null;
      expect(named(preflight)).toBe(named(deploy));
      expect(sfCalls()).toEqual([]);
    });

    it('I130: deploy --smart --org <alias> --dry-run shows the preflight org without running a check', () => {
      const res = sfdt(['deploy', '--smart', '--org', 'named-org', '--dry-run', '--delta-base', 'main', '--delta-head', 'main']);

      expect(res.text).toContain('SFDT_TARGET_ORG=named-org');
      expect(testRuns()).toEqual([]);
    });
  });

  describe('the CLI: the preflight tests the org the deploy that follows goes to', () => {
    const sfdt = (args, env = {}) => {
      const res = spawnSync(process.execPath, [SFDT, ...args], {
        cwd: dir,
        encoding: 'utf8',
        input: '',
        timeout: 60000,
        env: { ...cleanEnv(), SFDT_NON_INTERACTIVE: 'true', ...env },
      });
      return { ...res, text: `${res.stdout}\n${res.stderr}` };
    };
    const orgOf = (line) => /\[--target-org\]\[([^\]]*)\]/.exec(line)?.[1];
    /** The orgs of the deploys, validations and quick deploys of the run. */
    const deployedOrgs = () =>
      sfCalls()
        .filter((l) => /^\[project\]\[deploy\]\[(start|validate|quick)\]/.test(l))
        .map(orgOf);
    /** Every org any `sf` call of the run named. */
    const orgsNamed = () => [...new Set(sfCalls().map(orgOf).filter((o) => o !== undefined))];
    const AMBIENT = { SFDT_TARGET_ORG: 'ambient-org' };
    const VALIDATE = { SFDT_DRY_RUN: 'true' };

    it.each([
      ['deploy --org sbx (a validation)', ['deploy', '--org', 'sbx'], VALIDATE],
      ['deploy --org sbx with SFDT_TARGET_ORG exported (a validation)', ['deploy', '--org', 'sbx'], { ...AMBIENT, ...VALIDATE }],
      ['deploy with SFDT_TARGET_ORG exported (a validation)', ['deploy'], { ...AMBIENT, ...VALIDATE }],
      ['deploy with no org named (a validation)', ['deploy'], VALIDATE],
      ['deploy --source-dir force-app --org sbx', ['deploy', '--source-dir', 'force-app', '--org', 'sbx'], {}],
      ['deploy --source-dir force-app --org sbx with SFDT_TARGET_ORG exported', ['deploy', '--source-dir', 'force-app', '--org', 'sbx'], AMBIENT],
      ['deploy --source-dir force-app with SFDT_TARGET_ORG exported', ['deploy', '--source-dir', 'force-app'], AMBIENT],
      ['deploy --source-dir force-app with no org named', ['deploy', '--source-dir', 'force-app'], {}],
    ])('I130: %s: the preflight tests ran in the org the run then deployed to', (_label, args, env) => {
      sfdt(args, env);

      const tested = testedOrg();
      expect(tested).toBeTruthy();
      expect(deployedOrgs().length).toBeGreaterThan(0);
      expect(deployedOrgs().every((org) => org === tested)).toBe(true);
      expect(orgsNamed()).toEqual([tested]);
    });

    it('I130: deploy --smart --org sbx with a delta: the preflight tests ran in the org the run then deployed to, whatever SFDT_TARGET_ORG says', () => {
      const real = fs.realpathSync(dir);
      if (!real.startsWith(fs.realpathSync(os.tmpdir()) + path.sep) || real.startsWith(ROOT)) {
        throw new Error(`refusing to run git outside a temporary project: ${real}`);
      }
      const layouts = path.join(real, 'force-app', 'main', 'default', 'layouts');
      fs.mkdirSync(layouts, { recursive: true });
      fs.writeFileSync(
        path.join(layouts, 'Account-Account Layout.layout-meta.xml'),
        '<?xml version="1.0" encoding="UTF-8"?>\n<Layout xmlns="http://soap.sforce.com/2006/04/metadata"></Layout>\n',
      );
      for (const a of [['add', '-A'], ['commit', '-q', '-m', 'a layout']]) {
        const r = spawnSync('git', a, { cwd: real, encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`git ${a.join(' ')} failed: ${r.stderr}`);
      }

      sfdt(['deploy', '--smart', '--org', 'sbx', '--delta-base', 'HEAD~1'], AMBIENT);

      expect(testedOrg()).toBe('sbx');
      expect(deployedOrgs()).toEqual(['sbx']);
      expect(orgsNamed()).toEqual(['sbx']);
    });

    it.each([
      ['deploy --org sbx --json', ['deploy', '--org', 'sbx', '--json'], VALIDATE],
      ['deploy --source-dir force-app --org sbx --json', ['deploy', '--source-dir', 'force-app', '--org', 'sbx', '--json'], {}],
    ])('I130: %s: the preflight and the deploy go to the same org', (_label, args, env) => {
      sfdt(args, env);

      expect(testedOrg()).toBe('sbx');
      expect(orgsNamed()).toEqual(['sbx']);
    });
  });
});
