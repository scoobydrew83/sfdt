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

// The installed CLI prints a line on stderr on every call, --json included. CAPTURED from the
// installed CLI: `sf config list --json 2>stderr-update-warning.txt` (no org involved).
const UPDATE_WARNING = fs.readFileSync(path.join(FIXTURES, 'stderr-update-warning.txt'), 'utf8').trimEnd();

const FAKE_SF = `#!/usr/bin/env bash
echo "$*" >> "$SF_LOG"
if [ -n "\${FAKE_STDERR:-}" ]; then echo "$FAKE_STDERR" >&2; fi
case "$1 $2 $3" in
  "project retrieve preview")
    cat "$FAKE_PREVIEW"
    exit "\${FAKE_PREVIEW_EXIT:-0}"
    ;;
esac
exit 0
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
    // Changed in the org, and a local file backs it.
    expect(byName.ExampleService).toBe('Modified');
    // In the org only: no local file backs it.
    expect(byName['Account.Example_Field__c']).toBe('Added');
    // Deleted in the org, still in local source.
    expect(byName.Example_Flow).toBe('Deleted');
    // Changed on both sides.
    expect(byName['Account-Account Layout']).toBe('Modified');
    expect(data.components).toHaveLength(4);

    // The GUI page reads the same components from the SFDT_LOG markers.
    expect(res.stdout).toContain('SFDT_LOG:component:ExampleService:Unknown:Modified');
    expect(res.stdout).toContain('SFDT_LOG:component:Account.Example_Field__c:Unknown:Added');
    expect(res.stdout).toContain('SFDT_LOG:component:Example_Flow:Unknown:Deleted');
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
    expect(snapshot().data).toEqual({ status: 'clean', components: [] });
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
    // One array missing is enough.
    expectUnknown(run(writeResult('partial.json', { status: 0, result: { toRetrieve: [], toDelete: [], ignored: [] }, warnings: [] })));
  });

  it('U021: a non-zero status or exit code is an error, even with result arrays', () => {
    const arrays = { toDeploy: [], toRetrieve: [], toDelete: [], conflicts: [], ignored: [] };
    expectUnknown(run(writeResult('status1.json', { status: 1, result: arrays, message: 'boom' })));
    expectUnknown(run(writeResult('exit1.json', { status: 0, result: arrays, warnings: [] }), { FAKE_PREVIEW_EXIT: '1' }));
    expectUnknown(run(writeResult('nostatus.json', { result: arrays, warnings: [] })));
  });

  // CAPTURED from a Developer Edition scratch org at API 68.0 with the installed CLI, then
  // scrubbed (project-retrieve-preview-real.json). Real `ignored` entries for components that
  // exist only in the org carry `operation` and no `path`.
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
});
