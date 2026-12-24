/**
 * The stand-in for the Salesforce CLI (test/helpers/fake-sf-cli.mjs) answers the way the real
 * one did in a live org check, in the two places where a too-friendly stand-in hid a defect:
 *
 * - `project retrieve start --output-dir` into a directory that .forceignore excludes: the real
 *   CLI exits 0 with success true, files [] and writes nothing.
 * - `data update record --values`: the real CLI drops paired double quotes, so a JSON value has
 *   to be wrapped in single quotes to reach the org as an object.
 *
 * The expected answers are the captured ones in test/fixtures/sf-2.161.16/*-real.json.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createFakeSfProject, NAMED_ORG, NAMED_ORG_ID } from '../helpers/fake-sf.js';

const readFixture = (name) =>
  JSON.parse(fs.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}`, import.meta.url), 'utf8'));
const HIDDEN = readFixture('project-retrieve-start-hidden-output-dir-real.json');
const WRITTEN = readFixture('project-retrieve-start-output-dir-real.json');
const SOURCE_CONFLICT = readFixture('project-retrieve-start-source-conflict-error-real.json');
const METADATA_AS_TEXT = readFixture('data-update-record-metadata-string-real.json');

let project;
beforeEach(() => {
  project = createFakeSfProject();
});
afterEach(() => project?.cleanup());

const sf = (...args) => {
  const res = spawnSync('sf', args, { cwd: project.dir, encoding: 'utf8', env: project.env() });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { ...res, json };
};
const retrieveInto = (dir) =>
  sf('project', 'retrieve', 'start', '--metadata', 'ApexClass:Alpha', '--target-org', NAMED_ORG, '--output-dir', dir, '--json');
const updateFlowDefinition = (values) =>
  sf(
    'data', 'update', 'record', '--use-tooling-api', '--sobject', 'FlowDefinition',
    '--record-id', '300000000000001AAA', '--values', values, '--target-org', NAMED_ORG, '--json',
  );

describe('stand-in: sf project retrieve start --output-dir', () => {
  it('U115: a retrieve into a plain directory writes the files and lists them, with the keys of the captured result', () => {
    const res = retrieveInto('backups/one');
    expect(res.status, res.stderr).toBe(0);
    expect(Object.keys(res.json).sort()).toEqual(Object.keys(WRITTEN).sort());
    expect(Object.keys(res.json.result).sort()).toEqual(Object.keys(WRITTEN.result).sort());
    expect(res.json.result.files).toHaveLength(1);
    expect(Object.keys(res.json.result.files[0]).sort()).toEqual(Object.keys(WRITTEN.result.files[0]).sort());
    expect(fs.existsSync(res.json.result.files[0].filePath)).toBe(true);
    expect(project.filesUnder('backups')).toHaveLength(1);
  });

  it('U115: a retrieve into a hidden directory exits 0, reports success and writes nothing, like the captured result', () => {
    for (const dir of ['.backups/one', 'backups/.one', path.join('backups', 'one', '.sfdt-batch-0001')]) {
      const res = retrieveInto(dir);
      expect(res.status, res.stderr).toBe(0);
      expect(Object.keys(res.json.result).sort()).toEqual(Object.keys(HIDDEN.result).sort());
      // What the captured answer says, field by field.
      for (const key of ['done', 'status', 'success', 'messages', 'files']) {
        expect(res.json.result[key], `${dir}: ${key}`).toEqual(HIDDEN.result[key]);
      }
      expect(res.json.status).toBe(HIDDEN.status);
      // The org did return the component: only the writing was skipped.
      expect(res.json.result.fileProperties.map((p) => p.fullName)).toEqual(['Alpha']);
      expect(project.filesUnder(dir.split(path.sep)[0])).toEqual([]);
    }
  });

  it('U115: a retrieve into a directory that .forceignore lists writes nothing either', () => {
    fs.appendFileSync(path.join(project.dir, '.forceignore'), 'backups\n');
    const res = retrieveInto('backups/one');
    expect(res.status, res.stderr).toBe(0);
    expect(res.json.result).toMatchObject({ success: true, status: 'Succeeded', files: [] });
    expect(project.filesUnder('backups')).toEqual([]);
  });

  it('U115: in a project with no .forceignore nothing is excluded, hidden or not', () => {
    // source-deploy-retrieve 13.14.5 applies its built-in exclusions only when it finds a .forceignore.
    fs.rmSync(path.join(project.dir, '.forceignore'));
    const res = retrieveInto('.backups/one');
    expect(res.status, res.stderr).toBe(0);
    expect(res.json.result.files).toHaveLength(1);
    expect(project.filesUnder('.backups')).toHaveLength(1);
  });
});

describe('stand-in: sf project retrieve start in a project whose source conflicts with the org', () => {
  const retrieve = (...extra) =>
    sf(
      'project', 'retrieve', 'start', '--metadata', 'ApexClass:Alpha', '--metadata', 'ApexClass:Beta',
      '--target-org', NAMED_ORG, '--output-dir', 'copy', '--json', ...extra,
    );
  const LOCAL = ['force-app', 'main', 'default', 'ApexClass', 'Alpha.retrieved.json'];
  beforeEach(() => {
    const local = path.join(project.dir, ...LOCAL);
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, 'my local change');
    project.setState({ sourceConflicts: ['ApexClass:Alpha'] });
  });

  it('U115: without --ignore-conflicts it fails with the captured error and writes nothing', () => {
    const res = retrieve();
    expect(res.status).toBe(SOURCE_CONFLICT.exitCode);
    expect(Object.keys(res.json)).toEqual(Object.keys(SOURCE_CONFLICT));
    expect(res.json).toMatchObject({ name: 'SourceConflictError', message: '1 conflicts detected', exitCode: 1, status: 1 });
    expect(res.json.data).toEqual([
      { state: 'Conflict', fullName: 'Alpha', type: 'ApexClass', filePath: path.join(project.dir, ...LOCAL) },
    ]);
    expect(project.filesUnder('copy')).toEqual([]);
  });

  it('U115: with --ignore-conflicts it writes every file, and the conflict is gone from the project it ran in', () => {
    // What a live check showed: the org's version now counts as retrieved, although the source never got it.
    const res = retrieve('--ignore-conflicts');
    expect(res.status, res.stderr + res.stdout).toBe(0);
    expect(project.filesUnder('copy')).toHaveLength(2);
    expect(fs.readFileSync(path.join(project.dir, ...LOCAL), 'utf8')).toBe('my local change');

    expect(retrieve().status).toBe(0);
  });

  it('U115: in a project without a local file for the component there is no conflict', () => {
    fs.rmSync(path.join(project.dir, ...LOCAL));
    expect(retrieve().status).toBe(0);
  });
});

describe('stand-in: the source-tracking store of sf project retrieve start', () => {
  it('U115: a retrieve into an --output-dir records the components as retrieved in the project it runs in', () => {
    const store = path.join('.sf', 'orgs', NAMED_ORG_ID, 'localSourceTracking');
    expect(project.filesUnder(store)).toEqual([]);
    expect(retrieveInto('copy').status).toBe(0);
    expect(project.filesUnder(store)).toEqual([encodeURIComponent('ApexClass:Alpha')]);
  });
});

describe('stand-in: sf data update record --values', () => {
  it('U150: Metadata as bare JSON reaches the org as text and is refused with the captured error', () => {
    const res = updateFlowDefinition('Metadata={"activeVersionNumber":0}');
    expect(res.status).toBe(METADATA_AS_TEXT.exitCode);
    expect(res.json).toEqual(METADATA_AS_TEXT);
  });

  it('U150: the text the org is sent follows the value, as the double quotes are dropped', () => {
    const res = updateFlowDefinition('Metadata={"activeVersionNumber":3}');
    expect(res.status).toBe(1);
    expect(res.json.name).toBe('JSON_PARSER_ERROR');
    expect(res.json.message).toContain('VALUE_STRING value {activeVersionNumber:3}');
  });

  it('U150: Metadata as JSON inside single quotes reaches the org as an object and is accepted', () => {
    const res = updateFlowDefinition('Metadata=\'{"activeVersionNumber":0}\'');
    expect(res.status, res.stdout + res.stderr).toBe(0);
    // The keys the real command returned: errors, id, success.
    expect(res.json.result).toEqual({ id: '300000000000001AAA', success: true, errors: [] });
  });
});
