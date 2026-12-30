/**
 * Which directories the Salesforce CLI writes nothing into because of `.forceignore`.
 *
 * Every expectation here was compared with the `ForceIgnore` class of
 * @salesforce/source-deploy-retrieve 13.14.5 (bundled with Salesforce CLI 2.161.16), asked
 * about the same directory trees. The outcome for a hidden directory is also what a real org
 * check saw: test/fixtures/sf-2.161.16/project-retrieve-start-hidden-output-dir-real.json.
 * These tests build real directories; nothing is mocked.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { forceIgnoredFiles, forceIgnoredDirectory } from '../../src/lib/forceignore.js';

let root;
let project;
const inProject = (...parts) => path.join(project, ...parts);
const forceignore = (text, dir = project) => fs.writeFileSync(path.join(dir, '.forceignore'), text);
const GENERATED = 'package.xml\n**/jsconfig.json\n**/.eslintrc.json\n**/__tests__/**\nnode_modules/\n';

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-forceignore-')));
  project = path.join(root, 'project');
  fs.mkdirSync(project);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('forceIgnoredDirectory', () => {
  it('U115: a plain directory of a project with the generated .forceignore is not excluded', () => {
    forceignore(GENERATED);
    expect(forceIgnoredDirectory(inProject('monitoring-backup', 'org-1', 'sfdt-batch-0001'))).toBeNull();
  });

  it('U115: a .forceignore that cannot be read excludes nothing, not even a hidden directory', () => {
    fs.mkdirSync(inProject('.forceignore'));
    expect(forceIgnoredDirectory(inProject('.hidden'))).toBeNull();
  });

  it('U115: a rule that matches only directories applies to the directory itself', () => {
    forceignore('backups/\n');
    expect(forceIgnoredDirectory(inProject('backups'))).toMatchObject({ reason: 'rule', relative: 'backups' });
  });

  it('U115: a directory with a path part that starts with a dot is excluded, whatever .forceignore says', () => {
    for (const text of [GENERATED, '']) {
      forceignore(text);
      for (const parts of [
        ['monitoring-backup', 'org-1', '.sfdt-batch-0001'],
        ['.backups', 'org-1', 'sfdt-batch-0001'],
        ['backups', '.hidden', 'org-1'],
      ]) {
        const verdict = forceIgnoredDirectory(inProject(...parts));
        expect(verdict, parts.join('/')).toMatchObject({
          reason: 'hidden',
          part: parts.find((p) => p.startsWith('.')),
          file: inProject('.forceignore'),
        });
      }
    }
  });

  it('U115: a directory a .forceignore rule matches is excluded', () => {
    for (const rule of [
      'monitoring-backup',
      'monitoring-backup/',
      '/monitoring-backup',
      '**/monitoring-backup/**',
      'monitoring-backup/**',
      'monitoring-*',
    ]) {
      forceignore(`${GENERATED}${rule}\n`);
      const verdict = forceIgnoredDirectory(inProject('monitoring-backup', 'org-1', 'sfdt-batch-0001'));
      expect(verdict, rule).toMatchObject({ reason: 'rule', file: inProject('.forceignore') });
      expect(verdict.relative).toBe('monitoring-backup/org-1/sfdt-batch-0001');
    }
  });

  it('U115: a rule that only matches files or other folders does not exclude the directory', () => {
    for (const rule of ['*.cls', '**/profiles/**', 'other-backup/', 'monitoring-backup/org-2/']) {
      forceignore(`${GENERATED}${rule}\n`);
      expect(forceIgnoredDirectory(inProject('monitoring-backup', 'org-1', 'sfdt-batch-0001')), rule).toBeNull();
    }
  });

  it('U115: without any .forceignore nothing is excluded, hidden or not', () => {
    expect(forceIgnoredDirectory(inProject('.backups', 'org-1', '.sfdt-batch-0001'))).toBeNull();
  });

  it('U115: the nearest .forceignore above the directory decides, and paths are read from where it is', () => {
    forceignore('project/monitoring-backup/\n', root);
    expect(forceIgnoredDirectory(inProject('monitoring-backup', 'org-1'))).toMatchObject({
      reason: 'rule',
      file: path.join(root, '.forceignore'),
      relative: 'project/monitoring-backup/org-1',
    });
    forceignore(GENERATED);
    expect(forceIgnoredDirectory(inProject('monitoring-backup', 'org-1'))).toBeNull();
  });

  it('U115: a hidden folder above the .forceignore does not count', () => {
    const hiddenProject = path.join(root, '.work', 'project');
    fs.mkdirSync(hiddenProject, { recursive: true });
    forceignore(GENERATED, hiddenProject);
    expect(forceIgnoredDirectory(path.join(hiddenProject, 'monitoring-backup', 'org-1'))).toBeNull();
  });

  it('U115: the other names the Salesforce CLI always skips exclude a directory too', () => {
    forceignore(GENERATED);
    expect(forceIgnoredDirectory(inProject('backups.dup', 'org-1'))).toMatchObject({ reason: 'reserved', part: 'backups.dup' });
    expect(forceIgnoredDirectory(inProject('package2-descriptor.json', 'org-1'))).toMatchObject({ reason: 'reserved' });
  });

  it('G10: says of a file whether the rules exclude it, on the path relative to the .forceignore', () => {
    const at = inProject('monitoring-backup', 'org-1');
    expect(forceIgnoredFiles(at)('classes/A.cls')).toBe(false);
    forceignore('monitoring-backup/org-1/classes/A.cls\n**/fields/**\n**/C.cls/\n');
    const excludes = forceIgnoredFiles(at);
    expect(['classes/A.cls', 'classes/B.cls', 'classes/C.cls', 'objects/X/fields/Y.field-meta.xml'].map(excludes)).toEqual([true, false, true, true]);
  });
});
