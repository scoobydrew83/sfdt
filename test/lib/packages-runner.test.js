import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { analyzePackages, comparePackageSets, toInstalledRow } from '@sfdt/flow-core';
import {
  readPackageNotes,
  writePackageNote,
  validateNote,
  installedRows,
  listPackages,
  comparePackages,
  NOTES_FORMAT_VERSION,
} from '../../src/lib/packages-runner.js';

let root;
let config;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-packages-'));
  await fs.ensureDir(path.join(root, '.sfdt'));
  config = { _projectRoot: root, _configDir: path.join(root, '.sfdt') };
  vi.mocked(execa).mockReset().mockResolvedValue({ stdout: JSON.stringify({ status: 0, result: [] }) });
});

afterEach(async () => {
  await fs.remove(root);
});

const notesFile = () => path.join(root, '.sfdt', 'packages.json');

describe('a package key cannot be a JavaScript property name', () => {
  it.each(['__proto__', 'constructor', 'prototype'])('refuses %s as a key', async (key) => {
    await expect(writePackageNote(config, key, { owner: 'x' })).rejects.toThrow(
      /not a namespace/,
    );
  });

  it('refuses an empty or non-string key', async () => {
    await expect(writePackageNote(config, '', { owner: 'x' })).rejects.toThrow(/needs a namespace/);
    await expect(writePackageNote(config, '   ', { owner: 'x' })).rejects.toThrow(/needs a namespace/);
  });

  it('still accepts a normal namespace and an unmanaged package name with spaces', async () => {
    await expect(writePackageNote(config, 'ecflc', { owner: 'a' })).resolves.toMatchObject({ key: 'ecflc' });
    await expect(writePackageNote(config, 'Flow Components', { owner: 'b' })).resolves.toMatchObject({
      key: 'Flow Components',
    });
  });

  it('does not return a prototype member when a note is absent', async () => {
    const res = await writePackageNote(config, 'brandnew', { owner: 'c' });
    expect(res.note).toEqual({ owner: 'c' });
  });
});

describe('readPackageNotes', () => {
  it('treats a missing file as empty — most projects never annotate one', async () => {
    await expect(readPackageNotes(config)).resolves.toEqual({
      version: NOTES_FORMAT_VERSION,
      packages: {},
    });
  });

  it('refuses malformed JSON rather than silently dropping committed annotations', async () => {
    await fs.writeFile(notesFile(), '{ not json', 'utf8');
    await expect(readPackageNotes(config)).rejects.toThrow(/not valid JSON/);
  });

  it('refuses a file with no packages object', async () => {
    await fs.writeJson(notesFile(), { version: 1 });
    await expect(readPackageNotes(config)).rejects.toThrow(/missing a "packages" object/);
  });

  it('drops a poisoned key of a committed file and keeps the rest', async () => {
    await fs.writeFile(notesFile(), '{"packages":{"__proto__":{"owner":"x"},"constructor":{"owner":"y"},"acme":{"owner":"z"}}}');
    const { packages } = await readPackageNotes(config);
    expect(Object.getOwnPropertyNames(packages)).toEqual(['acme']);
  });

  it('refuses a NEWER format version rather than guessing at it', async () => {
    await fs.writeJson(notesFile(), { version: NOTES_FORMAT_VERSION + 1, packages: {} });
    await expect(readPackageNotes(config)).rejects.toThrow(/Upgrade sfdt/);
  });
});

describe('validateNote', () => {
  it('rejects a latest version that cannot be compared', async () => {
    expect(validateNote({ latestKnown: 'Winter 26' })).toHaveLength(1);
    expect(validateNote({ latestKnown: '3.10.0' })).toEqual([]);
    expect(validateNote({ latestKnown: '' })).toEqual([]);
  });

  it('rejects a URL that is not http(s)', () => {
    expect(validateNote({ url: 'javascript:alert(1)' })).toHaveLength(1);
    expect(validateNote({ url: 'https://example.com' })).toEqual([]);
  });
});

describe('writePackageNote', () => {
  it('writes the file with a format version', async () => {
    await writePackageNote(config, 'acme', { url: 'https://example.com' });
    const written = await fs.readJson(notesFile());

    expect(written.version).toBe(NOTES_FORMAT_VERSION);
    expect(written.packages.acme.url).toBe('https://example.com');
  });

  it('merges additively — an omitted field is left alone, not cleared', async () => {
    await writePackageNote(config, 'acme', { url: 'https://a', owner: 'Platform' });
    await writePackageNote(config, 'acme', { owner: 'Integrations' });
    const written = await fs.readJson(notesFile());

    expect(written.packages.acme).toMatchObject({ url: 'https://a', owner: 'Integrations' });
  });

  it('clears a field only on an explicit empty string', async () => {
    await writePackageNote(config, 'acme', { url: 'https://a' });
    await writePackageNote(config, 'acme', { url: '' });
    expect((await fs.readJson(notesFile())).packages.acme.url).toBeUndefined();
  });

  it('preserves keys written by a NEWER sfdt', async () => {
    await fs.writeJson(notesFile(), {
      version: NOTES_FORMAT_VERSION,
      packages: { acme: { url: 'https://a', futureField: 'keep me' } },
    });
    await writePackageNote(config, 'acme', { owner: 'Platform' });

    expect((await fs.readJson(notesFile())).packages.acme.futureField).toBe('keep me');
  });

  it('stamps when the version was recorded, since an old note is weak evidence', async () => {
    await writePackageNote(config, 'acme', { latestKnown: '3.10.0' }, { now: '2026-08-22' });
    expect((await fs.readJson(notesFile())).packages.acme.latestCheckedAt).toBe('2026-08-22');
  });

  it('does not stamp when the version was not touched', async () => {
    await writePackageNote(config, 'acme', { owner: 'Platform' });
    expect((await fs.readJson(notesFile())).packages.acme.latestCheckedAt).toBeUndefined();
  });

  it('refuses an invalid version WITHOUT writing anything', async () => {
    await expect(writePackageNote(config, 'acme', { latestKnown: 'latest' })).rejects.toThrow(
      /not a version number/,
    );
    expect(await fs.pathExists(notesFile())).toBe(false);
  });

  it('leaves other packages untouched', async () => {
    await writePackageNote(config, 'acme', { owner: 'A' });
    await writePackageNote(config, 'zeta', { owner: 'B' });
    const written = await fs.readJson(notesFile());

    expect(Object.keys(written.packages).sort()).toEqual(['acme', 'zeta']);
  });
});

const sfFixture = (name) => fs.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}`, import.meta.url), 'utf8');
const sfPrints = (stdout) => vi.mocked(execa).mockResolvedValue({ stdout, stderr: '', exitCode: 0 });
const sfList = (rows) => sfPrints(JSON.stringify({ status: 0, result: rows, warnings: [] }));
const sfRow = (name, namespace, version) => ({
  Id: '0A3000000000001AAA',
  SubscriberPackageId: '033000000000002AAA',
  SubscriberPackageName: name,
  SubscriberPackageNamespace: namespace,
  SubscriberPackageVersionId: '04t000000000003AAA',
  SubscriberPackageVersionName: 'A release',
  SubscriberPackageVersionNumber: version,
  VersionSettings: '',
});
const toolingRecords = () => JSON.parse(sfFixture('data-query-installed-packages-tooling.json')).result.records;
const sfArgs = () => vi.mocked(execa).mock.calls.map(([command, args]) => [command, ...args]);

describe('installedRows', () => {
  it('U118: gives the rows of the Tooling query for the same org, in the same order', async () => {
    sfPrints(sfFixture('package-installed-list.json'));

    const rows = await installedRows('prod');

    expect(sfArgs()).toEqual([['sf', 'package', 'installed', 'list', '--target-org', 'prod', '--json']]);
    expect(rows).toEqual(toolingRecords().map(toInstalledRow));
    expect(rows.map((r) => [r.namespace, r.name, r.versionText, r.versionName, r.packageId, r.versionId])).toEqual([
      [null, 'Nebula Logger - Unlocked Package', '4.19.5.1', 'Fixed NullPointerException on Flow Logging Actions', '033000000000008AAA', '04t000000000009AAA'],
      ['Nebula', 'Nebula Logger - Managed Package', '4.19.0.4', "Spring '26 Release", '033000000000011AAA', '04t000000000012AAA'],
    ]);
  });

  it('U118: packages without a namespace come first, as the CLI gave them, then the others in the order of their namespace', async () => {
    sfList([sfRow('Zulu unlocked', null, '1.0.0.1'), sfRow('B', 'zeta', '2.0.0.1'), sfRow('Alpha unlocked', null, '1.2.0.1'), sfRow('C', 'Acme', '3.0.0.1')]);
    expect((await installedRows('prod')).map((r) => [r.namespace, r.name])).toEqual([
      [null, 'Zulu unlocked'],
      [null, 'Alpha unlocked'],
      ['Acme', 'C'],
      ['zeta', 'B'],
    ]);
  });

  it('U118: an org with no packages is an empty list, not an error', async () => {
    sfPrints(sfFixture('package-installed-list-empty.json'));
    expect(await installedRows('prod')).toEqual([]);
  });

  it('U118: a version the CLI gives as text is compared by its numbers, and one that is no version stays unknown', async () => {
    sfList([sfRow('Ten', 'ten', '3.10.0.2'), sfRow('Odd', 'odd', 'Beta 4'), sfRow('None', 'none', null)]);
    const rows = await installedRows('prod');
    expect(rows.map((r) => [r.name, r.version, r.versionText])).toEqual([
      ['None', null, null],
      ['Odd', null, null],
      ['Ten', { major: 3, minor: 10, patch: 0, build: 2 }, '3.10.0.2'],
    ]);
  });

  it.each([
    ['nothing', ''],
    ['text that is no JSON', 'Warning: something'],
    ['no list', JSON.stringify({ status: 0, result: { records: [] } })],
    ['no result', JSON.stringify({ status: 0 })],
  ])('U118: output with %s is an error, never an org without packages', async (_what, stdout) => {
    sfPrints(stdout);
    await expect(installedRows('prod')).rejects.toThrow('sf package installed list printed no readable result.');
  });

  it('U118: what the CLI says when it fails is passed on', async () => {
    vi.mocked(execa).mockRejectedValue(Object.assign(new Error('Command failed with exit code 2'), { exitCode: 2, stdout: sfFixture('package-installed-list-no-org.json'), stderr: '' }));
    await expect(installedRows('nope')).rejects.toThrow(/No authorization information found for no-such-alias-placeholder/);
  });

  it('U118: a failure without a message from the CLI is passed on as it is', async () => {
    vi.mocked(execa).mockRejectedValue(Object.assign(new Error('spawn sf ENOENT'), { code: 'ENOENT' }));
    await expect(installedRows('prod')).rejects.toThrow('spawn sf ENOENT');
  });

  it.each(['-x', '--json', ''])('U118: the org %j is refused before the CLI is called', async (org) => {
    await expect(installedRows(org)).rejects.toThrow(/No org specified|must not start with "-"/);
    expect(execa).not.toHaveBeenCalled();
  });
});

describe('listPackages', () => {
  it('U118: reads sf package installed list and folds the repo annotations in', async () => {
    sfList([sfRow('Acme', 'acme', '3.9.0.1')]);
    await writePackageNote(config, 'acme', { latestKnown: '3.10.0' });

    const vm = await listPackages(config, 'prod');

    expect(sfArgs()).toEqual([['sf', 'package', 'installed', 'list', '--target-org', 'prod', '--json']]);
    expect(vm.org).toBe('prod');
    expect(vm.rows[0].updateStatus).toBe('update-available');
  });

  it('U118: the list is the one the Tooling query gave for the same org, null namespace included', async () => {
    sfPrints(sfFixture('package-installed-list.json'));
    const records = toolingRecords();

    const vm = await listPackages(config, 'prod');

    expect(vm).toEqual(await analyzePackages({ toolingQuery: async () => ({ records }) }, { org: 'prod', notes: {} }));
    expect(vm.counts).toMatchObject({ total: 2, managed: 1, unmanaged: 1 });
    expect(vm.rows.map((r) => [r.key, r.namespace])).toEqual([
      ['Nebula', 'Nebula'],
      ['Nebula Logger - Unlocked Package', null],
    ]);
  });

  it('U118: an empty org is an empty list', async () => {
    sfPrints(sfFixture('package-installed-list-empty.json'));
    const vm = await listPackages(config, 'prod');
    expect(vm.rows).toEqual([]);
    expect(vm.counts.total).toBe(0);
  });

  it('propagates a refused call rather than reporting an empty org', async () => {
    vi.mocked(execa).mockRejectedValue(new Error('INSUFFICIENT_ACCESS'));
    await expect(listPackages(config, 'prod')).rejects.toThrow('INSUFFICIENT_ACCESS');
  });
});

describe('comparePackages', () => {
  it('V13: reads sf package installed list for both orgs and names which is behind', async () => {
    vi.mocked(execa).mockImplementation(async (_command, args) => ({
      stdout: JSON.stringify({ status: 0, result: [sfRow('Acme', 'acme', args.includes('uat') ? '3.10.0.1' : '3.9.0.1')] }),
    }));

    const vm = await comparePackages('uat', 'prod');

    expect(sfArgs().sort()).toEqual([
      ['sf', 'package', 'installed', 'list', '--target-org', 'prod', '--json'],
      ['sf', 'package', 'installed', 'list', '--target-org', 'uat', '--json'],
    ]);
    expect(vm.rows[0].verdict).toBe('source-ahead');
    expect(vm.rows[0].detail).toContain('prod is behind');
  });

  it('V13: the comparison is the one the Tooling rows gave, also against an org with no packages', async () => {
    vi.mocked(execa).mockImplementation(async (_command, args) => ({
      stdout: sfFixture(args.includes('full') ? 'package-installed-list.json' : 'package-installed-list-empty.json'),
    }));
    const rows = toolingRecords().map(toInstalledRow);

    expect(await comparePackages('full', 'empty')).toEqual(comparePackageSets({ org: 'full', rows }, { org: 'empty', rows: [] }));
    expect(await comparePackages('full', 'full')).toEqual(comparePackageSets({ org: 'full', rows }, { org: 'full', rows }));
  });

  it('rejects when EITHER org fails — half a comparison is not a comparison', async () => {
    vi.mocked(execa).mockImplementation(async (_command, args) => {
      if (args.includes('prod')) throw new Error('no auth for prod');
      return { stdout: JSON.stringify({ status: 0, result: [] }) };
    });

    await expect(comparePackages('uat', 'prod')).rejects.toThrow('no auth for prod');
  });
});
