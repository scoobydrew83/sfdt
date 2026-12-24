import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';

import {
  readFileInProject,
  readFileContained,
  writeFileContained,
  writeFileAtomicContained,
  ensureDirContained,
  openFileContainedForWrite,
  resolveForExternalRead,
  resolveInProject,
} from '../../src/lib/safe-path.js';

// Real files, real symlinks, no mocks. A mocked fs cannot tell you whether readFile follows a
// link — which is exactly the property that made lexical containment insufficient here.

let tmp;
let project;
let secretPath;

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-safe-path-'));
  project = path.join(tmp, 'project');
  await fs.ensureDir(path.join(project, 'logs'));

  // Stands in for ~/.sfdx/<user>.json or ~/.aws/credentials — outside the project.
  secretPath = path.join(tmp, 'secrets.json');
  // A canary, deliberately NOT shaped like a real credential. The test only needs a string it
  // can prove never came back; giving it a Salesforce session-id shape adds nothing and trips
  // secret scanners on every commit.
  await fs.writeJson(secretPath, { note: 'CANARY-MUST-NOT-BE-READ' });

  await fs.writeFile(path.join(project, 'logs', 'real.log'), 'ordinary log content\n');
});

afterAll(async () => {
  await fs.remove(tmp);
});

describe('readFileInProject / readFileContained', () => {
  it('reads an ordinary in-project file', async () => {
    await expect(readFileInProject(project, 'logs/real.log')).resolves.toContain('ordinary log');
  });

  it('refuses an absolute path', async () => {
    await expect(readFileInProject(project, secretPath)).rejects.toThrow(/absolute paths/);
  });

  it('refuses a traversing path', async () => {
    await expect(readFileInProject(project, '../secrets.json')).rejects.toThrow(/segments are not allowed|outside the project/);
  });

  // The actual M-1 primitive: a symlink planted INSIDE the project, whose lexical path is
  // impeccably contained, pointing at a file outside it. resolveInProject alone accepts this.
  it('refuses a symlinked leaf pointing outside the project', async () => {
    const link = path.join(project, 'logs', 'deploy.log');
    await fs.remove(link);
    await fs.symlink(secretPath, link);

    // The lexical guard is happy — which is precisely the gap.
    expect(resolveInProject(project, 'logs/deploy.log')).toBe(link);

    await expect(readFileInProject(project, 'logs/deploy.log')).rejects.toThrow(
      /symlinks are not allowed|outside the project/,
    );
  });

  it('refuses a symlinked leaf via the already-resolved entry point too', async () => {
    const link = path.join(project, 'logs', 'deploy.log');
    await expect(readFileContained(project, link, { label: 'log' })).rejects.toThrow(
      /symlinks are not allowed|outside the project/,
    );
  });

  // O_NOFOLLOW only refuses a symlinked LEAF; a symlinked parent directory opens normally.
  // The realpath containment re-check is what covers this one.
  it('refuses a file reached through a symlinked parent directory', async () => {
    const outsideDir = path.join(tmp, 'outside');
    await fs.ensureDir(outsideDir);
    await fs.writeFile(path.join(outsideDir, 'note.txt'), 'outside content\n');
    await fs.symlink(outsideDir, path.join(project, 'linkdir'));

    await expect(readFileInProject(project, 'linkdir/note.txt')).rejects.toThrow(/outside the project/);
  });

  // Writes need the same guard: lexical containment stops `../` but not a symlink, and a
  // committed `changelogs/pkg.md -> ~/.zshrc` arrives with the clone.
  describe('writeFileContained', () => {
    it('writes an ordinary in-project file', async () => {
      await writeFileContained(project, path.join(project, 'notes.md'), 'hello\n');
      await expect(fs.readFile(path.join(project, 'notes.md'), 'utf8')).resolves.toBe('hello\n');
    });

    it('refuses to write through a symlink pointing outside the project', async () => {
      const target = path.join(tmp, 'victim-rc');
      await fs.writeFile(target, 'ORIGINAL\n');
      const link = path.join(project, 'hijack.md');
      await fs.remove(link);
      await fs.symlink(target, link);

      await expect(writeFileContained(project, link, 'PWNED\n')).rejects.toThrow(
        /symlinks are not allowed|outside the project/,
      );
      // The point of the test: the target must be untouched.
      await expect(fs.readFile(target, 'utf8')).resolves.toBe('ORIGINAL\n');
    });

    it('refuses a write whose parent directory is a symlink out of the project', async () => {
      await expect(
        writeFileContained(project, path.join(project, 'linkdir', 'new.txt'), 'x'),
      ).rejects.toThrow(/outside the project/);
    });
  });

  describe('writeFileAtomicContained', () => {
    it('G06: replaces a file in one step, with the mode asked for, and leaves no temporary file', async () => {
      const dir = path.join(project, 'atomic');
      await fs.ensureDir(dir);
      const file = path.join(dir, 'x.json');
      await fs.writeFile(file, 'old', { mode: 0o644 });
      await writeFileAtomicContained(project, file, 'new', { mode: 0o600 });
      expect(await fs.readFile(file, 'utf8')).toBe('new');
      if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
      expect(await fs.readdir(dir)).toEqual(['x.json']);
    });

    it('G06: refuses a symlinked file or parent folder and leaves the target alone', async () => {
      const target = path.join(tmp, 'atomic-victim');
      await fs.writeFile(target, 'ORIGINAL');
      const link = path.join(project, 'atomic-link');
      await fs.symlink(target, link);
      await expect(writeFileAtomicContained(project, link, 'x')).rejects.toThrow(/symlinks are not allowed/);
      expect(await fs.readFile(target, 'utf8')).toBe('ORIGINAL');
      const outside = path.join(tmp, 'atomic-outside');
      await fs.ensureDir(outside);
      await fs.symlink(outside, path.join(project, 'atomic-linkdir'));
      await expect(writeFileAtomicContained(project, path.join(project, 'atomic-linkdir', 'new.txt'), 'x')).rejects.toThrow(/outside the project/);
      expect(await fs.readdir(outside)).toEqual([]);
      await expect(writeFileAtomicContained(project, target, 'x')).rejects.toThrow(/outside the project/);
    });
  });

  describe('ensureDirContained', () => {
    it('G06: creates nested folders inside the project', async () => {
      await ensureDirContained(project, path.join(project, 'made', 'a', 'b'), { mode: 0o700 });
      expect((await fs.stat(path.join(project, 'made', 'a', 'b'))).isDirectory()).toBe(true);
    });

    it('G06: creates nothing through a link out of the project, dangling or not', async () => {
      const outside = path.join(tmp, 'mkdir-outside');
      await fs.ensureDir(outside);
      await fs.symlink(outside, path.join(project, 'mkdir-link'));
      await expect(ensureDirContained(project, path.join(project, 'mkdir-link', 'a', 'b'))).rejects.toThrow(/outside the project/);
      expect(await fs.readdir(outside)).toEqual([]);
      await fs.symlink(path.join(tmp, 'not-there'), path.join(project, 'mkdir-dangling'));
      await expect(ensureDirContained(project, path.join(project, 'mkdir-dangling', 'a'))).rejects.toThrow(/outside the project|symlinks are not allowed/);
      expect(await fs.pathExists(path.join(tmp, 'not-there'))).toBe(false);
    });
  });

  // The streaming counterpart (the `sfdt data load` mapped-CSV copy). Tested directly, not only
  // through its one caller: a regression in the fd path would otherwise hide behind CSV details.
  describe('openFileContainedForWrite', () => {
    it('returns a writable fd for an ordinary in-project file', async () => {
      const target = path.join(project, 'streamed.csv');
      const fd = await openFileContainedForWrite(project, target);
      try {
        await fs.write(fd, 'Name\nAcme\n');
      } finally {
        await fs.close(fd);
      }
      await expect(fs.readFile(target, 'utf8')).resolves.toBe('Name\nAcme\n');
    });

    it('refuses a symlinked leaf and leaves the target untouched', async () => {
      const target = path.join(tmp, 'victim-stream');
      await fs.writeFile(target, 'ORIGINAL\n');
      const link = path.join(project, 'hijack.csv');
      await fs.remove(link);
      await fs.symlink(target, link);

      await expect(openFileContainedForWrite(project, link)).rejects.toThrow(/symlinks are not allowed/);
      await expect(fs.readFile(target, 'utf8')).resolves.toBe('ORIGINAL\n');
    });

    it('refuses a parent directory that is a symlink out of the project', async () => {
      await expect(
        openFileContainedForWrite(project, path.join(project, 'linkdir', 'new.csv')),
      ).rejects.toThrow(/outside the project/);
    });
  });

  // Several roots: the manifest-viewer route allows a file under manifestDir OR logDir. That
  // rule is why the route kept a hand-written copy of this guard; the helper takes an array so
  // there is one implementation again.
  describe('multiple roots', () => {
    it('accepts a file under either root', async () => {
      const other = path.join(tmp, 'second-root');
      await fs.ensureDir(other);
      await fs.writeFile(path.join(other, 'ok.xml'), '<x/>\n');

      await expect(readFileContained([project, other], path.join(other, 'ok.xml'))).resolves.toContain('<x/>');
      await expect(readFileContained([project, other], path.join(project, 'logs', 'real.log'))).resolves.toContain('ordinary log');
    });

    it('still refuses a path under neither', async () => {
      const other = path.join(tmp, 'second-root');
      await expect(readFileContained([project, other], secretPath)).rejects.toThrow(/outside the project/);
    });
  });

  // A missing file and an escaping one are both refusals, but callers map them to 404 and 403.
  // Reporting "resolves outside the project" for a mistyped filename sent operators hunting a
  // security problem that was not there.
  it('reports a missing file as ENOENT, not as a containment failure', async () => {
    await expect(readFileInProject(project, 'logs/nope.log')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  // A path handed to an EXTERNAL reader (`sf apex run --file`, the CI script env vars) cannot
  // use O_NOFOLLOW, because this process never opens it. Physical containment has to be proven
  // before handing it over — otherwise a committed symlink's target is uploaded to the org as
  // anonymous Apex, and the compile error echoes it back to the model that chose the path.
  describe('resolveForExternalRead', () => {
    it('accepts an ordinary in-project file', async () => {
      await expect(resolveForExternalRead(project, 'logs/real.log', 'file')).resolves.toContain('real.log');
    });

    it('refuses a symlink pointing outside the project', async () => {
      const link = path.join(project, 'logs', 'escape.apex');
      await fs.remove(link);
      await fs.symlink(secretPath, link);

      // The lexical guard accepts it — which is the entire gap.
      expect(resolveInProject(project, 'logs/escape.apex', 'file')).toBe(link);
      await expect(resolveForExternalRead(project, 'logs/escape.apex', 'file')).rejects.toThrow(
        /outside the project/,
      );
    });

    it('reports a missing file as ENOENT', async () => {
      await expect(resolveForExternalRead(project, 'logs/absent.apex', 'file')).rejects.toMatchObject({
        code: 'ENOENT',
      });
    });
  });

  it('does not leak the secret through any of the above', async () => {
    for (const attempt of ['logs/deploy.log', 'linkdir/note.txt']) {
      const result = await readFileInProject(project, attempt).catch((err) => err.message);
      expect(result).not.toContain('CANARY-MUST-NOT-BE-READ');
    }
  });
});
