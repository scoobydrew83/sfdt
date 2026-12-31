/**
 * scripts/ops/drift.sh reads `sf project retrieve preview --json`. These tests run the real
 * script against a temporary project with a fake `sf` on PATH that prints a fixture.
 *
 * Fixtures (test/fixtures/sf-2.161.16/project-retrieve-preview*.json), Salesforce CLI 2.161.16
 * with plugin-deploy-retrieve 4.4.7:
 * - The envelope ({status, result, warnings}) is the one the installed CLI prints with --json.
 * - The result is TAKEN FROM THE SOURCE of the installed plugin: the retrieve preview command
 *   returns compileResults() from lib/utils/previewOutput.js unchanged, an object of five arrays
 *   (ignored, toDeploy, toRetrieve, toDelete, conflicts). Each entry carries type, fullName,
 *   conflict, ignored and operation; path and projectRelativePath only when a local source file
 *   backs the component. Remote deletes have operation "deletePre"; conflicts are left out of
 *   toRetrieve. No org was signed in to; every name and path is a placeholder.
 * - project-retrieve-preview-real.json is CAPTURED from a Developer Edition scratch org at API
 *   68.0 with the installed CLI and scrubbed. It matches the shape above; its ignored entry (a
 *   component only in the org) carries operation and no path.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ops', 'drift.sh');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const UPDATE_WARNING = fs.readFileSync(path.join(FIXTURES, 'stderr-update-warning.txt'), 'utf8').trimEnd();

const FAKE_SF = `#!/usr/bin/env bash
echo "$*" >> "$SF_LOG"
if [ -n "\${FAKE_STDERR:-}" ]; then echo "$FAKE_STDERR" >&2; fi
case "$1 $2 $3" in
  "project retrieve preview"|"project deploy preview")
    cat "$FAKE_PREVIEW"
    exit "\${FAKE_PREVIEW_EXIT:-0}"
    ;;
  "org list --json")
    if [ -n "\${FAKE_ORG_LIST:-}" ]; then echo "$FAKE_ORG_LIST"; fi
    ;;
esac
exit 0
`;

const FAKE_NODE = `#!/usr/bin/env bash
echo "$5 $6 $7" >> "$NODE_LOG"
case "$5" in
  printTracking) echo "$FAKE_TRACKING" ;;
  printContentDrift)
    printf '%s' "\${FAKE_CONTENT:-}"
    exit "\${FAKE_CONTENT_EXIT:-0}"
    ;;
esac
`;

suite('drift.sh reads the retrieve preview result', () => {
  let dir;
  let bin;

  const run = (fixture, env = {}) => {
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
        NODE_LOG: path.join(dir, 'node.log'),
        FAKE_PREVIEW: path.isAbsolute(fixture) ? fixture : path.join(FIXTURES, fixture),
        SFDT_NON_INTERACTIVE: 'true',
        SFDT_PROJECT_ROOT: dir,
        SFDT_LOG_DIR: path.join(dir, 'logs'),
        SFDT_TARGET_ORG: 'target',
        ...env,
      },
    });
  };
  const snapshot = () => JSON.parse(fs.readFileSync(path.join(dir, 'logs', 'drift-latest.json'), 'utf8'));
  const fakeNode = () => fs.writeFileSync(path.join(bin, 'node'), FAKE_NODE, { mode: 0o755 });
  const logOf = (name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8') : '');
  const orgList = (tracksSource) =>
    JSON.stringify({ status: 0, result: { nonScratchOrgs: [{ alias: 'target', username: 'target@example.invalid', ...(tracksSource === undefined ? {} : { tracksSource }) }] }, warnings: [] });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-drift-'));
    bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U021: reports the components in toRetrieve, toDelete and conflicts as drift', () => {
    const res = run('project-retrieve-preview.json');
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Drift detected: 4 difference(s) found');

    const data = snapshot().data;
    expect(data.status).toBe('drift');
    const byName = Object.fromEntries(data.components.map((c) => [c.name, c.drift]));
    expect(byName.ExampleService).toBe('Modified');
    expect(byName['Account.Example_Field__c']).toBe('Added');
    expect(byName.Example_Flow).toBe('Deleted');
    expect(byName['Account-Account Layout']).toBe('Modified');
    expect(data.components).toHaveLength(4);

    expect(res.stdout).toContain('SFDT_LOG:component:ExampleService:ApexClass:Modified');
    expect(res.stdout).toContain('SFDT_LOG:component:Account.Example_Field__c:CustomField:Added');
    expect(res.stdout).toContain('SFDT_LOG:component:Example_Flow:Flow:Deleted');
  });

  it('U021: names the type and the conflicts, and does not count ignored files as drift', () => {
    const res = run('project-retrieve-preview.json');
    expect(res.stdout).toMatch(/ApexClass ExampleService/);
    expect(res.stdout).toMatch(/Conflicts \(changed in both the org and local source\): 1/);
    expect(res.stdout).toMatch(/Ignored by \.forceignore: 1/);
    expect(snapshot().data.components.map((c) => c.name)).not.toContain('IgnoredClass');
  });

  it('U021: an empty preview is clean', () => {
    const res = run('project-retrieve-preview-clean.json');
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('No drift detected');
    expect(snapshot().data).toEqual({ status: 'clean', direction: 'pull', comparedBy: 'tracking', components: [] });
  });

  it('U021: output it cannot read is an error, never a clean report', () => {
    const odd = path.join(dir, 'odd.json');
    fs.writeFileSync(odd, JSON.stringify({ status: 0, result: [{ state: 'Changed', fullName: 'X' }], warnings: [] }));
    const res = run(odd);
    expect(res.status).not.toBe(0);
    expect(res.stdout + res.stderr).not.toContain('No drift detected');
    expect(fs.existsSync(path.join(dir, 'logs', 'drift-latest.json'))).toBe(false);
  });

  it('U021: a warning sf prints on stderr does not stop the result from being read', () => {
    const res = run('project-retrieve-preview.json', { FAKE_STDERR: UPDATE_WARNING });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Drift detected: 4 difference(s) found');
    expect(snapshot().data.status).toBe('drift');
    expect(snapshot().data.components).toHaveLength(4);

    const clean = run('project-retrieve-preview-clean.json', { FAKE_STDERR: UPDATE_WARNING });
    expect(clean.status).toBe(0);
    expect(clean.stdout).toContain('No drift detected');
  });

  it('U021: when sf fails, its stderr is shown and drift is unknown', () => {
    const failed = path.join(dir, 'failed.json');
    fs.writeFileSync(failed, JSON.stringify({ status: 1, name: 'NoOrgFound', message: 'No authorization information found for target.' }));
    const res = run(failed, { FAKE_STDERR: 'sf: a line only on stderr', FAKE_PREVIEW_EXIT: '1' });
    expect(res.status).not.toBe(0);
    expect(res.stdout + res.stderr).toContain('No authorization information found for target.');
    expect(res.stderr).toContain('sf: a line only on stderr');
    expect(res.stdout + res.stderr).not.toContain('No drift detected');
    expect(fs.existsSync(path.join(dir, 'logs', 'drift-latest.json'))).toBe(false);
  });

  const writeResult = (name, body) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
    return file;
  };
  const expectUnknown = (res) => {
    expect(res.status).not.toBe(0);
    expect(res.stdout + res.stderr).toMatch(/drift is unknown/);
    expect(res.stdout + res.stderr).not.toContain('No drift detected');
    expect(fs.existsSync(path.join(dir, 'logs', 'drift-latest.json'))).toBe(false);
  };

  it('U021: a result without the toRetrieve, toDelete and conflicts arrays is an error, not clean', () => {
    expectUnknown(run(writeResult('empty.json', { status: 0, result: {}, warnings: [] })));
    expectUnknown(run(writeResult('files.json', {
      status: 0,
      result: { files: [{ state: 'Changed', fullName: 'ExampleService', type: 'ApexClass' }] },
      warnings: [],
    })));
    expectUnknown(run(writeResult('partial.json', { status: 0, result: { toRetrieve: [], toDelete: [], ignored: [] }, warnings: [] })));
  });

  it('U021: a non-zero status or exit code is an error, even with result arrays', () => {
    const arrays = { toDeploy: [], toRetrieve: [], toDelete: [], conflicts: [], ignored: [] };
    expectUnknown(run(writeResult('status1.json', { status: 1, result: arrays, message: 'boom' })));
    expectUnknown(run(writeResult('exit1.json', { status: 0, result: arrays, warnings: [] }), { FAKE_PREVIEW_EXIT: '1' }));
    expectUnknown(run(writeResult('nostatus.json', { result: arrays, warnings: [] })));
  });

  const REAL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'project-retrieve-preview-real.json'), 'utf8'));
  const withResult = (name, result) =>
    writeResult(name, { ...REAL, result: { ignored: [], toDeploy: [], toRetrieve: [], toDelete: [], conflicts: [], ...result } });
  const byName = () => Object.fromEntries(snapshot().data.components.map((c) => [c.name, c.drift]));

  it('U021: the real preview from a scratch org lists every component and counts the ignored one', () => {
    const res = run('project-retrieve-preview-real.json');
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Drift detected: 5 difference(s) found');
    expect(res.stdout).toMatch(/Ignored by \.forceignore: 1/);
    expect(snapshot().data.status).toBe('drift');
    expect(byName()).toEqual({
      N1DriftA: 'Modified',
      Admin: 'Added',
      N1DriftE: 'Added',
      N1DriftC: 'Deleted',
      N1DriftB: 'Modified',
    });
  });

  it('U021: a preview with nothing deleted in the org still lists every component in the snapshot', () => {
    const res = run(withResult('nodelete.json', { ...REAL.result, toDelete: [] }));
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Drift detected: 4 difference(s) found');
    const data = snapshot().data;
    expect(data.status).toBe('drift');
    expect(data.components).not.toHaveLength(0);
    expect(byName()).toEqual({ N1DriftA: 'Modified', Admin: 'Added', N1DriftE: 'Added', N1DriftB: 'Modified' });
  });

  const [modified, added] = [REAL.result.toRetrieve[0], REAL.result.toRetrieve[1]];
  it.each([
    ['only a component changed in the org', { toRetrieve: [modified] }, { N1DriftA: 'Modified' }],
    ['only a component added in the org', { toRetrieve: [added] }, { Admin: 'Added' }],
    ['only a component deleted in the org', { toDelete: REAL.result.toDelete }, { N1DriftC: 'Deleted' }],
    ['only a conflict', { conflicts: REAL.result.conflicts }, { N1DriftB: 'Modified' }],
    ['only additions and changes', { toRetrieve: REAL.result.toRetrieve }, { N1DriftA: 'Modified', Admin: 'Added', N1DriftE: 'Added' }],
  ])('U021: a preview with %s lists it in the snapshot', (_label, result, expected) => {
    const res = run(withResult('single.json', { ...result, ignored: REAL.result.ignored }));
    expect(res.status).toBe(0);
    expect(snapshot().data.status).toBe('drift');
    expect(snapshot().data.components).not.toHaveLength(0);
    expect(byName()).toEqual(expected);
  });

  it('U021: an entry without fullName is an error, never dropped', () => {
    const res = run(writeResult('noname.json', {
      status: 0,
      result: { toDeploy: [], toRetrieve: [{ type: 'ApexClass', operation: 'retrieve' }], toDelete: [], conflicts: [], ignored: [] },
      warnings: [],
    }));
    expectUnknown(res);
  });

  it('U022: the snapshot and the log lines carry the metadata type of each component', () => {
    const res = run('project-retrieve-preview.json');
    expect(snapshot().data.components.map((c) => [c.name, c.type])).toEqual([
      ['ExampleService', 'ApexClass'],
      ['Account.Example_Field__c', 'CustomField'],
      ['Example_Flow', 'Flow'],
      ['Account-Account Layout', 'Layout'],
    ]);
    expect(res.stdout).toContain('SFDT_LOG:component:Account-Account Layout:Layout:Modified');
    expect(res.stdout).not.toContain(':Unknown:');
  });

  it('U023: in the deploy direction the script reads sf project deploy preview and lists what a deploy would change', () => {
    const res = run('project-deploy-preview-real.json', { SFDT_DRIFT_DIRECTION: 'deploy' });
    expect(res.status).toBe(0);
    expect(logOf('sf.log')).toContain('project deploy preview --target-org target --json');
    expect(logOf('sf.log')).not.toContain('project retrieve preview');

    const data = snapshot().data;
    expect(data).toMatchObject({ status: 'drift', direction: 'deploy', comparedBy: 'tracking' });
    expect(data.components).toEqual([
      { name: 'X9Alpha', type: 'ApexClass', drift: 'Modified' },
      { name: 'X9Local', type: 'ApexClass', drift: 'Modified' },
      { name: 'X9Gamma', type: 'ApexClass', drift: 'Deleted' },
    ]);
    expect(res.stdout).toContain('Modified (new or changed in the local source): 2');
    expect(res.stdout).toContain('Deleted (in org, not in local source): 1');
    expect(res.stdout).not.toContain('sfdt pull');
  });

  it('U023: without a direction the retrieve preview is read, and an unknown direction is an error', () => {
    run('project-retrieve-preview-clean.json');
    expect(logOf('sf.log')).toContain('project retrieve preview --target-org target --json');
    expect(snapshot().data.direction).toBe('pull');

    fs.rmSync(path.join(dir, 'logs'), { recursive: true, force: true });
    const res = run('project-retrieve-preview-clean.json', { SFDT_DRIFT_DIRECTION: 'sideways' });
    expect(res.status).not.toBe(0);
    expect(res.stdout + res.stderr).toMatch(/Unknown drift direction 'sideways'/);
    expect(fs.existsSync(path.join(dir, 'logs', 'drift-latest.json'))).toBe(false);
  });

  const row = (...fields) => `${fields.join('\t')}\n`;
  const CONTENT = [
    row('Modified', 'ApexClass', 'Changed'),
    row('Deleted', 'ApexClass', 'LocalOnly'),
    row('Added', 'Report', 'Sales/Won'),
    row('Not compared', 'Profile', 'Admin', 'a retrieve returns only a part of this file: see the docs'),
  ].join('');

  it('U024: an org that sf org list records as not tracking source is compared by content, and the script says so', () => {
    const res = run('project-retrieve-preview-clean.json', { FAKE_ORG_LIST: orgList(false) });
    expect(logOf('sf.log')).toContain('org list --json --skip-connection-status');
    expect(logOf('sf.log')).not.toContain('preview');
    expect(res.stdout).toContain('target has no source tracking');
    expectUnknown(res);
  });

  it('U024: when the comparison with an org without source tracking fails, drift is unknown', () => {
    fakeNode();
    expectUnknown(run('project-retrieve-preview-clean.json', { FAKE_TRACKING: 'untracked', FAKE_CONTENT: CONTENT, FAKE_CONTENT_EXIT: '1' }));
  });

  it('U024: the components of the comparison are reported with their state, and the one that was not compared with its reason', () => {
    fakeNode();
    const res = run('project-retrieve-preview-clean.json', { FAKE_TRACKING: 'untracked', FAKE_CONTENT: CONTENT });
    expect(res.status).toBe(0);
    expect(logOf('node.log')).toContain('printContentDrift target pull');

    expect(snapshot().data).toEqual({
      status: 'drift',
      direction: 'pull',
      comparedBy: 'content',
      components: [
        { name: 'Changed', type: 'ApexClass', drift: 'Modified' },
        { name: 'LocalOnly', type: 'ApexClass', drift: 'Deleted' },
        { name: 'Sales/Won', type: 'Report', drift: 'Added' },
        { name: 'Admin', type: 'Profile', drift: 'Not compared', reason: 'a retrieve returns only a part of this file: see the docs' },
      ],
    });
    expect(res.stdout).toContain('Drift detected: 3 difference(s) found');
    expect(res.stdout).toContain('Not compared: 1 component(s)');
    expect(res.stdout).toContain('? Profile Admin: a retrieve returns only a part of this file: see the docs');
    expect(res.stdout.match(/the org adds default values/g)).toHaveLength(1);
    expect(res.stdout).not.toContain('Pull changes from org');
  });

  it('U024: with nothing different and a component that was not compared the status is incomplete, never clean', () => {
    fakeNode();
    const res = run('project-retrieve-preview-clean.json', { FAKE_TRACKING: 'untracked', FAKE_CONTENT: row('Not compared', 'Report', 'Sales/', 'a folder') });
    expect(res.status).toBe(0);
    expect(snapshot().data.status).toBe('incomplete');
    expect(res.stdout).toContain('the result is incomplete');
    expect(res.stdout).toContain('? Report Sales/: a folder');
    expect(res.stdout).not.toContain('No drift detected');
    expect(res.stdout).not.toContain('in sync');
  });

  it('U024: when everything the local source holds was compared and nothing differs, an org without source tracking is clean', () => {
    fakeNode();
    const res = run('project-retrieve-preview-clean.json', { FAKE_TRACKING: 'untracked', FAKE_CONTENT: '' });
    expect(res.status).toBe(0);
    expect(snapshot().data).toEqual({ status: 'clean', direction: 'pull', comparedBy: 'content', components: [] });
    expect(res.stdout).toContain('No drift detected. Everything the local source holds is the same in target.');
    expect(res.stdout).not.toContain('in sync');
  });

  it('U024: in the deploy direction an org without source tracking is compared the same way', () => {
    fakeNode();
    const res = run('project-retrieve-preview-clean.json', { FAKE_TRACKING: 'untracked', FAKE_CONTENT: row('Added', 'ApexClass', 'LocalOnly'), SFDT_DRIFT_DIRECTION: 'deploy' });
    expect(logOf('node.log')).toContain('printContentDrift target deploy');
    expect(logOf('sf.log')).not.toContain('preview');
    expect(snapshot().data).toMatchObject({ status: 'drift', direction: 'deploy', comparedBy: 'content' });
    expect(res.stdout).toContain('Added (in local source only, not in org): 1');
  });

  it('U024: when sf org list does not say whether the org tracks source, the preview runs and decides', () => {
    const res = run('project-retrieve-preview.json', { FAKE_ORG_LIST: orgList(undefined) });
    expect(logOf('sf.log')).toContain('project retrieve preview');
    expect(snapshot().data).toMatchObject({ status: 'drift', comparedBy: 'tracking' });
    expect(res.stdout).not.toContain('has no source tracking');
  });

  const handsOver = (tracking) => {
    fakeNode();
    const res = run('project-retrieve-preview-not-tracked.json', { FAKE_TRACKING: tracking, FAKE_PREVIEW_EXIT: '1', FAKE_CONTENT: row('Modified', 'ApexClass', 'Changed') });
    expect(res.status).toBe(0);
    expect(logOf('sf.log')).toContain('project retrieve preview');
    expect(logOf('node.log')).toContain('printContentDrift target pull');
    expect(res.stdout).toContain('target has no source tracking');
    expect(snapshot().data).toMatchObject({ status: 'drift', comparedBy: 'content' });
  };

  it('U024: an org without source tracking that sf org list calls tracked is compared by content', () => handsOver('tracked'));

  it('U024: an org without source tracking that sf org list has no record for is compared by content', () => handsOver('unknown'));

  it('U024: any other error of the preview stays an error and starts no comparison', () => {
    fakeNode();
    const failed = writeResult('failed.json', { status: 1, name: 'NamedOrgNotFoundError', message: 'No authorization information found for target.' });
    expectUnknown(run(failed, { FAKE_TRACKING: 'unknown', FAKE_PREVIEW_EXIT: '1' }));
    expect(logOf('node.log')).not.toContain('printContentDrift');
  });

  it('U024: the script and the helper name the same error for an org without source tracking', async () => {
    const { isNotTrackedError } = await import('../../src/lib/source-tracking.js');
    const named = fs.readFileSync(SCRIPT, 'utf8').match(/== "(\w+)" \]\]; then\n\s+TRACKING="untracked"/)[1];
    expect(isNotTrackedError(named)).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(FIXTURES, 'project-retrieve-preview-not-tracked.json'), 'utf8')).name).toBe(named);
  });

  it('U024: the dashboard derives the same result from the log lines as the script writes', async () => {
    const { parseSfdtLogLines } = await import('../../src/lib/log-writer.js');
    const { driftDataOf } = await import('../../src/lib/drift-status.js');
    fakeNode();
    for (const [fixture, env] of [
      ['project-retrieve-preview.json', { FAKE_TRACKING: 'tracked' }],
      ['project-retrieve-preview-clean.json', { FAKE_TRACKING: 'tracked' }],
      ['project-deploy-preview-real.json', { FAKE_TRACKING: 'tracked', SFDT_DRIFT_DIRECTION: 'deploy' }],
      ['project-retrieve-preview-clean.json', { FAKE_TRACKING: 'untracked', FAKE_CONTENT: CONTENT }],
      ['project-retrieve-preview-clean.json', { FAKE_TRACKING: 'untracked', FAKE_CONTENT: row('Not compared', 'Report', 'Sales/', 'a folder') }],
    ]) {
      const res = run(fixture, env);
      expect(driftDataOf(parseSfdtLogLines(res.stdout.split('\n')))).toEqual(snapshot().data);
    }
  });
});
