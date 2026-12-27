import { describe, it, expect } from 'vitest';
import os from 'os';
import path from 'path';
import { buildSourceDirArgs, normalizePackageDirs, packageDiffPaths, packageDiffScope, isUnderFolders } from '../../src/lib/source-dirs.js';

describe('buildSourceDirArgs', () => {
  it('builds args from packageDirectories', () => {
    const config = {
      packageDirectories: [
        { name: 'core', path: 'force-app/main/default' },
        { name: 'marketing', path: 'force-app/marketing' },
      ],
    };
    expect(buildSourceDirArgs(config)).toEqual([
      '--source-dir', 'force-app/main/default',
      '--source-dir', 'force-app/marketing',
    ]);
  });

  it('falls back to defaultSourcePath when packageDirectories is empty', () => {
    expect(buildSourceDirArgs({ packageDirectories: [], defaultSourcePath: 'src/main' }))
      .toEqual(['--source-dir', 'src/main']);
  });

  it('falls back to the conventional default when nothing is configured', () => {
    expect(buildSourceDirArgs({})).toEqual(['--source-dir', 'force-app/main/default']);
  });
});

describe('packageDiffPaths', () => {
  const root = path.join(os.tmpdir(), 'proj');
  const paths = (dirs, extra = {}) =>
    packageDiffPaths({ _projectRoot: root, packageDirectories: dirs.map((p) => ({ path: p })), ...extra });

  it('I153: every package directory is a path of its own, whole, not cut to its first folder', () => {
    expect(paths(['force-app', 'pkg2'])).toEqual(['force-app/', 'pkg2/']);
    expect(paths(['packages/a', 'packages/b'])).toEqual(['packages/a/', 'packages/b/']);
  });

  it('I153: a trailing slash, "./", Windows separators, spaces and accents give the folder git prints', () => {
    expect(paths(['force-app/', './pkg2', 'packages\\b\\', 'mes paquets/facturé'])).toEqual([
      'force-app/',
      'pkg2/',
      'packages/b/',
      'mes paquets/facturé/',
    ]);
    expect(paths(['pkg2', 'pkg2/', './pkg2'])).toEqual(['pkg2/']);
  });

  it('I153: "." is the whole project', () => {
    expect(paths(['.'])).toEqual(['.']);
    expect(paths(['./'])).toEqual(['.']);
  });

  it('I153: without a package directory the scope stays the top folder of the default source path', () => {
    expect(paths([], { defaultSourcePath: 'src/main/default' })).toEqual(['src/']);
    expect(paths([], { defaultSourcePath: './src\\main' })).toEqual(['src/']);
    expect(paths(['src', 'extra'], { defaultSourcePath: 'src/main/default' })).toEqual(['src/', 'extra/']);
    expect(packageDiffPaths({ _projectRoot: root })).toEqual(['force-app/']);
  });

  it('I153: a given list of packages replaces the configured ones', () => {
    const config = { _projectRoot: root, packageDirectories: [{ path: 'force-app' }, { path: 'pkg2' }] };
    expect(packageDiffPaths(config, [{ path: 'pkg2' }])).toEqual(['pkg2/']);
  });

  it('I153: a package directory outside the project is refused, not skipped', () => {
    expect(() => paths(['force-app', '../shared'])).toThrow(/outside the project/);
  });

  it('I153: the quality gate and the manifest read the package directories through one function', () => {
    const config = { _projectRoot: root, packageDirectories: [{ path: './force-app/' }, { path: 'packages\\b' }] };
    expect(normalizePackageDirs(config)).toEqual(['force-app', 'packages/b']);
    expect(packageDiffPaths(config)).toEqual(['force-app/', 'packages/b/']);
  });

  it('I153: works without a project root in the config', () => {
    expect(packageDiffPaths({ packageDirectories: [{ path: 'force-app' }, { path: 'pkg2/' }] })).toEqual(['force-app/', 'pkg2/']);
  });
});

describe('packageDiffScope', () => {
  const root = path.join(os.tmpdir(), 'proj');
  const scope = (dirs, extra = {}) =>
    packageDiffScope({ _projectRoot: root, packageDirectories: dirs.map((p) => ({ path: p })), ...extra });

  it('I153: with every package directory inside the project it is packageDiffPaths and no warning', () => {
    expect(scope(['force-app', 'packages\\b'])).toEqual({ paths: ['force-app/', 'packages/b/'], warnings: [], leftOut: [] });
    expect(scope([], { defaultSourcePath: 'src/main/default' })).toEqual({ paths: ['src/'], warnings: [], leftOut: [] });
  });

  it('I153: a package directory outside the project is left out with one warning that names it', () => {
    expect(scope(['force-app', '../shared', 'pkg2'])).toEqual({
      paths: ['force-app/', 'pkg2/'],
      warnings: [
        'The package directory "../shared" is outside the project folder: changes there are not compared, and components it holds are not deleted.',
      ],
      leftOut: ['../shared/'],
    });
    expect(scope(['force-app', '../shared', '..\\other']).warnings).toEqual([
      'The package directories "../shared", "..\\other" are outside the project folder: changes there are not compared, and components they hold are not deleted.',
    ]);
  });

  it('I153: the directories left out come back as project-relative paths, also when one package is asked for', () => {
    expect(scope(['force-app', './../shared/', '..\\other', '../shared']).leftOut).toEqual(['../shared/', '../other/']);
    const config = { _projectRoot: root, packageDirectories: [{ path: 'force-app' }, { path: '../shared' }, { path: 'pkg2' }] };
    expect(packageDiffScope(config, [config.packageDirectories[2]])).toEqual({ paths: ['pkg2/'], warnings: [], leftOut: ['../shared/'] });
  });

  it('I153: when no package directory is inside the project it stops and says so', () => {
    expect(() => scope(['../shared'])).toThrow(
      `No package directory to compare is inside the project folder (${root}): "../shared" is outside it.`,
    );
    const config = { _projectRoot: root, packageDirectories: [{ path: 'force-app' }, { path: '../shared' }] };
    expect(() => packageDiffScope(config, [{ path: '../shared' }])).toThrow(/No package directory to compare is inside the project folder/);
    expect(() => scope([], { defaultSourcePath: '../elsewhere/main' })).toThrow(/outside the project root/);
  });

  it('I153: the quality gate still refuses a package directory outside the project', () => {
    expect(() => normalizePackageDirs({ _projectRoot: root, packageDirectories: [{ path: 'force-app' }, { path: '../shared' }] })).toThrow(
      /package directory "\.\.\/shared" is outside the project root/,
    );
  });
});

describe('isUnderFolders', () => {
  it('I153: matches whole folders from the start of the path', () => {
    expect(isUnderFolders(['pkg'], 'pkg/classes/A.cls')).toBe(true);
    expect(isUnderFolders(['pkg'], 'pkg2/classes/A.cls')).toBe(false);
    expect(isUnderFolders(['force-app'], 'x/force-app/classes/A.cls')).toBe(false);
    expect(isUnderFolders(['packages/a'], 'packages/not-a-package/classes/A.cls')).toBe(false);
    expect(isUnderFolders(['packages/a/'], 'packages/a/classes/A.cls')).toBe(true);
    expect(isUnderFolders(['mes paquets/facturé'], 'mes paquets/facturé/classes/A.cls')).toBe(true);
    expect(isUnderFolders(['.'], 'anything/at/all.cls')).toBe(true);
    expect(isUnderFolders([], 'force-app/classes/A.cls')).toBe(false);
  });
});
