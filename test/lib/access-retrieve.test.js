import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import {
  ACCESS_STAGING_DIR,
  ACCESS_TYPES,
  ONE_RETRIEVE_LIMITS,
  completeAccessFiles,
} from '../../src/lib/access-retrieve.js';
import { buildManifest } from '../../src/lib/package-xml.js';

const readFixture = (name) =>
  JSON.parse(fs.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}`, import.meta.url), 'utf8'));
// Flags of `sf project retrieve start`, captured from Salesforce CLI 2.161.16 (`sf commands --json`).
const RETRIEVE_FLAGS = readFixture('command-flags-typed.json').find((c) => c.id === 'project:retrieve:start').flags;
// `sf project retrieve start --output-dir <dir> --json` from a real org, scrubbed: the keys of a result.
const WRITTEN = readFixture('project-retrieve-start-output-dir-real.json');
// Real captures, scrubbed: the errors a batch of a backup ended with.
const TRACKING_STORE_ERROR = readFixture('project-retrieve-start-tracking-store-error-real.json');
const REGISTRY_ERROR = readFixture('project-retrieve-start-registry-error-real.json');
// Real capture, scrubbed: what the org answers for a member it does not have.
const [NOT_FOUND] = readFixture('project-retrieve-start-one-missing-member-real.json').result.files;
// A real capture, reduced: one request for a whole inventory (1104 components, 4062 files) that
// succeeded, with three members the org listed and did not return.
const WHOLE_INVENTORY = readFixture('project-retrieve-start-full-manifest-summary-real.json');

const cliFailure = (envelope) =>
  Object.assign(new Error(`Command failed with exit code ${envelope.exitCode}: sf project retrieve start`), {
    exitCode: envelope.exitCode,
    stdout: JSON.stringify(envelope, null, 2),
  });

const flag = (args, name) => args[args.indexOf(name) + 1];
/** The `Type:Name` members a package.xml names. */
const membersOf = (xml) =>
  [...xml.matchAll(/<types>([\s\S]*?)<\/types>/g)].flatMap(([, block]) => {
    const type = /<name>(.*?)<\/name>/.exec(block)[1];
    return [...block.matchAll(/<members>(.*?)<\/members>/g)].map(([, name]) => `${type}:${name}`);
  });

let dir;
let outputDir;
let manifests;
const CONFIG = { sourceApiVersion: '68.0', pullCache: {} };
const INVENTORY = () =>
  new Map([
    ['ApexClass', new Set(['A', 'B'])],
    ['Profile', new Set(['Admin', 'Standard'])],
    ['PermissionSet', new Set(['Sales'])],
  ]);
const CONFIRMED = ['ApexClass:A', 'ApexClass:B', 'Profile:Admin', 'Profile:Standard', 'PermissionSet:Sales'];

const write = (file, body) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
};
const read = (rel) => fs.readFileSync(path.join(outputDir, rel), 'utf8');
/** Where the Salesforce CLI puts the file of an access component below an --output-dir. */
const fileOf = (member) => {
  const [type, name] = member.split(':');
  return type === 'Profile' ? path.join('profiles', `${name}.profile-meta.xml`) : path.join('permissionsets', `${name}.permissionset-meta.xml`);
};
const BATCH_COPIES = () => {
  write(path.join(outputDir, 'classes', 'A.cls'), 'class A from its batch');
  write(path.join(outputDir, 'classes', 'B.cls'), 'class B from its batch');
  for (const member of ['Profile:Admin', 'Profile:Standard', 'PermissionSet:Sales']) {
    write(path.join(outputDir, fileOf(member)), `${member}: access for its batch only`);
  }
};
const reportOf = (files, result = {}) => ({
  exitCode: 0,
  stdout: JSON.stringify({ ...WRITTEN, result: { ...WRITTEN.result, files, ...result } }),
});
const entry = (staging, type, fullName, rel) => ({
  ...WRITTEN.result.files[0],
  type,
  fullName,
  filePath: path.join(staging, rel),
});
/** A request that works: it writes every member of its manifest and reports the files. */
const wholeInventory = async (_bin, args) => {
  const staging = flag(args, '--output-dir');
  const xml = fs.readFileSync(flag(args, '--manifest'), 'utf8');
  manifests.push(xml);
  const files = [];
  for (const member of membersOf(xml)) {
    const [type, name] = member.split(':');
    const rel = type === 'ApexClass' ? path.join('classes', `${name}.cls`) : fileOf(member);
    write(path.join(staging, rel), `${member}: from the request for the whole inventory`);
    files.push(entry(staging, type, name, rel));
  }
  return reportOf(files);
};
const run = (options = {}) =>
  completeAccessFiles(INVENTORY(), CONFIG, { targetOrg: 'named-org', cwd: dir, outputDir, confirmed: CONFIRMED, ...options });

beforeEach(() => {
  vi.resetAllMocks();
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-access-retrieve-')));
  outputDir = path.join(dir, 'backup');
  manifests = [];
  BATCH_COPIES();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('buildManifest', () => {
  it('U115: names every member of the inventory, as the org listed it, with the API version', () => {
    const xml = buildManifest(
      new Map([
        ['Layout', new Set(['Account-Account %28Marketing%29 Layout'])],
        ['Profile', ['Admin', 'Admin', 'R&D <1>']],
        ['Empty', new Set()],
      ]),
      '68.0',
    );
    expect(xml).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<Package xmlns="http://soap.sforce.com/2006/04/metadata">',
        '    <types>',
        '        <members>Account-Account %28Marketing%29 Layout</members>',
        '        <name>Layout</name>',
        '    </types>',
        '    <types>',
        '        <members>Admin</members>',
        '        <members>R&amp;D &lt;1&gt;</members>',
        '        <name>Profile</name>',
        '    </types>',
        '    <version>68.0</version>',
        '</Package>',
        '',
      ].join('\n'),
    );
  });

  it('U115: writes no version when the project gives none, or one that is not a version', () => {
    expect(buildManifest(new Map([['Profile', ['Admin']]]))).not.toContain('<version>');
    expect(buildManifest(new Map([['Profile', ['Admin']]]), '68.0</version><types>')).not.toContain('<version>');
  });
});

describe('completeAccessFiles', () => {
  it('U115: the types that describe access are Profile, PermissionSet, MutingPermissionSet and PermissionSetGroup', () => {
    expect(ACCESS_TYPES).toEqual(['Profile', 'PermissionSet', 'MutingPermissionSet', 'PermissionSetGroup']);
  });

  it('U115: asks for the whole inventory in one request, from the named org, in a throwaway project of its own', async () => {
    let projectFile;
    execa.mockImplementation(async (bin, args, { cwd }) => {
      projectFile = JSON.parse(fs.readFileSync(path.join(cwd, 'sfdx-project.json'), 'utf8'));
      return wholeInventory(bin, args);
    });

    await run();

    expect(execa).toHaveBeenCalledTimes(1);
    const [bin, args, options] = execa.mock.calls[0];
    expect(bin).toBe('sf');
    expect(args.slice(0, 3)).toEqual(['project', 'retrieve', 'start']);
    expect(args).toEqual([
      'project', 'retrieve', 'start',
      '--manifest', flag(args, '--manifest'),
      '--target-org', 'named-org',
      '--output-dir', path.join(options.cwd, 'backup', ACCESS_STAGING_DIR),
      '--json',
    ]);
    // Only flags the installed command has, and --manifest cannot be combined with --metadata there.
    for (const name of args.filter((a) => a.startsWith('--'))) expect(Object.keys(RETRIEVE_FLAGS)).toContain(name.slice(2));
    expect(RETRIEVE_FLAGS.manifest.exclusive).toEqual(['metadata', 'source-dir']);
    expect(ACCESS_STAGING_DIR.startsWith('.')).toBe(false);
    // Not in the project: the Salesforce CLI would record everything as retrieved there.
    expect(path.relative(dir, options.cwd).startsWith('..')).toBe(true);
    expect(projectFile.packageDirectories).toHaveLength(1);
    expect(fs.existsSync(options.cwd)).toBe(false);
    // At least the Salesforce CLI's own patience for one big retrieve.
    expect(options.timeout).toBe(30 * 60 * 1000);
    expect(membersOf(manifests[0]).sort()).toEqual([...CONFIRMED].sort());
    expect(manifests[0]).toContain('<version>68.0</version>');
    // The manifest is not written into the backup, nor into the project.
    expect(path.relative(dir, flag(args, '--manifest')).startsWith('..')).toBe(true);
  });

  it('U115: a longer retrieve timeout of the project is kept', async () => {
    execa.mockImplementation(wholeInventory);
    await completeAccessFiles(INVENTORY(), { pullCache: { retrieveTimeoutSeconds: 3600 } }, { targetOrg: 'named-org', cwd: dir, outputDir, confirmed: CONFIRMED });
    expect(execa.mock.calls[0][2].timeout).toBe(3600 * 1000);
  });

  it('U115: only the Profile and PermissionSet files of that request replace the batch copies; nothing else of it is kept', async () => {
    execa.mockImplementation(wholeInventory);

    const result = await run();

    expect(result).toEqual({ complete: ['Profile:Admin', 'Profile:Standard', 'PermissionSet:Sales'], problems: [] });
    for (const member of result.complete) {
      expect(read(fileOf(member))).toBe(`${member}: from the request for the whole inventory`);
    }
    // The other components keep the file their batch wrote.
    expect(read(path.join('classes', 'A.cls'))).toBe('class A from its batch');
    expect(read(path.join('classes', 'B.cls'))).toBe('class B from its batch');
    // Neither the folder of the request nor its manifest is left.
    expect(fs.readdirSync(outputDir).sort()).toEqual(['classes', 'permissionsets', 'profiles']);
    expect(fs.existsSync(flag(execa.mock.calls[0][1], '--manifest'))).toBe(false);
    expect(fs.existsSync(path.dirname(flag(execa.mock.calls[0][1], '--manifest')))).toBe(false);
    expect(fs.existsSync(execa.mock.calls[0][2].cwd)).toBe(false);
  });

  it('U115: a name the request reports decoded matches the component the org listed encoded', async () => {
    const inventory = new Map([['ApexClass', new Set(['A'])], ['Profile', new Set(['Force%2Ecom - Free User'])]]);
    const rel = path.join('profiles', 'Force%2Ecom - Free User.profile-meta.xml');
    write(path.join(outputDir, rel), 'batch copy');
    execa.mockImplementation(async (_bin, args) => {
      const staging = flag(args, '--output-dir');
      write(path.join(staging, rel), 'whole');
      return reportOf([entry(staging, 'Profile', 'Force.com - Free User', rel)]);
    });

    const result = await completeAccessFiles(inventory, CONFIG, {
      targetOrg: 'named-org',
      cwd: dir,
      outputDir,
      confirmed: ['ApexClass:A', 'Profile:Force%2Ecom - Free User'],
    });

    expect(result).toEqual({ complete: ['Profile:Force%2Ecom - Free User'], problems: [] });
    expect(read(rel)).toBe('whole');
  });

  it('U115: with no confirmed Profile or PermissionSet nothing is asked for', async () => {
    const result = await run({ confirmed: ['ApexClass:A', 'ApexClass:B'] });
    expect(result).toEqual({ complete: [], problems: [] });
    expect(execa).not.toHaveBeenCalled();
  });

  it('U115: a component the batches did not confirm is neither added nor reported here', async () => {
    fs.rmSync(path.join(outputDir, fileOf('Profile:Standard')));
    execa.mockImplementation(wholeInventory);

    const result = await run({ confirmed: CONFIRMED.filter((member) => member !== 'Profile:Standard') });

    expect(result).toEqual({ complete: ['Profile:Admin', 'PermissionSet:Sales'], problems: [] });
    expect(fs.existsSync(path.join(outputDir, fileOf('Profile:Standard')))).toBe(false);
    // It is still named in the request: the other files describe access to it.
    expect(membersOf(manifests[0])).toContain('Profile:Standard');
  });

  it('U115: refuses to run without an org, instead of falling back to the Salesforce CLI default org', async () => {
    await expect(run({ targetOrg: undefined })).rejects.toThrow(/target org/i);
    await expect(run({ targetOrg: '--json' })).rejects.toThrow(/target org/i);
    expect(execa).not.toHaveBeenCalled();
  });

  describe('when the files cannot be completed, the batch copies stay and the result says they are partial', () => {
    const ALL_ACCESS = ['Profile:Admin', 'Profile:Standard', 'PermissionSet:Sales'];
    const untouched = () => {
      for (const member of ALL_ACCESS) expect(read(fileOf(member))).toBe(`${member}: access for its batch only`);
      expect(fs.readdirSync(outputDir).sort()).toEqual(['classes', 'permissionsets', 'profiles']);
    };

    it('U115: the request fails as a whole', async () => {
      execa.mockImplementation(async (_bin, args) => {
        // It had written a file before it failed.
        write(path.join(flag(args, '--output-dir'), fileOf('Profile:Admin')), 'half a request');
        throw cliFailure({ ...TRACKING_STORE_ERROR, outputDir: flag(args, '--output-dir') });
      });

      const result = await run();

      // No second try: nothing was seen that a second request for everything would mend.
      expect(execa).toHaveBeenCalledTimes(1);
      expect(result.complete).toEqual([]);
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0].batch).toEqual(ALL_ACCESS);
      expect(result.problems[0].error).toMatch(/^Only part of the access is in the backup for 3 component\(s\)/);
      expect(result.problems[0].error).toMatch(/access for the components of its own batch only/);
      expect(result.problems[0].error).toContain('The one request for the whole inventory failed: Metadata API request failed:');
      expect(result.problems[0].error).not.toContain('"exitCode"');
      untouched();
    });

    it('U115: the request exits 0 with a report that cannot be read', async () => {
      for (const stdout of [undefined, '', 'not json', JSON.stringify({ status: 0, result: { success: true } })]) {
        execa.mockReset();
        execa.mockImplementation(async (_bin, args) => {
          write(path.join(flag(args, '--output-dir'), fileOf('Profile:Admin')), 'unvouched');
          return { exitCode: 0, stdout };
        });
        const result = await run();
        expect(result.complete).toEqual([]);
        expect(result.problems.map((p) => p.batch)).toEqual([ALL_ACCESS]);
        expect(result.problems[0].error).toMatch(/report could not be read/);
        untouched();
      }
    });

    it('U115: the request ends unsuccessful with exit code 0', async () => {
      execa.mockImplementation(async (_bin, args) => {
        const staging = flag(args, '--output-dir');
        write(path.join(staging, fileOf('Profile:Admin')), 'from a failed retrieve');
        return reportOf([entry(staging, 'Profile', 'Admin', fileOf('Profile:Admin'))], {
          success: false,
          status: 'Failed',
          errorMessage: 'LIMIT_EXCEEDED: Too many files in retrieve call, limit is: 10000',
        });
      });

      const result = await run();

      expect(result.complete).toEqual([]);
      expect(result.problems.map((p) => p.batch)).toEqual([ALL_ACCESS]);
      expect(result.problems[0].error).toContain('ended with status Failed: LIMIT_EXCEEDED');
      untouched();
    });

    it('U115: the batches already wrote more than one retrieve returns, so the request is not made', async () => {
      // Salesforce's Metadata Limits: 10,000 files and 600 MB uncompressed per retrieve.
      expect(ONE_RETRIEVE_LIMITS).toEqual({ files: 10_000, bytes: 629_145_600 });

      const tooManyFiles = await run({ limits: { files: 4, bytes: ONE_RETRIEVE_LIMITS.bytes } });
      const tooManyBytes = await run({ limits: { files: ONE_RETRIEVE_LIMITS.files, bytes: 20 } });

      expect(execa).not.toHaveBeenCalled();
      for (const result of [tooManyFiles, tooManyBytes]) {
        expect(result.complete).toEqual([]);
        expect(result.problems.map((p) => p.batch)).toEqual([ALL_ACCESS]);
        expect(result.problems[0].error).toMatch(/^Only part of the access is in the backup for 3 component\(s\)/);
        expect(result.problems[0].error).toMatch(/the batches already wrote 5 file\(s\)/);
        expect(result.problems[0].error).toMatch(/The request was not made\.$/);
      }
      expect(tooManyFiles.problems[0].error).toContain('(4 files, 600 MB)');
      untouched();
    });

    it('U115: exactly at the limits the request is made', async () => {
      execa.mockImplementation(wholeInventory);
      const bytes = ['classes/A.cls', 'classes/B.cls', ...ALL_ACCESS.map(fileOf)].reduce(
        (sum, rel) => sum + fs.statSync(path.join(outputDir, rel)).size,
        0,
      );
      const result = await run({ limits: { files: 5, bytes } });
      expect(execa).toHaveBeenCalledTimes(1);
      expect(result.problems).toEqual([]);
    });

    it('U115: one component the request does not return keeps its batch copy and is named, with the reason given for it', async () => {
      // The real request for a whole inventory succeeded while the org did not return three members.
      expect(WHOLE_INVENTORY).toMatchObject({ status: 0, result: { success: true, status: 'Succeeded' } });
      expect(WHOLE_INVENTORY.result.failed.length).toBeGreaterThan(0);
      execa.mockImplementation(async (bin, args) => {
        const whole = JSON.parse((await wholeInventory(bin, args)).stdout);
        const staging = flag(args, '--output-dir');
        fs.rmSync(path.join(staging, fileOf('Profile:Standard')));
        whole.result.files = whole.result.files.filter((file) => !['Standard', 'Sales'].includes(file.fullName));
        // Standard: a Failed entry with the org's reason. Sales: not mentioned at all.
        whole.result.files.unshift({ ...NOT_FOUND, type: 'Profile', fullName: 'Standard', error: "Entity of type 'Profile' named 'Standard' cannot be found" });
        return { exitCode: 0, stdout: JSON.stringify(whole) };
      });

      const result = await run();

      expect(result.complete).toEqual(['Profile:Admin']);
      expect(read(fileOf('Profile:Admin'))).toBe('Profile:Admin: from the request for the whole inventory');
      expect(read(fileOf('Profile:Standard'))).toBe('Profile:Standard: access for its batch only');
      expect(read(fileOf('PermissionSet:Sales'))).toBe('PermissionSet:Sales: access for its batch only');
      expect(result.problems.map((p) => p.batch)).toEqual([['Profile:Standard'], ['PermissionSet:Sales']]);
      expect(result.problems[0].error).toMatch(/^Only part of the access is in the backup for 1 component\(s\)/);
      expect(result.problems[0].error).toContain("did not return it: Entity of type 'Profile' named 'Standard' cannot be found");
      expect(result.problems[1].error).toMatch(/reported no file for them\.$/);
    });

    it('U115: a failure the request reports without naming a component is given as the reason for the files it did not return', async () => {
      // The real request for a whole inventory: its Failed entries have an empty type and an empty name.
      const nameless = WHOLE_INVENTORY.result.failed;
      for (const file of nameless) expect(file).toMatchObject({ type: '', fullName: '', state: 'Failed' });
      execa.mockImplementation(async (bin, args) => {
        const whole = JSON.parse((await wholeInventory(bin, args)).stdout);
        fs.rmSync(path.join(flag(args, '--output-dir'), fileOf('PermissionSet:Sales')));
        whole.result.files = [...nameless, ...whole.result.files.filter((file) => file.fullName !== 'Sales')];
        return { exitCode: 0, stdout: JSON.stringify(whole) };
      });

      const result = await run();

      expect(result.complete).toEqual(['Profile:Admin', 'Profile:Standard']);
      expect(result.problems.map((p) => p.batch)).toEqual([['PermissionSet:Sales']]);
      expect(result.problems[0].error).toMatch(/reported no file for them\. It reported 3 failure\(s\) without naming a component: /);
      for (const file of nameless) expect(result.problems[0].error).toContain(file.error);
    });

    it('U115: a reported path that is outside the folder of the request, a link, or missing completes nothing', async () => {
      const outside = path.join(dir, 'force-app', 'profiles', 'Admin.profile-meta.xml');
      write(outside, 'the working copy');
      execa.mockImplementation(async (_bin, args) => {
        const staging = flag(args, '--output-dir');
        fs.mkdirSync(path.join(staging, 'profiles'), { recursive: true });
        fs.symlinkSync(outside, path.join(staging, 'profiles', 'Standard.profile-meta.xml'));
        return reportOf([
          { ...entry(staging, 'Profile', 'Admin', 'x'), filePath: outside },
          entry(staging, 'Profile', 'Standard', path.join('profiles', 'Standard.profile-meta.xml')),
          entry(staging, 'PermissionSet', 'Sales', fileOf('PermissionSet:Sales')),
          null,
          { type: 'Profile', fullName: 'Admin', state: 'Created', filePath: 42 },
        ]);
      });

      const result = await run();

      expect(result.complete).toEqual([]);
      expect(result.problems.map((p) => p.batch)).toEqual([ALL_ACCESS]);
      expect(fs.readFileSync(outside, 'utf8')).toBe('the working copy');
      untouched();
    });
  });

  it('U115: a report that spells the folder of the request by where a linked project folder leads still completes the files', async () => {
    const link = `${dir}-link`;
    fs.symlinkSync(dir, link);
    try {
      const linkedOutput = path.join(link, 'backup');
      execa.mockImplementation(async (bin, args) => {
        const report = JSON.parse((await wholeInventory(bin, args)).stdout);
        // Reported by the resolved location, not by the spelling the request was given.
        report.result.files = report.result.files.map((file) => ({ ...file, filePath: fs.realpathSync(file.filePath) }));
        expect(report.result.files[0].filePath.startsWith(link)).toBe(false);
        return { exitCode: 0, stdout: JSON.stringify(report) };
      });

      const result = await run({ cwd: link, outputDir: linkedOutput });

      expect(result).toEqual({ complete: ['Profile:Admin', 'Profile:Standard', 'PermissionSet:Sales'], problems: [] });
      expect(read(fileOf('Profile:Admin'))).toBe('Profile:Admin: from the request for the whole inventory');
      expect(fs.readdirSync(outputDir).sort()).toEqual(['classes', 'permissionsets', 'profiles']);
    } finally {
      fs.rmSync(link, { force: true });
    }
  });

  it('U115: a reported path that is a link inside the folder of the request, to a file of that folder, completes nothing', async () => {
    execa.mockImplementation(async (bin, args) => {
      const done = await wholeInventory(bin, args);
      const staging = flag(args, '--output-dir');
      // Admin is reported at a link that leads to the file of Standard.
      fs.rmSync(path.join(staging, fileOf('Profile:Admin')));
      fs.symlinkSync(path.join(staging, fileOf('Profile:Standard')), path.join(staging, fileOf('Profile:Admin')));
      return done;
    });

    const result = await run();

    expect(result.complete).toEqual(['Profile:Standard', 'PermissionSet:Sales']);
    expect(result.problems.map((p) => p.batch)).toEqual([['Profile:Admin']]);
    expect(read(fileOf('Profile:Admin'))).toBe('Profile:Admin: access for its batch only');
  });

  describe('a metadata type the Salesforce CLI does not know', () => {
    const withUnknown = () => new Map([...INVENTORY(), ['ContentWorkspacePermission', new Set(['Author'])]]);

    it('U115: a type the batches found unknown is not named in the request', async () => {
      execa.mockImplementation(wholeInventory);

      const result = await completeAccessFiles(withUnknown(), CONFIG, {
        targetOrg: 'named-org',
        cwd: dir,
        outputDir,
        confirmed: CONFIRMED,
        unknownTypes: ['ContentWorkspacePermission'],
      });

      expect(execa).toHaveBeenCalledTimes(1);
      expect(membersOf(manifests[0]).sort()).toEqual([...CONFIRMED].sort());
      expect(result.problems).toEqual([]);
    });

    it('U115: a request that fails on such a type is made again without it, from the same org', async () => {
      // The manifest resolver looks every type up in the registry, so the error is the one a batch gets.
      execa.mockImplementation(async (bin, args) => {
        const xml = fs.readFileSync(flag(args, '--manifest'), 'utf8');
        if (xml.includes('<name>ContentWorkspacePermission</name>')) {
          manifests.push(xml);
          throw cliFailure({ ...REGISTRY_ERROR, outputDir: flag(args, '--output-dir') });
        }
        return wholeInventory(bin, args);
      });

      const result = await completeAccessFiles(withUnknown(), CONFIG, { targetOrg: 'named-org', cwd: dir, outputDir, confirmed: CONFIRMED });

      expect(execa).toHaveBeenCalledTimes(2);
      expect(membersOf(manifests[0])).toContain('ContentWorkspacePermission:Author');
      expect(membersOf(manifests[1]).sort()).toEqual([...CONFIRMED].sort());
      expect(flag(execa.mock.calls[1][1], '--target-org')).toBe('named-org');
      const projects = execa.mock.calls.map(([, , { cwd }]) => cwd);
      expect(new Set(projects).size).toBe(2);
      for (const cwd of projects) expect(fs.existsSync(cwd)).toBe(false);
      expect(result).toEqual({ complete: ['Profile:Admin', 'Profile:Standard', 'PermissionSet:Sales'], problems: [] });
    });

    it('U115: after three such types the request is given up and the files are reported partial', async () => {
      const inventory = new Map([...INVENTORY(), ...['One', 'Two', 'Three', 'Four'].map((type) => [type, new Set(['x'])])]);
      execa.mockImplementation(async (_bin, args) => {
        const xml = fs.readFileSync(flag(args, '--manifest'), 'utf8');
        const type = ['One', 'Two', 'Three', 'Four'].find((name) => xml.includes(`<name>${name}</name>`));
        throw cliFailure({ ...REGISTRY_ERROR, message: REGISTRY_ERROR.message.replace('ContentWorkspacePermission', type) });
      });

      const result = await completeAccessFiles(inventory, CONFIG, { targetOrg: 'named-org', cwd: dir, outputDir, confirmed: CONFIRMED });

      expect(execa).toHaveBeenCalledTimes(4);
      expect(result.complete).toEqual([]);
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0].error).toContain("Missing metadata type definition in registry for id 'Four'.");
    });
  });
});
