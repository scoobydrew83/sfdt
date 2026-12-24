/**
 * `sfdt rollback` redeploys the previous manifest; it does not restore earlier
 * content. These tests run the real scripts/ops/rollback.sh against a temporary
 * project with a fake `sf` on PATH, and read the user-facing files for wording.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ops', 'rollback.sh');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const PACKAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Package xmlns="http://soap.sforce.com/2006/04/metadata">
  <types><members>ExampleClass</members><name>ApexClass</name></types>
  <version>68.0</version>
</Package>
`;

// Sandbox or production is the org's own answer (#130): `sf data query` for
// Organization.IsSandbox, played from the fixtures of test/fixtures/sf-2.161.16 (see its
// README). A scratch org answers true like a sandbox. The fake `sf org list` below still
// answers as the local sign-in files would, but the script no longer reads it.
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');
const ORG_ANSWERS = {
  sandbox: ['data-query-organization-sandbox.json', 0],
  scratch: ['data-query-organization-sandbox.json', 0],
  production: ['data-query-organization-production.json', 0],
  // An alias that is not signed in.
  empty: ['data-query-no-org.json', 2],
};

// Fixture for `sf org list --json` (Salesforce CLI 2.161.16).
// CAPTURED from the installed CLI with no org signed in: the envelope
// (status, result with the five arrays other/sandboxes/nonScratchOrgs/devHubs/scratchOrgs,
// warnings). TAKEN FROM THE TYPE DEFINITIONS of the installed plugin-org
// (lib/shared/orgTypes.d.ts) and core (AuthFields): the per-org field names, and that
// only the auth fields carry isSandbox (sf org display does not return it). Every value
// is a placeholder; no org was signed in to. connectedStatus is left out because the
// script runs the list with --skip-connection-status, which omits it.
const orgEntry = (extra) => ({
  username: 'user@example.invalid',
  orgId: '00D000000000000AAA',
  accessToken: '<redacted>',
  instanceUrl: 'https://example.invalid',
  clientId: 'PlatformCLI',
  isDefaultUsername: false,
  isDefaultDevHubUsername: false,
  ...extra,
});
const listEnvelope = ({ nonScratchOrgs = [], scratchOrgs = [] }) => ({
  status: 0,
  result: {
    other: nonScratchOrgs.filter((o) => !o.isSandbox && !o.isDevHub),
    sandboxes: nonScratchOrgs.filter((o) => o.isSandbox),
    nonScratchOrgs,
    devHubs: nonScratchOrgs.filter((o) => o.isDevHub),
    scratchOrgs,
  },
  warnings: [],
});
const ORG_LISTS = {
  sandbox: listEnvelope({
    nonScratchOrgs: [
      orgEntry({ alias: 'other', isDevHub: true }),
      orgEntry({ alias: 'target', username: 'user@example.invalid.sbx', isSandbox: true, instanceUrl: 'https://example--sbx.invalid' }),
    ],
  }),
  production: listEnvelope({
    nonScratchOrgs: [orgEntry({ alias: 'target' }), orgEntry({ alias: 'devhub', isDevHub: true })],
  }),
  scratch: listEnvelope({
    nonScratchOrgs: [orgEntry({ alias: 'hub', isDevHub: true })],
    scratchOrgs: [
      orgEntry({
        alias: 'target',
        username: 'test-abc@example.invalid',
        devHubUsername: 'user@example.invalid',
        expirationDate: '2099-01-01',
        createdBy: 'user@example.invalid',
        orgName: 'Example',
        status: 'Active',
        isExpired: false,
      }),
    ],
  }),
  empty: listEnvelope({}),
};

const FAKE_SF = `#!/usr/bin/env bash
echo "$*" >> "$SF_LOG"
case "$1 $2" in
  "data query")
    # No answer set up: the lookup fails.
    [ -n "\${FAKE_ORG_ANSWER:-}" ] || exit 1
    cat "$FAKE_ORG_ANSWER"
    exit "\${FAKE_ORG_ANSWER_EXIT:-0}"
    ;;
  "org list")
    [ -n "\${FAKE_ORG_LIST:-}" ] && [ -f "$FAKE_ORG_LIST" ] && cat "$FAKE_ORG_LIST" || exit 1
    ;;
  "org display")
    # Real shape: no isSandbox key.
    echo '{"status":0,"result":{"username":"user@example.invalid","id":"00D000000000000AAA","instanceUrl":"https://example.invalid"}}'
    ;;
esac
exit 0
`;

suite('rollback.sh (redeploy previous manifest)', () => {
  let dir;
  let bin;
  let log;

  const touch = (rel, secondsAgo) => {
    const file = path.join(dir, 'manifest', 'release', 'deployed', rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, PACKAGE_XML);
    const t = new Date(Date.now() - secondsAgo * 1000);
    fs.utimesSync(file, t, t);
  };

  const run = (env = {}) => {
    const { ORGS, ...rest } = env;
    const listFile = path.join(dir, 'org-list.json');
    if (ORGS) fs.writeFileSync(listFile, JSON.stringify(ORG_LISTS[ORGS]));
    const [answer, answerExit] = ORG_ANSWERS[ORGS] ?? [];
    env = {
      ...rest,
      ...(ORGS ? { FAKE_ORG_LIST: listFile, FAKE_ORG_ANSWER: path.join(FIXTURES, answer), FAKE_ORG_ANSWER_EXIT: String(answerExit) } : {}),
    };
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
        SF_LOG: log,
        SFDT_NON_INTERACTIVE: 'true',
        SFDT_BACKUP_BEFORE_ROLLBACK: 'false',
        SFDT_PROJECT_ROOT: dir,
        SFDT_LOG_DIR: path.join(dir, 'logs'),
        SFDT_TARGET_ORG: 'target',
        ...env,
      },
    });
  };

  const sfCalls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  const deployCall = () => sfCalls().find((l) => l.startsWith('project deploy start'));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-rollback-'));
    bin = path.join(dir, 'bin');
    log = path.join(dir, 'sf.log');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U030: never offers a destructiveChanges file and orders by deploy time, not by version-sorted names', () => {
    // Newest first by deploy time: the destructive file, then package-1.9, then package-1.10, then 1.2.
    // A version sort of the names would put the destructive file between 1.2 and 1.9, so the
    // old script picks package-1.9, the newest deploy, as the one to go back to.
    touch('package-1.2.xml', 400);
    touch('package-1.10.xml', 300);
    touch('package-1.9.xml', 200);
    touch('package-1.5-destructiveChanges.xml', 100);

    const res = run({ ORGS: 'sandbox' });
    expect(res.status).toBe(0);
    expect(res.stdout).not.toContain('destructiveChanges');
    // The previous manifest is the second most recent deploy: package-1.10 (1.9 is the latest).
    expect(deployCall()).toContain('--manifest manifest/release/deployed/package-1.10.xml');
  });

  it('U030: equal deploy times (a shallow clone) break ties by version, so 1.8, 1.9, 1.10 picks 1.9', () => {
    touch('package-1.8.xml', 100);
    touch('package-1.9.xml', 100);
    touch('package-1.10.xml', 100);
    const res = run({ ORGS: 'sandbox' });
    expect(res.status).toBe(0);
    expect(deployCall()).toContain('--manifest manifest/release/deployed/package-1.9.xml');
  });

  // Equal deploy times: every file in a depth-1 clone has the same commit time, so the
  // version in the name decides which is "previous" (the second newest).
  const pickOnTie = (names) => {
    for (const n of names) touch(n, 100);
    const res = run({ ORGS: 'sandbox' });
    expect(res.status).toBe(0);
    return deployCall();
  };

  it('U030: equal deploy times, 1.9 and its patch 1.9.1 picks 1.9', () => {
    expect(pickOnTie(['package-1.9.xml', 'package-1.9.1.xml'])).toContain(
      '--manifest manifest/release/deployed/package-1.9.xml',
    );
  });

  it('U030: equal deploy times, 1.9, 1.9.1 and 1.10 picks 1.9.1', () => {
    expect(pickOnTie(['package-1.9.xml', 'package-1.9.1.xml', 'package-1.10.xml'])).toContain(
      '--manifest manifest/release/deployed/package-1.9.1.xml',
    );
  });

  it('U030: equal deploy times, 1.9, 2.0 and 2.0.1 picks 2.0', () => {
    expect(pickOnTie(['package-1.9.xml', 'package-2.0.xml', 'package-2.0.1.xml'])).toContain(
      '--manifest manifest/release/deployed/package-2.0.xml',
    );
  });

  it('U030: equal deploy times, more dot parts: 1.9.1, 1.9.1.1 and 1.9.2 picks 1.9.1.1', () => {
    expect(pickOnTie(['package-1.9.1.xml', 'package-1.9.1.1.xml', 'package-1.9.2.xml'])).toContain(
      '--manifest manifest/release/deployed/package-1.9.1.1.xml',
    );
  });

  it('U030: equal deploy times, rl-<version>-package names: 1.9, 1.9.1 and 1.10 picks 1.9.1', () => {
    expect(pickOnTie(['rl-1.9-package.xml', 'rl-1.9.1-package.xml', 'rl-1.10-package.xml'])).toContain(
      '--manifest manifest/release/deployed/rl-1.9.1-package.xml',
    );
  });

  it('U030: equal deploy times, rl-<version>-package names: 1.9 and 1.9.1 picks 1.9', () => {
    expect(pickOnTie(['rl-1.9-package.xml', 'rl-1.9.1-package.xml'])).toContain(
      '--manifest manifest/release/deployed/rl-1.9-package.xml',
    );
  });

  it('U030: equal deploy times, source-dir snapshots order by their timestamp', () => {
    expect(
      pickOnTie([
        'source-dir-20261201_090000.xml',
        'source-dir-20261201_100000.xml',
        'source-dir-20261130_235959.xml',
      ]),
    ).toContain('--manifest manifest/release/deployed/source-dir-20261201_090000.xml');
  });

  it('U030: equal deploy times across naming forms order by name (package-, rl-, source-dir-), as documented', () => {
    expect(
      pickOnTie(['source-dir-20261201_090000.xml', 'rl-1.0-package.xml', 'package-2.0.xml']),
    ).toContain('--manifest manifest/release/deployed/rl-1.0-package.xml');
  });

  it('U030: a path with a space keeps time order and version ties', () => {
    touch('release one/package-1.9.1.xml', 100);
    touch('release one/package-1.9.xml', 100);
    touch('package-0.1.xml', 300);
    const res = run({ ORGS: 'sandbox' });
    expect(res.status).toBe(0);
    expect(deployCall()).toContain('--manifest manifest/release/deployed/release one/package-1.9.xml');
  });

  it('U030: an explicit destructiveChanges file is refused as the manifest', () => {
    touch('package-1.0.xml', 200);
    touch('package-1.0-destructiveChanges.xml', 100);
    const res = run({
      ORGS: 'sandbox',
      SFDT_CONFIRM_ORG: 'target',
      SFDT_ROLLBACK_MANIFEST: 'manifest/release/deployed/package-1.0-destructiveChanges.xml',
    });
    expect(res.status).not.toBe(0);
    expect(res.stdout).toContain('destructiveChanges');
    expect(deployCall()).toBeUndefined();
  });

  it('U030: a destructiveChanges file alone is not a rollback candidate', () => {
    touch('rl-0.1-destructiveChanges.xml', 10);
    const res = run({ ORGS: 'sandbox' });
    expect(res.status).not.toBe(0);
    expect(deployCall()).toBeUndefined();
  });

  const twoManifests = () => {
    touch('package-1.0.xml', 200);
    touch('package-1.1.xml', 100);
  };

  it('U031: refuses a non-interactive production rollback without --confirm-org, naming the flag', () => {
    twoManifests();
    const res = run({ ORGS: 'production' });
    expect(res.status).not.toBe(0);
    expect(res.stdout).toContain('--confirm-org');
    expect(res.stdout).toContain('target');
    expect(deployCall()).toBeUndefined();
  });

  it('U031: treats an org whose sandbox status cannot be read as production', () => {
    twoManifests();
    // the lookup fails
    const res = run();
    expect(res.status).not.toBe(0);
    expect(res.stdout).toContain('--confirm-org');
    expect(deployCall()).toBeUndefined();
  });

  it('U031: an alias that is not signed in counts as production', () => {
    twoManifests();
    const res = run({ ORGS: 'empty' });
    expect(res.status).not.toBe(0);
    expect(deployCall()).toBeUndefined();
  });

  it('U031: sandbox status comes from the org itself (#130), not from sf org list or sf org display', () => {
    twoManifests();
    run({ ORGS: 'sandbox' });
    const calls = sfCalls();
    expect(calls.filter((l) => l.startsWith('data query'))).toEqual([
      'data query --query SELECT IsSandbox FROM Organization LIMIT 1 --target-org target --json',
    ]);
    expect(calls.some((l) => l.startsWith('org list'))).toBe(false);
    expect(calls.some((l) => l.startsWith('org display'))).toBe(false);
  });

  it('U031: a sandbox named by its username needs no confirmation', () => {
    twoManifests();
    const res = run({ ORGS: 'sandbox', SFDT_TARGET_ORG: 'user@example.invalid.sbx' });
    expect(res.status).toBe(0);
    expect(sfCalls().find((l) => l.startsWith('data query'))).toContain('--target-org user@example.invalid.sbx --json');
    expect(deployCall()).toContain('--test-level NoTestRun');
  });

  it('U031: a scratch org counts as non-production and needs no confirmation', () => {
    twoManifests();
    const res = run({ ORGS: 'scratch' });
    expect(res.status).toBe(0);
    expect(deployCall()).toContain('--test-level NoTestRun');
  });

  it('U031: refuses when the confirmation names a different org', () => {
    twoManifests();
    const res = run({ ORGS: 'production', SFDT_CONFIRM_ORG: 'other' });
    expect(res.status).not.toBe(0);
    expect(deployCall()).toBeUndefined();
  });

  it('U031: a matching --confirm-org proceeds and passes an explicit --test-level', () => {
    twoManifests();
    const res = run({ ORGS: 'production', SFDT_CONFIRM_ORG: 'target' });
    expect(res.status).toBe(0);
    expect(deployCall()).toContain('--test-level RunLocalTests');
    expect(deployCall()).toContain('--target-org target');
  });

  it('U031: a sandbox needs no confirmation and still passes an explicit --test-level', () => {
    twoManifests();
    const res = run({ ORGS: 'sandbox' });
    expect(res.status).toBe(0);
    expect(deployCall()).toContain('--test-level NoTestRun');
  });

  it('U033: the script says it redeploys the previous manifest and does not claim to restore earlier content', () => {
    twoManifests();
    const res = run({ ORGS: 'sandbox' });
    expect(res.stdout.toLowerCase()).toContain('redeploy previous manifest');
    expect(res.stdout).toMatch(/does not (restore|undo|remove)/i);
    expect(res.stdout).not.toMatch(/Rollback deployment succeeded/);
  });

  it('U033: an explicit --manifest is redeployed instead of the auto-selected one', () => {
    twoManifests();
    const res = run({ ORGS: 'sandbox', SFDT_ROLLBACK_MANIFEST: 'manifest/release/deployed/package-1.1.xml' });
    expect(res.status).toBe(0);
    expect(deployCall()).toContain('--manifest manifest/release/deployed/package-1.1.xml');
  });
});

describe('rollback confirmation environment', () => {
  it('U031: buildScriptEnv blanks SFDT_ROLLBACK_MANIFEST and SFDT_CONFIRM_ORG so an ambient value cannot pre-confirm the dashboard path', async () => {
    const { buildScriptEnv } = await import('../../src/lib/script-runner.js');
    const env = buildScriptEnv({ _projectRoot: '/tmp/x' });
    expect(env.SFDT_ROLLBACK_MANIFEST).toBe('');
    expect(env.SFDT_CONFIRM_ORG).toBe('');
    const merged = { SFDT_CONFIRM_ORG: 'prod', SFDT_ROLLBACK_MANIFEST: 'x.xml', ...env };
    expect(merged.SFDT_CONFIRM_ORG).toBe('');
  });

  it('U031: USAGE.md, MCP.md, the MCP tool and the changelog say which orgs need confirmation and which test level runs', () => {
    const usage = read('docs', 'USAGE.md');
    const section = usage.slice(usage.indexOf('### sfdt rollback'), usage.indexOf('### sfdt smoke'));
    // #130: the org itself is asked, by the rule `sfdt deploy` uses.
    expect(section).toContain('Organization.IsSandbox');
    expect(section).not.toContain('sandbox status is read from `sf org list --json`');
    expect(section).toMatch(/scratch/i);
    expect(section).not.toContain('`NoTestRun` for a sandbox.');
    expect(read('docs', 'MCP.md')).toMatch(/scratch/i);
    expect(read('src', 'lib', 'mcp-server.js')).toMatch(/scratch org/);
    const changelog = read('CHANGELOG.md');
    const unreleased = changelog.slice(changelog.indexOf('## [Unreleased]'), changelog.indexOf('\n## [', changelog.indexOf('## [Unreleased]') + 1));
    expect(unreleased).toMatch(/`sfdt rollback` asks the org/);
  });

  it('U031: the CLI skill command reference says, like USAGE.md, that an org that does not say it is a sandbox or scratch org needs --confirm-org', () => {
    const ref = read('skills', 'sfdt-cli', 'references', 'commands.md');
    const row = ref.split('\n').find((l) => l.startsWith('| `--confirm-org'));
    const usageRow = read('docs', 'USAGE.md').split('\n').find((l) => l.startsWith('| `--confirm-org'));
    expect(row).toMatch(/does not say it is a sandbox or scratch org/);
    expect(usageRow).toMatch(/does not say it is a sandbox or scratch org/);
    // #130: no longer read from the local sign-in files.
    expect(row).not.toContain('sf org list');
    expect(usageRow).not.toContain('sf org list');
    expect(row).toContain('Organization.IsSandbox');
  });
});

describe('rollback wording in help, docs and skills', () => {
  it('U033: README, the VS Code command list and the script listing do not call it a rollback of a deployment', () => {
    const readme = read('README.md');
    expect(readme).not.toMatch(/Deployment rollback/);
    expect(readme).not.toMatch(/rollback with pre-rollback backup/);
    expect(readme.toLowerCase()).toContain('redeploy previous manifest');
    const vs = read('vscode', 'src', 'lib', 'commands.ts');
    const line = vs.split('\n').find((l) => l.includes("args: ['rollback']"));
    expect(line).not.toMatch(/Roll back the last deployment/);
    expect(line.toLowerCase()).toContain('redeploy previous manifest');
    expect(read('scripts', 'ops', 'rollback.sh')).not.toContain('Available manifests for rollback');
  });

  it('U033: the command help calls it a redeploy of the previous manifest', () => {
    const src = read('src', 'commands', 'rollback.js');
    expect(src).toMatch(/\.description\(\s*'Redeploy previous manifest/i);
    expect(src).not.toMatch(/Roll back a deployment/);
    expect(read('src', 'commands', 'completion.js')).not.toContain('Roll back a deployment');
  });

  it('U033: USAGE.md, the CLI skill and its command reference say redeploy previous manifest', () => {
    const usage = read('docs', 'USAGE.md');
    const section = usage.slice(usage.indexOf('### sfdt rollback'), usage.indexOf('### sfdt rollback') + 2500);
    expect(section.toLowerCase()).toContain('redeploy previous manifest');
    expect(section).toContain('--confirm-org');
    expect(section).toContain('--manifest');
    for (const f of [
      ['skills', 'sfdt-cli', 'SKILL.md'],
      ['skills', 'sfdt-cli', 'references', 'commands.md'],
    ]) {
      const text = read(...f);
      expect(text, f.join('/')).not.toMatch(/Roll back a deployment/);
      expect(text.toLowerCase(), f.join('/')).toContain('redeploy previous manifest');
    }
  });

  it('U033: no remaining prose advertises rollback as a capability (README intro, CLI skill intro, MCP heading, deploy warning, integration comment)', () => {
    const readme = read('README.md');
    expect(readme).not.toMatch(/testing and rollback/);
    expect(readme).toMatch(/testing and redeploy of a\s+previous\s+manifest/);
    const skill = read('skills', 'sfdt-cli', 'SKILL.md');
    expect(skill).not.toMatch(/metadata pulls, rollback,/);
    expect(skill).toMatch(/metadata pulls, redeploy of a previous manifest/);
    const mcp = read('docs', 'MCP.md');
    expect(mcp).not.toMatch(/^#+ .*Deployment & Rollback/m);
    expect(mcp).toMatch(/^### 2\. Deployment & Redeploy \(Safety Guarded\)$/m);
    expect(read('scripts', 'core', 'deployment-assistant.sh')).not.toContain('rollback will not be available');
    const integ = read('scripts', 'integration', 'run-integration-tests.sh');
    expect(integ).not.toContain('should revert to v1');
    expect(integ).not.toContain('rollback to v1');
    // Across every user-facing file: no sentence says sfdt rolls a deployment back.
    const claim = /\brolls? back (a|the|your) (last )?(successful )?deploy|rollback of (a|the) deploy|deployment rollback|reverts? to (the )?(previous|earlier) (state|content|version)/i;
    for (const f of [
      ['README.md'],
      ['docs', 'USAGE.md'],
      ['docs', 'MCP.md'],
      ['skills', 'sfdt-cli', 'SKILL.md'],
      ['skills', 'sfdt-cli', 'references', 'commands.md'],
      ['skills', 'sf-deploy', 'SKILL.md'],
      ['src', 'lib', 'mcp-server.js'],
      ['src', 'commands', 'rollback.js'],
      ['vscode', 'src', 'lib', 'commands.ts'],
    ]) {
      expect(read(...f), f.join('/')).not.toMatch(claim);
    }
  });

  it('U049: the sf-deploy skill no longer says sfdt rollback rolls a deployment back', () => {
    const skill = read('skills', 'sf-deploy', 'SKILL.md');
    expect(skill).not.toMatch(/sfdt rollback\s+# roll back a deployment/);
    expect(skill).not.toMatch(/and rollback:/);
    const line = skill.split('\n').find((l) => l.startsWith('sfdt rollback'));
    expect(line).toMatch(/redeploy previous manifest/i);
    expect(line).toMatch(/does not restore/i);
  });
});
