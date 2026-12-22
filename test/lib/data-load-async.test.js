/**
 * `sfdt data load --async` (and the MCP sfdt_data_load tool's `async`) against the flags of the
 * installed Salesforce CLI 2.161.16.
 *
 * Fixtures (test/fixtures/sf-2.161.16):
 * - command-flags.json and stderr-update-warning.txt are CAPTURED from the installed CLI (see
 *   test/helpers/sf-flags.js). `sf data import bulk` and `sf data upsert bulk` have --wait and no
 *   --async; `sf data import resume` and `sf data upsert resume` take --job-id.
 * - data-import-bulk-async.json is TAKEN FROM THE SOURCE of the installed plugin-data 5.1.32
 *   (lib/commands/data/import/bulk.js returns what lib/bulkIngest.js returns: with no --wait, or
 *   --wait 0, the job is created, not polled, and the result is { jobId }).
 * - data-upsert-bulk-async.json is TAKEN FROM THE SOURCE of the same plugin
 *   (lib/commands/data/upsert/bulk.js does NOT return bulkIngest's { jobId }: it calls
 *   job.check() and returns { jobInfo, records }, so the id is result.jobInfo.id; a queued job
 *   is in state UploadComplete with empty records). The jobInfo fields are those of the Bulk API
 *   2.0 job info the delete fixture shows.
 * No org was signed in to; the job id is a placeholder.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { bulkLoadDataSet, buildImportBulkArgs, buildUpsertBulkArgs } from '../../src/lib/data-runner.js';
import { sfArgvProblem, sfCommandId, sfFixture, SF_STDERR_WARNING } from '../helpers/sf-flags.js';

let root;
let config;

function writeBulkSet() {
  const dir = path.join(root, '.sfdt', 'data', 'seed');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'accounts.csv'), 'Name\nExample\n');
  fs.writeFileSync(path.join(dir, 'contacts.csv'), 'LastName,Ext__c\nExample,1\n');
  fs.writeFileSync(
    path.join(dir, 'bulk.json'),
    JSON.stringify({
      operations: [
        { sobject: 'Account', file: 'accounts.csv', operation: 'insert' },
        { sobject: 'Contact', file: 'contacts.csv', operation: 'upsert', externalId: 'Ext__c' },
      ],
    }),
  );
}

/** Refuses what the installed CLI refuses; answers like it when the job is only queued. */
async function fakeSf(bin, args) {
  const problem = sfArgvProblem(args);
  if (problem) {
    throw Object.assign(new Error('Command failed with exit code 2'), {
      stdout: JSON.stringify({ status: 2, name: 'NonExistentFlagsError', message: problem }),
      stderr: SF_STDERR_WARNING,
      exitCode: 2,
    });
  }
  const reply = { 'data:import:bulk': 'data-import-bulk-async.json', 'data:upsert:bulk': 'data-upsert-bulk-async.json' }[
    sfCommandId(args)
  ];
  if (!reply) throw new Error(`no captured reply for sf ${args.join(' ')}`);
  return { stdout: sfFixture(reply), stderr: SF_STDERR_WARNING, exitCode: 0 };
}

beforeEach(() => {
  vi.resetAllMocks();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-load-async-'));
  config = { _projectRoot: root, data: { dir: '.sfdt/data' } };
  writeBulkSet();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('data load --async', () => {
  it('U126: insert and upsert jobs are queued with flags the installed CLI accepts', async () => {
    execa.mockImplementation(fakeSf);

    const res = await bulkLoadDataSet(config, 'seed', 'dev', { async: true });

    const argvs = execa.mock.calls.map(([, args]) => args);
    expect(argvs.map(sfCommandId)).toEqual(['data:import:bulk', 'data:upsert:bulk']);
    for (const args of argvs) {
      expect(sfArgvProblem(args)).toBeNull();
      expect(args).not.toContain('--async');
      expect(args).not.toContain('--wait');
    }
    expect(res.operations.map((o) => o.status)).toEqual(['queued', 'queued']);
  });

  it('U126: returns each job id with the sf command that resumes it', async () => {
    execa.mockImplementation(fakeSf);

    const res = await bulkLoadDataSet(config, 'seed', 'dev', { async: true });

    expect(res.operations[0]).toMatchObject({
      jobId: '750000000000000AAA',
      resume: 'sf data import resume --job-id 750000000000000AAA',
    });
    expect(res.operations[1]).toMatchObject({
      jobId: '750000000000001AAA',
      resume: 'sf data upsert resume --job-id 750000000000001AAA',
    });
    for (const op of res.operations) {
      expect(sfArgvProblem(op.resume.split(' ').slice(1))).toBeNull();
    }
  });

  it('U126: a queued upsert reads its job id from the { jobInfo, records } reply sf upsert bulk prints', async () => {
    execa.mockImplementation(fakeSf);

    const res = await bulkLoadDataSet(config, 'seed', 'dev', { async: true });

    const upsert = res.operations[1];
    expect(upsert).toMatchObject({ operation: 'upsert', status: 'queued', jobId: '750000000000001AAA' });
    expect(upsert.error).toBeUndefined();
    expect(sfCommandId(upsert.resume.split(' ').slice(1))).toBe('data:upsert:resume');
  });

  it('U126: a queued job whose id sf did not print is an error, not queued', async () => {
    execa.mockResolvedValue({ stdout: '', stderr: SF_STDERR_WARNING, exitCode: 0 });

    const res = await bulkLoadDataSet(config, 'seed', 'dev', { async: true });

    expect(res.operations.map((o) => o.status)).toEqual(['error', 'error']);
    expect(res.operations[0].error).toMatch(/job id/i);
  });

  it('U126: the argv builders omit --wait instead of passing --async', () => {
    const insert = buildImportBulkArgs({ sobject: 'Account' }, 'dev', '/tmp/a.csv', { async: true, waitMinutes: 9 });
    const upsert = buildUpsertBulkArgs({ sobject: 'Contact', externalId: 'Ext__c' }, 'dev', '/tmp/c.csv', { async: true });
    for (const args of [insert, upsert]) {
      expect(sfArgvProblem(args)).toBeNull();
      expect(args).not.toContain('--async');
      expect(args).not.toContain('--wait');
    }
  });
});
