import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs-extra';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { exportDataSet, bulkLoadDataSet, readDataSetSpec, resolveBulkOperation } from '../../src/lib/data-runner.js';

const fixture = (name) => fs.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}`, import.meta.url), 'utf8');
const CSV = fixture('data-export-bulk.csv');
const QUERY = 'SELECT Id, Name FROM Account';

let root;
let config;
let setDir;

beforeEach(async () => {
  vi.resetAllMocks();
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-bulk-export-')));
  await fs.writeFile(path.join(root, 'sfdx-project.json'), '{}');
  config = { _projectRoot: root, data: { dir: '.sfdt/data' } };
});

afterEach(async () => {
  await fs.remove(root);
});

async function makeSet(operations, files = {}) {
  setDir = path.join(root, '.sfdt/data/seed');
  await fs.outputFile(path.join(setDir, 'bulk.json'), JSON.stringify({ operations }));
  for (const [file, content] of Object.entries(files)) await fs.outputFile(path.join(setDir, file), content);
}
const flag = (args, name) => args[args.indexOf(name) + 1];
/** A stand-in for sf: writes `content` where --output-file says, then prints `stdout`. */
const sfWrites = (stdout, content = CSV) => async (_command, args) => {
  if (content !== null) await fs.writeFile(flag(args, '--output-file'), content);
  return { stdout };
};
const sfFails = (stdout, content = null) => async (_command, args) => {
  if (content !== null) await fs.writeFile(flag(args, '--output-file'), content);
  throw Object.assign(new Error('Command failed with exit code 1'), { exitCode: 1, stdout, stderr: '' });
};
const filesOf = async (dir = setDir) => (await fs.readdir(dir)).sort();

describe('bulk.json operations with a query', () => {
  it('U127: "query" is optional, is kept when it is a SELECT, and a load ignores it', async () => {
    expect(resolveBulkOperation({ sobject: 'Account', file: 'a.csv' }, '/s', 'seed', 0).query).toBeNull();
    expect(resolveBulkOperation({ sobject: 'Account', file: 'a.csv', query: `  ${QUERY}\n` }, '/s', 'seed', 0).query).toBe(QUERY);
    await makeSet([{ sobject: 'Account', file: 'a.csv', query: QUERY }], { 'a.csv': 'Name\nAcme\n' });
    execa.mockResolvedValue({ stdout: JSON.stringify({ status: 0, result: { jobId: '750x', numberRecordsProcessed: 1, numberRecordsFailed: 0 } }) });
    const loaded = await bulkLoadDataSet(config, 'seed', 'dev');
    expect(loaded.operations[0].status).toBe('ok');
    expect(execa.mock.calls[0][1]).not.toContain('--query');
  });

  it.each([
    ['a number', 5],
    ['empty', '   '],
    ['not a SELECT', 'DELETE FROM Account'],
    ['a flag', '--query-file /etc/passwd'],
    ['a SELECT with a control character', 'SELECT Id FROM Account\u0000'],
  ])('U127: a "query" that is %s is refused when the set is read', async (_what, query) => {
    await makeSet([{ sobject: 'Account', file: 'a.csv', query }]);
    await expect(readDataSetSpec(config, 'seed')).rejects.toThrow(/bulk\.json operation 0 of data set "seed": "query" must be a SOQL SELECT/);
    await expect(exportDataSet(config, 'seed', 'dev')).rejects.toThrow(/"query" must be a SOQL SELECT/);
    expect(execa).not.toHaveBeenCalled();
  });
});

describe('exportDataSet for a bulk data set', () => {
  it('U127: runs sf data export bulk for each operation with a query and writes its CSV', async () => {
    await makeSet([
      { sobject: 'Account', file: 'accounts.csv', query: QUERY },
      { sobject: 'Contact', file: 'csv/contacts.csv', operation: 'upsert', externalId: 'Ext__c', query: 'SELECT Ext__c, LastName FROM Contact' },
    ]);
    execa.mockImplementation(sfWrites(fixture('data-export-bulk-records.json')));

    const result = await exportDataSet(config, 'seed', 'dev');

    expect(execa.mock.calls.map(([command, args]) => [command, ...args])).toEqual([
      ['sf', 'data', 'export', 'bulk', '--query', QUERY, '--output-file', path.join(setDir, 'accounts.csv.partial'), '--result-format', 'csv', '--wait', '10', '--target-org', 'dev', '--json'],
      ['sf', 'data', 'export', 'bulk', '--query', 'SELECT Ext__c, LastName FROM Contact', '--output-file', path.join(setDir, 'csv', 'contacts.csv.partial'), '--result-format', 'csv', '--wait', '10', '--target-org', 'dev', '--json'],
    ]);
    expect(result).toEqual({
      set: 'seed',
      org: 'dev',
      kind: 'bulk',
      waitMinutes: 10,
      operations: [
        { sobject: 'Account', file: 'accounts.csv', status: 'ok', records: 7, outputFile: path.join(setDir, 'accounts.csv') },
        { sobject: 'Contact', file: 'csv/contacts.csv', status: 'ok', records: 7, outputFile: path.join(setDir, 'csv', 'contacts.csv') },
      ],
      errorCount: 0,
    });
    expect(await fs.readFile(path.join(setDir, 'accounts.csv'), 'utf8')).toBe(CSV);
    expect(await fs.readFile(path.join(setDir, 'csv', 'contacts.csv'), 'utf8')).toBe(CSV);
    expect(await filesOf()).toEqual(['accounts.csv', 'bulk.json', 'csv']);
    expect(await filesOf(path.join(setDir, 'csv'))).toEqual(['contacts.csv']);
  });

  it('U127: an export replaces the file of an earlier one', async () => {
    await makeSet([{ sobject: 'Account', file: 'accounts.csv', query: QUERY }], { 'accounts.csv': 'old\n' });
    execa.mockImplementation(sfWrites(fixture('data-export-bulk-records.json')));
    await exportDataSet(config, 'seed', 'dev');
    expect(await fs.readFile(path.join(setDir, 'accounts.csv'), 'utf8')).toBe(CSV);
  });

  it('U127: a query that matches nothing is ok with 0 records and the header-only file sf wrote', async () => {
    await makeSet([{ sobject: 'Account', file: 'accounts.csv', query: QUERY }], { 'accounts.csv': 'old\n' });
    execa.mockImplementation(sfWrites(fixture('data-export-bulk-empty.json'), '"Id","Name"\n'));
    const result = await exportDataSet(config, 'seed', 'dev');
    expect(result.operations[0]).toMatchObject({ status: 'ok', records: 0 });
    expect(result.errorCount).toBe(0);
    expect(await fs.readFile(path.join(setDir, 'accounts.csv'), 'utf8')).toBe('"Id","Name"\n');
  });

  it('U127: an export whose wait ends before the job does is an error that names the job, and the earlier file stays as it was', async () => {
    await makeSet([{ sobject: 'Account', file: 'accounts.csv', query: QUERY }], { 'accounts.csv': 'old\n' });
    execa.mockImplementation(sfFails(fixture('data-export-bulk-wait-ended.json')));

    const result = await exportDataSet(config, 'seed', 'dev', { waitMinutes: 1 });

    expect(result.errorCount).toBe(1);
    expect(result.operations[0]).toEqual({
      sobject: 'Account',
      file: 'accounts.csv',
      status: 'error',
      jobId: '750000000000039AAA',
      error: 'The export did not finish within 1 minute(s): job 750000000000039AAA was still running, and accounts.csv was not written. Run the export again with a longer --wait.',
    });
    expect(await fs.readFile(path.join(setDir, 'accounts.csv'), 'utf8')).toBe('old\n');
    expect(await filesOf()).toEqual(['accounts.csv', 'bulk.json']);
  });

  it('U127: an export that sf queued instead of waiting for is an error that names the job, and the earlier file stays as it was', async () => {
    await makeSet([{ sobject: 'Account', file: 'accounts.csv', query: QUERY }], { 'accounts.csv': 'old\n' });
    execa.mockImplementation(sfWrites(fixture('data-export-bulk-no-wait.json'), null));

    const result = await exportDataSet(config, 'seed', 'dev', { waitMinutes: 3 });

    expect(flag(execa.mock.calls[0][1], '--wait')).toBe('3');
    expect(result.errorCount).toBe(1);
    expect(result.operations[0]).toMatchObject({ sobject: 'Account', file: 'accounts.csv', status: 'error', jobId: '750000000000039AAA' });
    expect(result.operations[0].records).toBeUndefined();
    expect(result.operations[0].outputFile).toBeUndefined();
    expect(result.operations[0].error).toMatch(/did not finish within 3 minute\(s\): job 750000000000039AAA .*accounts\.csv was not written/);
    expect(result.operations[0].error).toContain('sf data export resume --job-id 750000000000039AAA');
    expect(result.operations[0].error).toContain('accounts.csv.partial');
    expect(await fs.readFile(path.join(setDir, 'accounts.csv'), 'utf8')).toBe('old\n');
    expect(await filesOf()).toEqual(['accounts.csv', 'bulk.json']);
  });

  it.each([
    ['fails after writing part of the file', sfFails(fixture('data-export-bulk-bad-query.json'), '"Id","Name"\n"001'), /No such column 'Nope' on entity 'Account'/],
    ['stops waiting after writing part of the file', sfFails(fixture('data-export-bulk-wait-ended.json'), '"Id","Name"\n"001'), /did not finish within/],
    ['queues the job after writing part of the file', sfWrites(fixture('data-export-bulk-no-wait.json'), '"Id","Name"\n"001'), /did not finish within/],
    ['prints nothing readable', sfWrites('', '"Id","Name"\n"001'), /did not report how many records it wrote/],
    ['reports records and writes no file', sfWrites(fixture('data-export-bulk-records.json'), null), /reported 7 record\(s\) and wrote no file/],
  ])('U127: when sf %s, no file with the name of a complete one is left', async (_what, sf, message) => {
    await makeSet([{ sobject: 'Account', file: 'accounts.csv', query: QUERY }]);
    execa.mockImplementation(sf);
    const result = await exportDataSet(config, 'seed', 'dev');
    expect(result.operations[0].status).toBe('error');
    expect(result.operations[0].error).toMatch(message);
    expect(result.errorCount).toBe(1);
    expect(await filesOf()).toEqual(['bulk.json']);
  });

  it('U127: a failing operation is recorded and the next one still runs', async () => {
    await makeSet([
      { sobject: 'Account', file: 'a.csv', query: 'SELECT Nope FROM Account' },
      { sobject: 'Contact', file: 'c.csv', query: 'SELECT Id FROM Contact' },
    ]);
    execa.mockImplementationOnce(sfFails(fixture('data-export-bulk-bad-query.json'))).mockImplementationOnce(sfWrites(fixture('data-export-bulk-ids.json')));
    const result = await exportDataSet(config, 'seed', 'dev');
    expect(result.operations.map((o) => o.status)).toEqual(['error', 'ok']);
    expect(result.operations[0].error).toMatch(/No such column 'Nope'/);
    expect(result.operations[1].records).toBe(2);
    expect(result.errorCount).toBe(1);
    expect(await filesOf()).toEqual(['bulk.json', 'c.csv']);
  });

  it('U127: an operation without a query is skipped with the reason, and its file is not touched', async () => {
    await makeSet([{ sobject: 'Account', file: 'a.csv' }, { sobject: 'Contact', file: 'c.csv', query: 'SELECT Id FROM Contact' }], { 'a.csv': 'Name\nAcme\n' });
    execa.mockImplementation(sfWrites(fixture('data-export-bulk-ids.json')));
    const result = await exportDataSet(config, 'seed', 'dev');
    expect(result.operations[0]).toEqual({ sobject: 'Account', file: 'a.csv', status: 'skipped', reason: 'no "query" in bulk.json for this operation' });
    expect(result.errorCount).toBe(0);
    expect(execa).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(path.join(setDir, 'a.csv'), 'utf8')).toBe('Name\nAcme\n');
  });

  it('U127: a bulk set with no query at all is an error that says what to add', async () => {
    await makeSet([{ sobject: 'Account', file: 'a.csv' }]);
    await expect(exportDataSet(config, 'seed', 'dev')).rejects.toThrow(/has no "query" in bulk\.json.*"query": "SELECT/);
    expect(execa).not.toHaveBeenCalled();
  });

  it('U127: waits data.bulk.waitMinutes, an explicit wait wins, and a wait of 0 becomes the default', async () => {
    await makeSet([{ sobject: 'Account', file: 'a.csv', query: QUERY }]);
    execa.mockImplementation(sfWrites(fixture('data-export-bulk-records.json')));
    await exportDataSet({ ...config, data: { dir: '.sfdt/data', bulk: { waitMinutes: 25 } } }, 'seed', 'dev');
    await exportDataSet({ ...config, data: { dir: '.sfdt/data', bulk: { waitMinutes: 25 } } }, 'seed', 'dev', { waitMinutes: 4 });
    await exportDataSet({ ...config, data: { dir: '.sfdt/data', bulk: { waitMinutes: 0 } } }, 'seed', 'dev');
    await exportDataSet(config, 'seed', 'dev', { waitMinutes: 0 });
    await exportDataSet({ ...config, data: { dir: '.sfdt/data', bulk: { waitMinutes: 25 } } }, 'seed', 'dev', { waitMinutes: 0 });
    await exportDataSet({ ...config, data: { dir: '.sfdt/data', bulk: { waitMinutes: '-5' } } }, 'seed', 'dev', { waitMinutes: -3 });
    expect(execa.mock.calls.map(([, args]) => flag(args, '--wait'))).toEqual(['25', '4', '10', '10', '25', '10']);
  });

  it('U127: an org alias that starts with "-" is refused before sf is called', async () => {
    await makeSet([{ sobject: 'Account', file: 'a.csv', query: QUERY }]);
    await expect(exportDataSet(config, 'seed', '--json')).rejects.toThrow(/must not start with "-"/);
    expect(execa).not.toHaveBeenCalled();
  });

  describe.skipIf(process.platform === 'win32')('links in the data set', () => {
    let outside;
    beforeEach(async () => {
      outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-bulk-outside-')));
      await fs.writeFile(path.join(outside, 'target.csv'), 'keep\n');
      execa.mockImplementation(sfWrites(fixture('data-export-bulk-records.json')));
    });
    afterEach(() => fs.remove(outside));
    const untouched = async () => {
      expect(await fs.readFile(path.join(outside, 'target.csv'), 'utf8')).toBe('keep\n');
      expect(await fs.readdir(outside)).toEqual(['target.csv']);
      expect(execa).not.toHaveBeenCalled();
    };

    it('U127: a file that is a link is refused and its target is not written', async () => {
      await makeSet([{ sobject: 'Account', file: 'a.csv', query: QUERY }]);
      await fs.symlink(path.join(outside, 'target.csv'), path.join(setDir, 'a.csv'));
      const result = await exportDataSet(config, 'seed', 'dev');
      expect(result.operations[0]).toMatchObject({ status: 'error', error: expect.stringMatching(/symlinks are not allowed/) });
      await untouched();
    });

    it('U127: a .partial that is a link is refused and its target is not written', async () => {
      await makeSet([{ sobject: 'Account', file: 'a.csv', query: QUERY }]);
      await fs.symlink(path.join(outside, 'target.csv'), path.join(setDir, 'a.csv.partial'));
      const result = await exportDataSet(config, 'seed', 'dev');
      expect(result.operations[0]).toMatchObject({ status: 'error', error: expect.stringMatching(/symlinks are not allowed/) });
      await untouched();
    });

    it('U127: a folder of the set that links out of it is refused, also when it links to another place in the project', async () => {
      await makeSet([{ sobject: 'Account', file: 'out/a.csv', query: QUERY }, { sobject: 'Contact', file: 'in/c.csv', query: QUERY }]);
      await fs.symlink(outside, path.join(setDir, 'out'));
      await fs.ensureDir(path.join(root, 'elsewhere'));
      await fs.symlink(path.join(root, 'elsewhere'), path.join(setDir, 'in'));
      const result = await exportDataSet(config, 'seed', 'dev');
      expect(result.operations.map((o) => o.status)).toEqual(['error', 'error']);
      expect(result.operations[0].error).toMatch(/outside the project|symlinks are not allowed/);
      expect(result.operations[1].error).toMatch(/outside the project|symlinks are not allowed/);
      expect(await fs.readdir(path.join(root, 'elsewhere'))).toEqual([]);
      await untouched();
    });

    it('U127: a data set folder that links out of the project is refused', async () => {
      await fs.outputFile(path.join(outside, 'bulk.json'), JSON.stringify({ operations: [{ sobject: 'Account', file: 'a.csv', query: QUERY }] }));
      await fs.ensureDir(path.join(root, '.sfdt/data'));
      await fs.symlink(outside, path.join(root, '.sfdt/data/seed'));
      const result = await exportDataSet(config, 'seed', 'dev');
      expect(result.operations[0]).toMatchObject({ status: 'error', error: expect.stringMatching(/outside the project|symlinks are not allowed/) });
      expect(execa).not.toHaveBeenCalled();
      expect((await fs.readdir(outside)).sort()).toEqual(['bulk.json', 'target.csv']);
    });

    it('U127: a file path that leaves the set folder is refused when the set is read', async () => {
      await makeSet([{ sobject: 'Account', file: '../../../escape.csv', query: QUERY }]);
      await expect(exportDataSet(config, 'seed', 'dev')).rejects.toThrow(/must stay inside the data set directory/);
      expect(execa).not.toHaveBeenCalled();
    });
  });
});

describe('exportDataSet for a tree data set', () => {
  it('U127: a tree set is exported with sf data export tree as before, whatever wait is given', async () => {
    const dir = path.join(root, '.sfdt/data/qa');
    await fs.outputFile(path.join(dir, 'queries.json'), JSON.stringify({ queries: ['SELECT Id FROM Account'] }));
    execa.mockResolvedValue({ stdout: JSON.stringify({ status: 0, result: [{ sobject: 'Account' }] }) });
    const result = await exportDataSet(config, 'qa', 'dev', { waitMinutes: 5 });
    expect(execa.mock.calls[0][1]).toEqual(['data', 'export', 'tree', '--target-org', 'dev', '--output-dir', path.join(dir, 'data'), '--plan', '--json', '--query', 'SELECT Id FROM Account']);
    expect(result).toEqual({ set: 'qa', org: 'dev', outputDir: path.join(dir, 'data'), planFile: null, records: 1 });
  });

  it('U127: a set with both files is still exported as a tree set', async () => {
    const dir = path.join(root, '.sfdt/data/both');
    await fs.outputFile(path.join(dir, 'queries.json'), JSON.stringify({ queries: ['SELECT Id FROM Account'] }));
    await fs.outputFile(path.join(dir, 'bulk.json'), JSON.stringify({ operations: [{ sobject: 'Account', file: 'a.csv', query: QUERY }] }));
    execa.mockResolvedValue({ stdout: JSON.stringify({ status: 0, result: [] }) });
    const result = await exportDataSet(config, 'both', 'dev');
    expect(execa.mock.calls[0][1].slice(0, 3)).toEqual(['data', 'export', 'tree']);
    expect(result.kind).toBeUndefined();
  });
});
