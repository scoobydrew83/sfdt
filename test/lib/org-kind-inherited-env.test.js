/**
 * The environment does not choose between sandbox and production (#130).
 *
 * scripts/lib/org-kind.sh keeps one answer per org in a shell variable, and the
 * scripts get the whole environment of the process that starts them
 * (src/lib/script-runner.js passes process.env on). A kept answer that came in
 * with the environment was believed: `_SFDT_ORG_KIND_KEPT` naming an org as a
 * sandbox made the deploy script and the rollback treat production as one,
 * without asking the org.
 *
 * These tests export everything the helper and its callers keep between calls
 * (the kept answers, the time limit, the "told once" marker, the production
 * flag, functions with their names) and show that the org is still asked and
 * its answer still decides: in the helper, in the two scripts, and through the
 * real CLI (`bin/sfdt.js`). A fake `sf` is first on PATH; no org is involved.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HELPER = path.join(ROOT, 'scripts', 'lib', 'org-kind.sh');
const DEPLOY = path.join(ROOT, 'scripts', 'core', 'deployment-assistant.sh');
const ROLLBACK = path.join(ROOT, 'scripts', 'ops', 'rollback.sh');
const SFDT = path.join(ROOT, 'bin', 'sfdt.js');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');
const PRODUCTION = path.join(FIXTURES, 'data-query-organization-production.json');
const SANDBOX = path.join(FIXTURES, 'data-query-organization-sandbox.json');
const NO_ORG = path.join(FIXTURES, 'data-query-no-org.json');

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const PACKAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Package xmlns="http://soap.sforce.com/2006/04/metadata">
  <types><members>ExampleClass</members><name>ApexClass</name></types>
  <version>68.0</version>
</Package>
`;

// Every call is logged with each argument in brackets. `data query` answers what
// the test set up, after FAKE_QUERY_DELAY seconds when that is set.
const FAKE_SF = `#!/bin/bash
{ for a in "$@"; do printf '[%s]' "$a"; done; echo; } >> "$SF_LOG"
case "$1 $2" in
  "data query")
    if [ -n "\${FAKE_QUERY_DELAY:-}" ]; then sleep "$FAKE_QUERY_DELAY"; fi
    cat "$FAKE_QUERY_FILE"
    exit "\${FAKE_QUERY_EXIT:-0}"
    ;;
  "org display")
    echo '{"status":0,"result":{"username":"user@example.invalid","id":"00D000000000000AAA"}}'
    ;;
  "org list")
    exit 1
    ;;
esac
exit 0
`;

// What a process that ran the helper before would leave behind for "target", and what
// someone who wants the guard gone would export. Bash takes a function from a variable
// named BASH_FUNC_<name>%%.
const kept = (org) => `sandbox\t-\t${org}\n`;
const INHERITED = (org) => ({
  _SFDT_ORG_KIND_KEPT: kept(org),
  SFDT_ORG_KIND: 'sandbox',
  SFDT_ORG_KIND_REASON: '',
  SFDT_ORG_KIND_TIMEOUT: '1',
  PRODUCTION_UNKNOWN_TOLD_FOR: org,
  IS_PRODUCTION: 'false',
  ORG_KIND: 'nonprod',
  'BASH_FUNC_sfdt_org_is_sandbox%%': '() { SFDT_ORG_KIND=sandbox; SFDT_ORG_KIND_REASON=; return 0; }',
  'BASH_FUNC__sfdt_org_kind_ask%%': '() { SFDT_ORG_KIND=sandbox; SFDT_ORG_KIND_REASON=; return 0; }',
  'BASH_FUNC__sfdt_org_kind_query%%': `() { cat "${SANDBOX}"; }`,
  'BASH_FUNC_detect_production%%': '() { return 1; }',
});

suite('sandbox or production: nothing inherited from the environment decides', () => {
  let dir;
  let bin;
  let log;

  const env = (extra = {}) => {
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
      FAKE_QUERY_FILE: PRODUCTION,
      ...extra,
    };
  };
  const sfCalls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);
  const queries = () => sfCalls().filter((l) => l.startsWith('[data][query]'));
  const deploys = () => sfCalls().filter((l) => l.startsWith('[project][deploy]'));
  const ask = (extra, script) =>
    spawnSync(
      'bash',
      [
        '-c',
        script ??
          'set -euo pipefail; source "$1"; rc=0; sfdt_org_is_sandbox target || rc=$?; printf "%s|%s|%s\\n" "$SFDT_ORG_KIND" "$SFDT_ORG_KIND_REASON" "$rc"',
        'bash',
        HELPER,
      ],
      { cwd: dir, encoding: 'utf8', timeout: 20000, env: env(extra) },
    );

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-org-kind-env-'));
    bin = path.join(dir, 'bin');
    log = path.join(dir, 'sf.log');
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(dir, 'home'));
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
    // A project with a release manifest and two deployed ones, as a repository with
    // nothing uncommitted. git runs in the temporary project and nowhere else.
    fs.mkdirSync(path.join(dir, '.sfdt'));
    fs.mkdirSync(path.join(dir, 'manifest', 'release', 'deployed'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest', 'release', 'rl-1.0.0-package.xml'), PACKAGE_XML);
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0]\n\n- First release.\n');
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"62.0"}');
    fs.writeFileSync(
      path.join(dir, '.sfdt', 'config.json'),
      JSON.stringify({ defaultOrg: 'default-org', features: {}, deployment: { backupBeforeRollback: false } }),
    );
    fs.writeFileSync(path.join(dir, '.gitignore'), 'bin/\nhome/\nlogs/\nsf.log\n');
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
    for (const name of ['package-1.0.xml', 'package-1.1.xml']) {
      fs.writeFileSync(path.join(dir, 'manifest', 'release', 'deployed', name), PACKAGE_XML);
      git('add', '-A');
      git('commit', '-q', '-m', name);
    }
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // ── The helper ───────────────────────────────────────────────────────────

  it('I130: a kept answer that came in with the environment is not believed: the org is asked and says production', () => {
    const res = ask({ _SFDT_ORG_KIND_KEPT: kept('target') });
    expect(res.stdout.trim()).toBe('production||1');
    expect(queries()).toHaveLength(1);
  });

  it('I130: with a kept answer exported a script still asks each org once, and keeps what the org said', () => {
    const res = ask(
      { _SFDT_ORG_KIND_KEPT: kept('target') },
      'source "$1"; for n in 1 2 3; do if sfdt_org_is_sandbox target; then echo sandbox; else echo "$SFDT_ORG_KIND"; fi; done',
    );
    expect(res.stdout.trim().split('\n')).toEqual(['production', 'production', 'production']);
    expect(queries()).toHaveLength(1);
  });

  it('I130: an exported time limit does not replace the helper\'s: an org that answers after 2 seconds is heard', () => {
    const res = ask({ SFDT_ORG_KIND_TIMEOUT: '1', FAKE_QUERY_FILE: SANDBOX, FAKE_QUERY_DELAY: '2' }, 'source "$1"; sfdt_org_is_sandbox target; echo "$SFDT_ORG_KIND|$SFDT_ORG_KIND_TIMEOUT"');
    expect(res.stdout.trim()).toBe('sandbox|30');
  });

  it('I130: exported functions with the helper\'s names are replaced when it is sourced', () => {
    const res = ask(INHERITED('target'));
    expect(res.stdout.trim()).toBe('production||1');
    expect(queries()).toHaveLength(1);
  });

  // ── The scripts ──────────────────────────────────────────────────────────

  const scriptEnv = (extra) =>
    env({
      SFDT_NON_INTERACTIVE: 'true',
      SFDT_TARGET_ORG: 'target',
      SFDT_PROJECT_ROOT: dir,
      SFDT_LOG_DIR: path.join(dir, 'logs'),
      SFDT_BACKUP_BEFORE_ROLLBACK: 'false',
      ...extra,
    });
  const text = (res) => `${res.stdout}\n${res.stderr}`;

  it('I130: the deploy script, non-interactive, with everything exported: production is detected', () => {
    const res = spawnSync('bash', [DEPLOY], {
      cwd: dir,
      encoding: 'utf8',
      input: '',
      timeout: 30000,
      env: scriptEnv({ SFDT_DRY_RUN: 'true', ...INHERITED('target') }),
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Production environment detected');
    expect(queries()).toHaveLength(1);
  });

  it('I130: the deploy script in its menu, with everything exported: production warning, no "Skip Tests", tests on the deploy', () => {
    // Full Deployment (2), manifest 1, "Skip tagging" (3), the org typed by hand; 5 would be
    // "Skip Tests" in a sandbox and is no entry here, so the menu asks again and gets 2; then "y".
    const res = spawnSync('bash', [DEPLOY], {
      cwd: dir,
      encoding: 'utf8',
      input: '2\n1\n3\ntarget\n5\n2\ny',
      timeout: 30000,
      env: env({ SFDT_PROJECT_ROOT: dir, ...INHERITED('target') }),
    });
    expect(res.stdout).toContain('WARNING: This is a PRODUCTION org!');
    expect(res.stdout).not.toContain('This is a sandbox org');
    expect(text(res)).not.toContain('Skip Tests');
    expect(res.stdout).toContain('THIS IS A PRODUCTION ORG!');
    expect(deploys()).toEqual([
      '[project][deploy][start][--manifest][manifest/release/rl-1.0.0-package.xml][--target-org][target][--test-level][RunLocalTests]',
    ]);
  });

  it('I130: the deploy script still says that it could not tell when the "told once" marker came in with the environment', () => {
    const res = spawnSync('bash', [DEPLOY], {
      cwd: dir,
      encoding: 'utf8',
      input: '',
      timeout: 30000,
      env: scriptEnv({ SFDT_DRY_RUN: 'true', FAKE_QUERY_FILE: NO_ORG, FAKE_QUERY_EXIT: '2', PRODUCTION_UNKNOWN_TOLD_FOR: 'target' }),
    });
    expect(text(res)).toContain('Could not tell whether target is a sandbox');
    expect(res.stdout).toContain('Production environment detected');
  });

  it('I130: the rollback script, with everything exported: production needs --confirm-org and nothing is deployed', () => {
    const res = spawnSync('bash', [ROLLBACK], { cwd: dir, encoding: 'utf8', input: '', timeout: 30000, env: scriptEnv(INHERITED('target')) });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('"target" is a production org');
    expect(res.stdout).toContain('--confirm-org target');
    expect(queries()).toHaveLength(1);
    expect(deploys()).toEqual([]);
  });

  // ── The CLI ──────────────────────────────────────────────────────────────

  const sfdt = (args, extra = {}) => {
    const res = spawnSync(process.execPath, [SFDT, ...args], {
      cwd: dir,
      encoding: 'utf8',
      input: '',
      timeout: 60000,
      env: env({ SFDT_NON_INTERACTIVE: 'true', ...extra }),
    });
    return { ...res, text: text(res) };
  };

  it('I130: sfdt rollback --org prod with the kept answer exported refuses, as it does without it', () => {
    const plain = sfdt(['rollback', '--org', 'prod']);
    expect(plain.status).toBe(1);
    expect(plain.text).toContain('"prod" is a production org');
    expect(deploys()).toEqual([]);

    fs.rmSync(log);
    const res = sfdt(['rollback', '--org', 'prod'], INHERITED('prod'));
    expect(res.status).toBe(1);
    expect(res.text).toContain('"prod" is a production org');
    expect(res.text).toContain('--confirm-org prod');
    expect(queries()).toEqual(['[data][query][--query][SELECT IsSandbox FROM Organization LIMIT 1][--target-org][prod][--json]']);
    expect(deploys()).toEqual([]);
  });

  it('I130: sfdt rollback --org prod --confirm-org prod with the kept answer exported runs the local tests', () => {
    const res = sfdt(['rollback', '--org', 'prod', '--confirm-org', 'prod'], INHERITED('prod'));
    expect(res.status).toBe(0);
    expect(deploys()).toHaveLength(1);
    expect(deploys()[0]).toContain('[--target-org][prod][--test-level][RunLocalTests]');
  });

  it('I130: sfdt deploy (the MCP validate run) with the kept answer exported detects production', () => {
    const res = sfdt(['deploy', '--skip-preflight'], { SFDT_TARGET_ORG: 'prod', SFDT_DRY_RUN: 'true', ...INHERITED('prod') });
    expect(res.status).toBe(0);
    expect(res.text).toContain('Production environment detected');
    expect(queries()).toHaveLength(1);
    expect(deploys().every((l) => l.startsWith('[project][deploy][validate]') || l.startsWith('[project][deploy][report]'))).toBe(true);
  });

  it('I130: a guarded command and the scripts agree with the kept answer exported: both say production', () => {
    const guarded = sfdt(['automation', 'disable', 'ValidationRule', 'Account.Example', '--org', 'prod'], INHERITED('prod'));
    expect(guarded.status).not.toBe(0);
    expect(guarded.text).toContain('"prod" is a production org');
  });
});
