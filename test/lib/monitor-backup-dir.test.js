/**
 * Where a backup may land, checked on the real filesystem.
 *
 * `resolveBackupDir` promises a directory inside the project and outside its package
 * directories. A path that only LOOKS like that is not enough: a write follows symbolic
 * links, so the check has to be made on where the path leads. A link that leads to an ordinary
 * folder of the project is refused as well: the Salesforce CLI does not write through it.
 * These tests build real directories and links; nothing here is mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveBackupDir } from '../../src/lib/monitor-runner.js';

let root;
let projectRoot;
const inProject = (...parts) => path.join(projectRoot, ...parts);
const config = (backupDir, extra = {}) => ({
  _projectRoot: projectRoot,
  packageDirectories: [{ path: 'force-app', default: true }],
  ...(backupDir === undefined ? {} : { monitoring: { backupDir } }),
  ...extra,
});

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-backup-dir-')));
  projectRoot = path.join(root, 'project');
  fs.mkdirSync(inProject('force-app', 'main', 'default'), { recursive: true });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('resolveBackupDir and .forceignore', () => {
  // The Salesforce CLI writes nothing into a directory that .forceignore excludes and still
  // reports success (test/fixtures/sf-2.161.16/project-retrieve-start-hidden-output-dir-real.json,
  // captured from an org). A project made by `sf project generate` always has a .forceignore.
  const forceignore = (text) => fs.writeFileSync(inProject('.forceignore'), text);

  it('U115: a backup directory with a path part that starts with a dot is refused', () => {
    forceignore('package.xml\n');
    for (const dir of ['.backups', 'backups/.hidden', '.sfdt/backups']) {
      const refusal = (() => {
        try {
          resolveBackupDir('dev', config(dir));
          return null;
        } catch (err) {
          return err.message;
        }
      })();
      expect(refusal, dir).toMatch(/monitoring\.backupDir/);
      expect(refusal, dir).toMatch(/starts with a dot/);
      expect(refusal, dir).toMatch(/writes nothing/);
      expect(refusal, dir).toContain(`"${dir}"`);
    }
  });

  it('U115: a backup directory that .forceignore excludes is refused, with the file named', () => {
    for (const rule of ['monitoring-backup', 'monitoring-backup/', '**/monitoring-backup/**']) {
      forceignore(`package.xml\n${rule}\n`);
      expect(() => resolveBackupDir('dev', config()), rule).toThrow(/monitoring\.backupDir.*\.forceignore.*writes nothing/s);
    }
    forceignore('package.xml\nbackups/org\n');
    expect(() => resolveBackupDir('dev', config('backups/org'))).toThrow(/\.forceignore/);
  });

  it('U115: a backup directory .forceignore does not match is accepted', () => {
    forceignore('package.xml\n**/profiles/**\nother-backup/\n');
    expect(resolveBackupDir('dev', config()).outDir).toContain(inProject('monitoring-backup', 'dev-'));
  });

  it('U115: the folder the backup itself creates never starts with a dot, whatever the org is called', () => {
    forceignore('package.xml\n');
    const { outDir } = resolveBackupDir('.hidden-alias', config());
    expect(path.relative(projectRoot, outDir).split(path.sep).filter((part) => part.startsWith('.'))).toEqual([]);
  });

  it('U115: a .forceignore above the project applies as well, and the refusal names the file', () => {
    // No .forceignore in the project: the Salesforce CLI goes on looking above it.
    fs.writeFileSync(path.join(root, '.forceignore'), 'package.xml\n');
    const refusalOf = (cfg) => {
      try {
        resolveBackupDir('dev', cfg);
        return null;
      } catch (err) {
        return err.message;
      }
    };
    const hidden = refusalOf(config('.backups'));
    expect(hidden).toMatch(/starts with a dot/);
    expect(hidden).toContain(path.join('..', '.forceignore'));
    expect(refusalOf(config())).toBeNull();

    fs.writeFileSync(path.join(root, '.forceignore'), 'project/monitoring-backup\n');
    const ruled = refusalOf(config());
    expect(ruled).toMatch(/is excluded by/);
    expect(ruled).toContain(path.join('..', '.forceignore'));
  });

  it('U115: a dot in the path above the folder that holds the .forceignore is not a reason to refuse', () => {
    const hiddenProject = path.join(root, '.work', 'project');
    fs.mkdirSync(path.join(hiddenProject, 'force-app'), { recursive: true });
    fs.writeFileSync(path.join(hiddenProject, '.forceignore'), 'package.xml\n');
    const { outDir } = resolveBackupDir('dev', { ...config(), _projectRoot: hiddenProject });
    expect(outDir).toContain(path.join(hiddenProject, 'monitoring-backup', 'dev-'));
  });

  it('U115: without a .forceignore the Salesforce CLI excludes nothing, so a hidden backup directory is accepted', () => {
    expect(resolveBackupDir('dev', config('.backups')).outDir).toContain(inProject('.backups', 'dev-'));
  });
});

describe('resolveBackupDir and a folder that is already there', () => {
  // The folder name carries the time to the millisecond, so the clock is held still.
  const outDir = () => inProject('monitoring-backup', 'dev-2026-12-21T00-00-00-000Z');
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-21T00:00:00.000Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('U115: a backup folder that already holds something is refused', () => {
    fs.mkdirSync(path.join(outDir(), 'sfdt-batch-0001', 'ApexClass'), { recursive: true });
    expect(() => resolveBackupDir('dev', config())).toThrow(/already exists and is not empty/);
    expect(fs.existsSync(path.join(outDir(), 'sfdt-batch-0001', 'ApexClass'))).toBe(true);
  });

  it('U115: a backup folder that is there and empty, or not there, is accepted', () => {
    expect(resolveBackupDir('dev', config()).outDir).toBe(outDir());
    fs.mkdirSync(outDir(), { recursive: true });
    expect(resolveBackupDir('dev', config()).outDir).toBe(outDir());
  });
});

describe('resolveBackupDir on a real directory tree', () => {
  it('U116: a plain folder of the project is accepted, whether or not it exists yet', () => {
    expect(resolveBackupDir('dev', config()).outDir).toMatch(
      new RegExp(`^${inProject('monitoring-backup').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}[\\\\/]dev-\\d{4}-`),
    );
    fs.mkdirSync(inProject('backups'));
    const { projectRoot: cwd, outDir } = resolveBackupDir('dev', config('backups'));
    expect(cwd).toBe(projectRoot);
    expect(path.dirname(outDir)).toBe(inProject('backups'));
    expect(path.dirname(resolveBackupDir('dev', config('not/there/yet')).outDir)).toBe(inProject('not', 'there', 'yet'));
  });

  it('U116: a symlink into a package directory is refused', () => {
    fs.symlinkSync(path.join('force-app', 'main', 'default'), inProject('backups'), 'dir');
    expect(() => resolveBackupDir('dev', config('backups'))).toThrow(/monitoring\.backupDir.*symbolic link.*package directory "force-app"/s);
  });

  it('U116: a symlink to the package directory itself is refused', () => {
    fs.symlinkSync('force-app', inProject('backups'), 'dir');
    expect(() => resolveBackupDir('dev', config('backups'))).toThrow(/package directory "force-app"/);
  });

  it('U116: a folder below a symlinked parent is checked where the parent leads', () => {
    fs.symlinkSync('force-app', inProject('store'), 'dir');
    expect(() => resolveBackupDir('dev', config('store/backups/org'))).toThrow(/symbolic link.*package directory "force-app"/s);
  });

  it('U116: a chain of symlinks is followed to its end', () => {
    fs.symlinkSync(path.join('force-app', 'main'), inProject('second'), 'dir');
    fs.symlinkSync('second', inProject('first'), 'dir');
    expect(() => resolveBackupDir('dev', config('first'))).toThrow(/package directory "force-app"/);
  });

  it('U116: a symlink out of the project is refused', () => {
    fs.mkdirSync(path.join(root, 'outside'));
    fs.symlinkSync(path.join(root, 'outside'), inProject('backups'), 'dir');
    expect(() => resolveBackupDir('dev', config('backups'))).toThrow(/monitoring\.backupDir.*symbolic link.*inside the project/s);
    fs.symlinkSync(path.join('..', 'outside'), inProject('relative-link'), 'dir');
    expect(() => resolveBackupDir('dev', config('relative-link/deeper'))).toThrow(/inside the project/);
  });

  it('U116: a symlink that leads nowhere is refused, because nobody can say where the files would land', () => {
    fs.symlinkSync(path.join('force-app', 'later'), inProject('backups'), 'dir');
    expect(() => resolveBackupDir('dev', config('backups'))).toThrow(/monitoring\.backupDir.*symbolic link/s);
    expect(() => resolveBackupDir('dev', config('backups/deeper'))).toThrow(/monitoring\.backupDir.*symbolic link/s);
  });

  it('U116: a symlink that loops is refused', () => {
    fs.symlinkSync('b', inProject('a'), 'dir');
    fs.symlinkSync('a', inProject('b'), 'dir');
    expect(() => resolveBackupDir('dev', config('a'))).toThrow(/monitoring\.backupDir.*symbolic link/s);
  });

  it('U116: a package directory that is itself a symlink is compared by where it leads', () => {
    // sfdx-project.json names "linked-app"; on disk that is real-src. A backup into real-src
    // would land in the package directory although the two names share nothing.
    fs.mkdirSync(inProject('real-src'));
    fs.symlinkSync('real-src', inProject('linked-app'), 'dir');
    const cfg = config('real-src/backups', { packageDirectories: [{ path: 'linked-app' }] });
    expect(() => resolveBackupDir('dev', cfg)).toThrow(/package directory "linked-app"/);
  });

  // Where a link leads does not matter to the Salesforce CLI's file writer: it refuses to write
  // through any symbolic link below the project directory (source-deploy-retrieve 13.14.5,
  // StandardWriter), so a backup into such a directory would fail on every retrieve.
  it('U116: a symlink to a plain folder of the project is refused, with the link named', () => {
    fs.mkdirSync(inProject('archive', 'org'), { recursive: true });
    fs.symlinkSync(path.join('archive', 'org'), inProject('backups'), 'dir');
    const refusal = (() => {
      try {
        resolveBackupDir('dev', config('backups'));
        return null;
      } catch (err) {
        return err.message;
      }
    })();
    expect(refusal).toMatch(/monitoring\.backupDir \("backups"\)/);
    expect(refusal).toMatch(/symbolic link/);
    expect(refusal).toMatch(/does not write/);
    expect(refusal).toContain(inProject('archive', 'org'));
    // The folder under its real name is fine.
    expect(path.dirname(resolveBackupDir('dev', config('archive/org')).outDir)).toBe(inProject('archive', 'org'));
  });

  it('U116: a folder below a symlink to a plain folder of the project is refused, whether or not it exists yet', () => {
    fs.mkdirSync(inProject('archive', 'there'), { recursive: true });
    fs.symlinkSync('archive', inProject('store'), 'dir');
    for (const dir of ['store/there', 'store/not/there/yet']) {
      expect(() => resolveBackupDir('dev', config(dir)), dir).toThrow(/monitoring\.backupDir.*symbolic link.*"store"/s);
    }
  });

  it('U116: a timestamped backup folder that is itself a symlink is refused', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-21T00:00:00.000Z'));
    try {
      fs.mkdirSync(inProject('elsewhere'));
      fs.mkdirSync(inProject('monitoring-backup'));
      fs.symlinkSync(path.join('..', 'elsewhere'), inProject('monitoring-backup', 'dev-2026-12-21T00-00-00-000Z'), 'dir');
      expect(() => resolveBackupDir('dev', config())).toThrow(/symbolic link/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('U116: a project that is itself reached through a symlink is not refused for that', () => {
    fs.symlinkSync(projectRoot, path.join(root, 'checkout'), 'dir');
    const viaLink = path.join(root, 'checkout');
    const { projectRoot: cwd, outDir } = resolveBackupDir('dev', { ...config('backups'), _projectRoot: viaLink });
    expect(cwd).toBe(viaLink);
    expect(path.dirname(outDir)).toBe(path.join(viaLink, 'backups'));
    // The package directory is still found through the same link.
    expect(() => resolveBackupDir('dev', { ...config('force-app/x'), _projectRoot: viaLink })).toThrow(/package directory/);
  });
});
