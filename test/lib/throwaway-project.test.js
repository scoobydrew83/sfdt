import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { createThrowawayProject, moveFile } from '../../src/lib/throwaway-project.js';
import { findForceIgnore } from '../../src/lib/forceignore.js';

let root;
let projectRoot;
let temp;
const write = (file, body) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
};
const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(...parts), 'utf8'));

beforeEach(() => {
  vi.resetAllMocks();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-throwaway-test-')));
  projectRoot = path.join(root, 'work', 'project');
  temp = path.join(root, 'temp');
  fs.mkdirSync(temp);
  write(path.join(projectRoot, 'sfdx-project.json'), { packageDirectories: [{ path: 'force-app' }] });
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, temp);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

const make = (target = path.join(projectRoot, 'backups', 'dev', 'batch')) => createThrowawayProject(projectRoot, target);

describe('createThrowawayProject', () => {
  it('U115: is a Salesforce DX project with one empty package directory, open to this user only', async () => {
    const project = await make();
    expect(path.dirname(project.folder)).toBe(temp);
    if (process.platform !== 'win32') expect(fs.statSync(project.folder).mode & 0o777).toBe(0o700);
    const { packageDirectories, ...settings } = readJson(project.cwd, 'sfdx-project.json');
    expect(settings).toEqual({});
    expect(packageDirectories).toEqual([{ path: expect.any(String), default: true }]);
    expect(fs.readdirSync(path.join(project.cwd, packageDirectories[0].path))).toEqual([]);
    expect(fs.existsSync(path.join(project.cwd, '.sf'))).toBe(false);
    expect(path.relative(project.cwd, project.outputDir)).toBe(path.join('backups', 'dev', 'batch'));
    await project.remove();
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  it('U115: keeps the project settings that decide how a retrieve is written, and no other', async () => {
    const kept = {
      sourceApiVersion: '66.0',
      registryCustomizations: { types: { foo: { name: 'Foo' } } },
      sourceBehaviorOptions: ['decomposePermissionSetBeta2'],
    };
    write(path.join(projectRoot, 'sfdx-project.json'), {
      packageDirectories: [{ path: 'force-app', package: 'mine' }],
      packageAliases: { mine: 'x' },
      ...kept,
    });
    const project = await make();
    const { packageDirectories: _own, ...settings } = readJson(project.cwd, 'sfdx-project.json');
    expect(settings).toEqual(kept);
    await project.remove();
  });

  it("U115: keeps the project's own API version and telemetry setting, never its default org", async () => {
    write(path.join(projectRoot, '.sf', 'config.json'), { 'target-org': 'other-org', 'target-dev-hub': 'hub', 'org-api-version': '61.0' });
    write(path.join(projectRoot, '.sfdx', 'sfdx-config.json'), { defaultusername: 'other-org', apiVersion: '50.0', disableTelemetry: 'true' });
    const project = await make();
    expect(readJson(project.cwd, '.sf', 'config.json')).toEqual({ 'org-api-version': '61.0', 'disable-telemetry': 'true' });
    expect(fs.existsSync(path.join(project.cwd, '.sfdx'))).toBe(false);
    await project.remove();
  });

  it('U115: a Salesforce CLI config that starts with a byte order mark still hands org-api-version to the throwaway project', async () => {
    write(path.join(projectRoot, '.sf', 'config.json'), '\uFEFF{"org-api-version":"61.0"}\n');
    write(path.join(projectRoot, '.sfdx', 'sfdx-config.json'), '\uFEFF{"disableTelemetry":"true"}');
    const project = await make();
    expect(readJson(project.cwd, '.sf', 'config.json')).toEqual({ 'org-api-version': '61.0', 'disable-telemetry': 'true' });
    await project.remove();
  });

  it('U115: every .forceignore that applies in the project has the same place relative to the output directory', async () => {
    write(path.join(root, 'work', '.forceignore'), 'above\n');
    write(path.join(projectRoot, 'backups', '.forceignore'), 'nearer\n');
    const project = await make();
    const forCwd = findForceIgnore(project.cwd);
    const forOutput = findForceIgnore(project.outputDir);
    expect(fs.readFileSync(forCwd, 'utf8')).toBe('above\n');
    expect(path.relative(path.dirname(forCwd), project.cwd)).toBe('project');
    expect(fs.readFileSync(forOutput, 'utf8')).toBe('nearer\n');
    expect(path.relative(path.dirname(forOutput), project.outputDir)).toBe(path.join('dev', 'batch'));
    await project.remove();
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  it('U115: the package directory never holds the output directory', async () => {
    const project = await make(path.join(projectRoot, 'sfdt-no-source', 'batch'));
    const [{ path: packageDir }] = readJson(project.cwd, 'sfdx-project.json').packageDirectories;
    expect(path.relative(path.join(project.cwd, packageDir), project.outputDir).startsWith('..')).toBe(true);
    await project.remove();
  });

  it('U115: refuses an output directory that is not inside the project, before it makes anything', async () => {
    for (const target of [projectRoot, path.join(root, 'elsewhere')]) {
      await expect(make(target)).rejects.toThrow(/not a folder inside the project/);
    }
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  it('U115: leaves nothing behind when it cannot be finished', async () => {
    write(path.join(projectRoot, 'sfdx-project.json'), '{ not json');
    await expect(make()).rejects.toThrow(/sfdx-project\.json could not be read/);
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  it('U115: runs sf in the throwaway project, whatever working directory the caller asks for', async () => {
    execa.mockResolvedValue({ stdout: 'ok' });
    const project = await make();
    await expect(project.sf(['org', 'list'], { timeout: 5, cwd: projectRoot })).resolves.toEqual({ stdout: 'ok' });
    expect(execa).toHaveBeenCalledWith('sf', ['org', 'list'], { timeout: 5, cwd: project.cwd });
    await project.remove();
  });

  it('U115: the warning about a file that cannot be deleted gives the reason of the system, not the ENOTDIR of Node.js', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const project = await make();
    const file = path.join(project.cwd, 'sfdx-project.json');
    vi.spyOn(fsp, 'rm').mockRejectedValueOnce(Object.assign(new Error('not a directory'), { code: 'ENOTDIR', syscall: 'scandir', path: file }));
    vi.spyOn(fsp, 'unlink').mockRejectedValueOnce(Object.assign(new Error('operation not permitted'), { code: 'EPERM', path: file }));
    await project.remove();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be deleted (EPERM)'));
    await project.remove();
    expect(fs.readdirSync(temp)).toEqual([]);
  });

  it('U115: says so when the folder cannot be deleted, and tries again when the process ends', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const project = await make();
    vi.spyOn(fsp, 'rm').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    await project.remove();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/temporary folder .*sfdt-retrieve-.* could not be deleted \(EBUSY\)/));
    const [atExit] = process.listeners('exit').filter((listener) => listener.name === 'removeAllNow');
    atExit();
    expect(fs.readdirSync(temp)).toEqual([]);
    await (await make()).remove();
    expect(process.listeners('exit').filter((listener) => listener.name === 'removeAllNow')).toEqual([]);
  });
});

describe('guarded workarounds of the throwaway project', () => {
  const listener = (event, name) => process.listeners(event).find((l) => l.name === name);

  it('without a .forceignore in the project it writes one that excludes nothing', async () => {
    const project = await make();
    expect(fs.readFileSync(path.join(project.folder, '.forceignore'), 'utf8')).toBe('!**\n');
    await project.remove();
  });

  it('is made below the resolved temporary folder, which sf compares with its own', async () => {
    const link = path.join(root, 'linked-temp');
    fs.symlinkSync(temp, link, 'dir');
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, link);
    const project = await make();
    expect(path.dirname(project.folder)).toBe(temp);
    await project.remove();
  });

  it('a signal stops sf, deletes the folder and still ends the process', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const child = Object.assign(new Promise(() => {}), { kill: vi.fn() });
    execa.mockReturnValue(child);
    const project = await make();
    void project.sf(['org', 'list']);
    listener('SIGTERM', 'onSignal')('SIGTERM');
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(fs.readdirSync(temp)).toEqual([]);
    expect(kill).toHaveBeenCalledWith(process.pid, 'SIGTERM');
  });

  it('is known to the clean-up at exit from the moment its folder exists', async () => {
    const making = make().catch(() => null);
    while (fs.readdirSync(temp).length === 0) {
      await new Promise((resolve) => setImmediate(resolve));
      const until = Date.now() + 20;
      while (Date.now() < until && fs.readdirSync(temp).length === 0);
    }
    listener('exit', 'removeAllNow')();
    expect(fs.readdirSync(temp)).toEqual([]);
    await (await making)?.remove();
  });
});

describe('moveFile', () => {
  let from;
  let to;
  beforeEach(() => {
    from = path.join(root, 'from', 'A.cls');
    to = path.join(root, 'to', 'A.cls');
    write(from, 'new');
    write(to, 'old');
  });
  /** The first rename fails as it does between two file systems. */
  const otherFileSystem = () =>
    vi.spyOn(fsp, 'rename').mockRejectedValueOnce(Object.assign(new Error('cross-device link not permitted'), { code: 'EXDEV' }));

  it.each([['on one file system', () => {}], ['between two file systems', otherFileSystem]])('U115: %s the file replaces the one that is there', async (_where, setUp) => {
    setUp();
    await moveFile(from, to);
    expect(fs.readFileSync(to, 'utf8')).toBe('new');
    expect(fs.existsSync(from)).toBe(false);
    expect(fs.readdirSync(path.dirname(to))).toEqual(['A.cls']);
  });

  it('U115: a copy that is cut short or differs is not put in place, and what was there stays', async () => {
    for (const copyFile of [
      async (_from, copy) => {
        fs.writeFileSync(copy, 'n');
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      },
      async (_from, copy) => fs.writeFileSync(copy, 'ne'),
    ]) {
      otherFileSystem();
      vi.spyOn(fsp, 'copyFile').mockImplementationOnce(copyFile);
      await expect(moveFile(from, to)).rejects.toThrow(/no space left|differs from the retrieved file/);
      expect(fs.readFileSync(to, 'utf8')).toBe('old');
      expect(fs.readFileSync(from, 'utf8')).toBe('new');
      expect(fs.readdirSync(path.dirname(to))).toEqual(['A.cls']);
      vi.restoreAllMocks();
    }
  });
});
