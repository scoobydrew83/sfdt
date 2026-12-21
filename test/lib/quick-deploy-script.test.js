/**
 * Quick deploy in scripts/core/deployment-assistant.sh: the promotion of a validated job
 * (`sf project deploy quick`). These tests run the real script against a temporary project
 * with a fake `sf` and a fake `sfdt` (the notifier) on PATH.
 *
 * The fake `sf project deploy quick` exits 0 for a promotion that succeeded and 1 for one that
 * did not: the installed plugin-deploy-retrieve 4.4.7 (lib/commands/project/deploy/quick.js) sets
 * the exit code from the deploy status (0 only for Succeeded) and throws on a wait timeout.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'core', 'deployment-assistant.sh');
const JOB_ID = '0Af000000000001AAA';

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const PACKAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Package xmlns="http://soap.sforce.com/2006/04/metadata">
  <types><members>ExampleClass</members><name>ApexClass</name></types>
  <version>66.0</version>
</Package>
`;

const FAKE_SF = `#!/usr/bin/env bash
echo "$*" >> "$SF_LOG"
case "$1 $2 $3" in
  "org display "*)
    echo '{"status":0,"result":{"username":"user@example.invalid","id":"00D000000000000AAA"}}'
    ;;
  "org list"*)
    exit 1
    ;;
  "project deploy quick")
    exit "\${FAKE_QUICK_EXIT:-0}"
    ;;
esac
exit 0
`;

const FAKE_SFDT = `#!/usr/bin/env bash
echo "$*" >> "$SFDT_CALLS"
exit 0
`;

suite('deployment-assistant.sh quick deploy', () => {
  let dir;
  let bin;

  const run = ({ input = '\n', env = {} } = {}) => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    return spawnSync('bash', [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      input,
      timeout: 30000,
      env: {
        ...clean,
        PATH: `${bin}:${process.env.PATH}`,
        SF_LOG: path.join(dir, 'sf.log'),
        SFDT_CALLS: path.join(dir, 'sfdt.log'),
        SFDT_NOTIFY_SLACK: 'true',
        ...env,
      },
    });
  };
  const nonInteractive = (extra = {}) =>
    run({
      env: {
        SFDT_NON_INTERACTIVE: 'true',
        SFDT_TARGET_ORG: 'target',
        SFDT_VALIDATION_JOB_ID: JOB_ID,
        ...extra,
      },
    });
  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []);
  const sfCalls = () => lines(path.join(dir, 'sf.log'));
  const notifications = () => lines(path.join(dir, 'sfdt.log'));
  const archived = () => fs.existsSync(path.join(dir, 'manifest', 'release', 'deployed', 'rl-1.0.0-package.xml'));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-quick-'));
    bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'sfdt'), FAKE_SFDT, { mode: 0o755 });
    fs.mkdirSync(path.join(dir, 'manifest', 'release'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest', 'release', 'rl-1.0.0-package.xml'), PACKAGE_XML);
    // Archiving commits the move, so the project is a git repository.
    const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
    git('init', '-q');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'test');
    git('config', 'commit.gpgsign', 'false');
    git('add', 'manifest');
    git('commit', '-q', '-m', 'init');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U005: a non-interactive quick deploy promotes the job without a prompt, then archives and notifies', () => {
    // stdin is not a terminal and gives an empty reply, as in CI or the dashboard.
    const res = nonInteractive();
    expect(res.status).toBe(0);
    expect(sfCalls()).toContain(`project deploy quick --job-id ${JOB_ID} --target-org target`);
    expect(res.stdout).not.toContain('Quick deploy cancelled');
    expect(archived()).toBe(true);
    expect(notifications().some((l) => l.startsWith('notify deploy-success'))).toBe(true);
  });

  it('U005: a failed promotion archives nothing and sends no success notification', () => {
    const res = nonInteractive({ FAKE_QUICK_EXIT: '1' });
    expect(res.status).not.toBe(0);
    expect(archived()).toBe(false);
    expect(notifications().some((l) => l.startsWith('notify deploy-success'))).toBe(false);
    expect(notifications().some((l) => l.startsWith('notify deploy-failure'))).toBe(true);
  });

  it('U005: an interactive quick deploy that is cancelled is not reported as deployed', () => {
    // Menu choice 3 (Quick Deploy Only), the job id, the org typed by hand, then "n".
    const res = run({ input: `3\n${JOB_ID}\ntarget\nn` });
    expect(res.stdout).toContain('Quick deploy cancelled');
    expect(res.status).not.toBe(0);
    expect(sfCalls().some((l) => l.startsWith('project deploy quick'))).toBe(false);
    expect(res.stdout).not.toContain('DEPLOYMENT COMPLETE');
    expect(notifications().some((l) => l.startsWith('notify deploy-success'))).toBe(false);
  });
});
