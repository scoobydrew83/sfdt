/**
 * `sfdt data delete` (and the MCP sfdt_data_delete tool, which runs it) against the flags of
 * the installed Salesforce CLI 2.161.16.
 *
 * Fixtures (test/fixtures/sf-2.161.16):
 * - command-flags.json and stderr-update-warning.txt are CAPTURED from the installed CLI (see
 *   test/helpers/sf-flags.js). `sf data delete bulk` has --file and no --query.
 * - data-export-bulk-*.json are TAKEN FROM THE SOURCE of the installed plugin-data 5.1.32
 *   (lib/commands/data/export/bulk.js returns { totalSize, filePath } when it waits).
 * - data-delete-bulk.json is TAKEN FROM THE SOURCE of the same plugin
 *   (lib/commands/data/delete/bulk.js returns { jobInfo, records }).
 * - data-delete-bulk-failed-records.json is TAKEN FROM THE SOURCE of the same plugin and of
 *   sf-plugins-core: when a delete job finishes with rejected records, lib/bulkIngest.js throws
 *   error.failedRecordDetails with setData({ jobId, state }), so sf exits 1 and prints
 *   SfCommandError.toJson() on stdout (name, message, actions, data.jobId, status 1; stack
 *   removed). It reports no record counts.
 * - data-export-bulk-no-org.json is CAPTURED: `sf data export bulk ... --target-org no-such-org --json`
 *   (an alias with no sign-in; stack trace removed).
 * No org was signed in to; every id, name and path is a placeholder.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { deleteDataSet, buildIdQuery, planDataSetDelete } from '../../src/lib/data-runner.js';
import { sfArgvProblem, sfCommandId, sfFixture, SF_STDERR_WARNING } from '../helpers/sf-flags.js';

let root;
let config;

const writeSet = (queries) => {
  const dir = path.join(root, '.sfdt', 'data', 'qa');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'queries.json'), JSON.stringify({ queries }));
};

const fail = (stdout, exitCode = 1) =>
  Object.assign(new Error(`Command failed with exit code ${exitCode}`), { stdout, stderr: SF_STDERR_WARNING, exitCode });

/**
 * A stand-in for the installed CLI: it refuses an argv the real one would refuse (flag list
 * CAPTURED), writes the export CSV, and prints the update warning on stderr like the real one.
 */
function fakeSf({ exportFixture = 'data-export-bulk-ids.json', deleteFixture = 'data-delete-bulk.json', csv = 'Id\n001000000000001AAA\n001000000000002AAA\n' } = {}) {
  return async (bin, args) => {
    const problem = sfArgvProblem(args);
    if (problem) {
      throw fail(JSON.stringify({ status: 2, name: 'NonExistentFlagsError', message: problem }), 2);
    }
    const id = sfCommandId(args);
    if (id === 'data:export:bulk') {
      fs.writeFileSync(args[args.indexOf('--output-file') + 1], csv);
      return { stdout: sfFixture(exportFixture), stderr: SF_STDERR_WARNING, exitCode: 0 };
    }
    if (id === 'data:delete:bulk') {
      return { stdout: sfFixture(deleteFixture), stderr: SF_STDERR_WARNING, exitCode: 0 };
    }
    throw fail(JSON.stringify({ status: 1, message: `unexpected command ${id}` }));
  };
}

const calls = () => execa.mock.calls.map(([, args]) => args);

beforeEach(() => {
  vi.resetAllMocks();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-data-delete-'));
  config = { _projectRoot: root, data: { dir: '.sfdt/data' } };
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('data delete reads matching Ids, then deletes them by file', () => {
  it('U125: every sf call is one the installed CLI accepts, and the records are deleted', async () => {
    writeSet(["SELECT Id, Name FROM Account WHERE Name LIKE 'Test%'"]);
    execa.mockImplementation(fakeSf());

    const res = await deleteDataSet(config, 'qa', 'dev');

    for (const args of calls()) expect(sfArgvProblem(args)).toBeNull();
    expect(res.sobjects).toEqual([
      expect.objectContaining({ sobject: 'Account', status: 'ok', matched: 2, deleted: 2, jobId: '750000000000000AAA' }),
    ]);
  });

  it('U125: exports the Ids with sf data export bulk --query, then passes that CSV to sf data delete bulk --file', async () => {
    writeSet(["SELECT Id, Name FROM Account WHERE Name LIKE 'Test%'"]);
    execa.mockImplementation(fakeSf());

    await deleteDataSet(config, 'qa', 'dev');

    const [exportArgs, deleteArgs] = calls();
    expect(sfCommandId(exportArgs)).toBe('data:export:bulk');
    expect(exportArgs[exportArgs.indexOf('--query') + 1]).toBe("SELECT Id FROM Account WHERE Name LIKE 'Test%'");
    expect(exportArgs).toEqual(expect.arrayContaining(['--result-format', 'csv', '--target-org', 'dev', '--json']));
    expect(sfCommandId(deleteArgs)).toBe('data:delete:bulk');
    expect(deleteArgs[deleteArgs.indexOf('--file') + 1]).toBe(exportArgs[exportArgs.indexOf('--output-file') + 1]);
    expect(deleteArgs).toEqual(expect.arrayContaining(['--sobject', 'Account', '--target-org', 'dev', '--json']));
    expect(deleteArgs).not.toContain('--query');
  });

  it('U125: waits for both jobs, so the result reports a finished delete', async () => {
    writeSet(['SELECT Id FROM Account']);
    execa.mockImplementation(fakeSf());
    await deleteDataSet({ ...config, data: { ...config.data, bulk: { waitMinutes: 4 } } }, 'qa', 'dev');
    for (const args of calls()) expect(args[args.indexOf('--wait') + 1]).toBe('4');
  });

  it.each([0, 'soon'])('U125: still waits for both jobs when data.bulk.waitMinutes is %s', async (waitMinutes) => {
    writeSet(['SELECT Id FROM Account']);
    execa.mockImplementation(fakeSf());
    await deleteDataSet({ ...config, data: { ...config.data, bulk: { waitMinutes } } }, 'qa', 'dev');
    expect(calls()).toHaveLength(2);
    for (const args of calls()) expect(Number(args[args.indexOf('--wait') + 1])).toBeGreaterThanOrEqual(1);
  });

  it('U125: removes the temporary Id files afterwards', async () => {
    writeSet(['SELECT Id FROM Account']);
    execa.mockImplementation(fakeSf());
    await deleteDataSet(config, 'qa', 'dev');
    const csv = calls()[0][calls()[0].indexOf('--output-file') + 1];
    expect(fs.existsSync(csv)).toBe(false);
  });

  it('U164: a query that matches no records deletes nothing and says so, without a delete job', async () => {
    writeSet(['SELECT Id FROM Account']);
    execa.mockImplementation(fakeSf({ exportFixture: 'data-export-bulk-empty.json', csv: '' }));

    const res = await deleteDataSet(config, 'qa', 'dev');

    expect(calls().map(sfCommandId)).toEqual(['data:export:bulk']);
    expect(res.sobjects[0]).toMatchObject({ sobject: 'Account', status: 'ok', matched: 0, deleted: 0 });
  });

  it('U164: an export that did not report a record count is an error, and nothing is deleted', async () => {
    writeSet(['SELECT Id FROM Account']);
    execa.mockImplementation(async () => ({ stdout: '', stderr: SF_STDERR_WARNING, exitCode: 0 }));

    const res = await deleteDataSet(config, 'qa', 'dev');

    expect(calls()).toHaveLength(1);
    expect(res.sobjects[0]).toMatchObject({ sobject: 'Account', status: 'error' });
    expect(res.sobjects[0].error).toMatch(/nothing was deleted/i);
  });

  it('U164: a failed export (sf exit non-zero) is an error with sf\'s own message, and nothing is deleted', async () => {
    writeSet(['SELECT Id FROM Account']);
    execa.mockRejectedValue(fail(sfFixture('data-export-bulk-no-org.json'), 2));

    const res = await deleteDataSet(config, 'qa', 'dev');

    expect(calls()).toHaveLength(1);
    expect(res.sobjects[0].status).toBe('error');
    expect(res.sobjects[0].error).toMatch(/No authorization information found for no-such-org/);
  });

  it('U164: a delete job that reports no record counts is an error, never ok', async () => {
    writeSet(['SELECT Id FROM Account']);
    const sf = fakeSf();
    execa.mockImplementation(async (bin, args) =>
      sfCommandId(args) === 'data:delete:bulk'
        ? { stdout: 'not json', stderr: SF_STDERR_WARNING, exitCode: 0 }
        : sf(bin, args));

    const res = await deleteDataSet(config, 'qa', 'dev');

    expect(res.sobjects[0].status).toBe('error');
  });

  it('U164: rejected records (sf exits 1, job id in data.jobId) make the object an error that keeps the job id', async () => {
    writeSet(['SELECT Id FROM Account']);
    const sf = fakeSf();
    execa.mockImplementation(async (bin, args) => {
      if (sfCommandId(args) === 'data:delete:bulk') throw fail(sfFixture('data-delete-bulk-failed-records.json'), 1);
      return sf(bin, args);
    });

    const res = await deleteDataSet(config, 'qa', 'dev');

    expect(res.sobjects[0]).toMatchObject({ sobject: 'Account', status: 'error', matched: 2, jobId: '750000000000000AAA' });
    expect(res.sobjects[0].error).toMatch(/failed to process 1 records/);
    expect(res.sobjects[0].error).toMatch(/sf data bulk results --job-id 750000000000000AAA/);
    expect(res.sobjects[0].deleted).toBeUndefined();
    expect(res.sobjects[0].failed).toBeUndefined();
  });

  it('U164: a delete reply that reports rejected records with exit 0 is an error too, with the job id', async () => {
    writeSet(['SELECT Id FROM Account']);
    const partial = JSON.parse(sfFixture('data-delete-bulk.json'));
    partial.result.jobInfo.numberRecordsFailed = 1;
    const sf = fakeSf();
    execa.mockImplementation(async (bin, args) =>
      sfCommandId(args) === 'data:delete:bulk'
        ? { stdout: JSON.stringify(partial), stderr: SF_STDERR_WARNING, exitCode: 0 }
        : sf(bin, args));

    const res = await deleteDataSet(config, 'qa', 'dev');

    expect(res.sobjects[0]).toMatchObject({ sobject: 'Account', status: 'error', matched: 2, deleted: 1, failed: 1, jobId: '750000000000000AAA' });
    expect(res.sobjects[0].error).toMatch(/1 record\(s\) were not deleted/);
    expect(res.sobjects[0].error).toMatch(/sf data bulk results --job-id 750000000000000AAA/);
  });

  it('U164: a select list with a child subquery still deletes the parent object', async () => {
    writeSet(['SELECT Id, (SELECT Id FROM Contacts) FROM Account WHERE Id IN (SELECT AccountId FROM Case)']);
    execa.mockImplementation(fakeSf());

    const res = await deleteDataSet(config, 'qa', 'dev');

    const [exportArgs] = calls();
    expect(exportArgs[exportArgs.indexOf('--query') + 1]).toBe('SELECT Id FROM Account WHERE Id IN (SELECT AccountId FROM Case)');
    expect(res.sobjects[0]).toMatchObject({ sobject: 'Account', status: 'ok' });
  });
});

describe('planDataSetDelete', () => {
  it('U125: resolves the object from the top-level FROM, the one the delete removes', () => {
    const [step] = planDataSetDelete(['SELECT Id, Name, (SELECT Id, LastName FROM Contacts) FROM Account']);
    expect(step).toMatchObject({ sobject: 'Account', idQuery: 'SELECT Id FROM Account' });
  });

  it('U125: a skipped query is reported with its reason, and runs no sf command', async () => {
    writeSet(['DELETE FROM Contact']);
    execa.mockImplementation(fakeSf());

    const res = await deleteDataSet(config, 'qa', 'dev');

    expect(calls()).toHaveLength(0);
    expect(res.sobjects[0]).toMatchObject({ sobject: null, status: 'skipped', reason: expect.stringMatching(/not a SELECT/) });
  });
});

describe('data delete refuses what it cannot delete exactly', () => {
  it('U125: an aggregate query (SELECT COUNT() FROM …) is refused, not rewritten to every matching row', async () => {
    writeSet(["SELECT COUNT() FROM Account WHERE Name LIKE 'Test%'", 'SELECT COUNT(Id), Name FROM Account GROUP BY Name']);
    execa.mockImplementation(fakeSf());

    const res = await deleteDataSet(config, 'qa', 'dev');

    expect(calls(), 'no Id export, no delete').toHaveLength(0);
    for (const s of res.sobjects) {
      expect(s).toMatchObject({ sobject: null, status: 'skipped', reason: expect.stringMatching(/aggregate/i) });
    }
  });

  it('U125: a field or filter that only looks like an aggregate is not refused', () => {
    const plan = planDataSetDelete([
      'SELECT Id, Count__c FROM Account WHERE Id IN (SELECT AccountId FROM Case)',
      "SELECT Id FROM Account WHERE Name = 'COUNT()'",
      'SELECT Id, min FROM Account',
      'SELECT Id, toLabel(Industry) FROM Account',
      'SELECT Id, Max__c FROM Sum__c',
    ]);
    expect(plan.map((p) => p.skip)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(plan.map((p) => p.sobject)).toEqual(['Account', 'Account', 'Account', 'Account', 'Sum__c']);
  });

  it('U125: an aggregate wrapped in another function (FORMAT(SUM(…))) is refused, and no sf command runs', async () => {
    writeSet([
      'SELECT FORMAT(SUM(Amount)) FROM Opportunity',
      'SELECT FORMAT(MIN(CloseDate)) Amt FROM Opportunity',
      'SELECT convertCurrency(MAX(Amount)) FROM Opportunity',
      'SELECT Id, FORMAT( convertCurrency( avg (Amount) ) ) a FROM Opportunity',
    ]);
    execa.mockImplementation(fakeSf());

    const res = await deleteDataSet(config, 'qa', 'dev');

    expect(calls(), 'no Id export, no delete').toHaveLength(0);
    expect(res.sobjects).toHaveLength(4);
    for (const s of res.sobjects) {
      expect(s).toMatchObject({ sobject: null, status: 'skipped', reason: expect.stringMatching(/aggregate/i) });
    }
  });

  it('U125: an aggregate inside a child subquery of the select list is refused too', () => {
    const plan = planDataSetDelete([
      'SELECT Id, (SELECT COUNT() FROM Contacts) FROM Account',
      'SELECT Id, (SELECT FORMAT(MAX(Amount)) FROM Opportunities) FROM Account',
    ]);
    for (const p of plan) expect(p).toMatchObject({ sobject: null, skip: expect.stringMatching(/aggregate/i) });
    expect(plan.every((p) => p.idQuery === undefined)).toBe(true);
  });

  it('U125: a top-level GROUP BY is refused, also without an aggregate in the select list', () => {
    const plan = planDataSetDelete([
      'SELECT Name FROM Account GROUP BY Name',
      'SELECT Id FROM Account GROUP BY Id',
      'SELECT LeadSource FROM Lead group\n  by ROLLUP(LeadSource)',
    ]);
    for (const p of plan) expect(p).toMatchObject({ sobject: null, skip: expect.stringMatching(/GROUP BY/) });
  });

  it('U125: a top-level HAVING is refused', () => {
    const [step] = planDataSetDelete(['SELECT Id FROM Account HAVING COUNT(Id) > 1']);
    expect(step).toMatchObject({ sobject: null, skip: expect.stringMatching(/HAVING/) });
    expect(step.idQuery).toBeUndefined();
  });

  it('U125: a block comment is refused, so the object inside it is never the one deleted', async () => {
    writeSet([
      'SELECT Id /* FROM Contact */ FROM Account',
      '/* cleanup */ SELECT Id FROM Account',
      'SELECT COUNT/**/() FROM Account',
      "SELECT Id FROM Account /* WHERE Name = 'Test' */",
    ]);
    execa.mockImplementation(fakeSf());

    const res = await deleteDataSet(config, 'qa', 'dev');

    expect(calls()).toHaveLength(0);
    for (const s of res.sobjects) {
      expect(s).toMatchObject({ sobject: null, status: 'skipped', reason: expect.stringMatching(/comment/i) });
    }
  });

  it('U125: a line comment (// or --) is refused', () => {
    const plan = planDataSetDelete([
      'SELECT Id // FROM Contact\nFROM Account',
      'SELECT Id -- FROM Contact\nFROM Account',
      "SELECT Id FROM Account // WHERE Name = 'Test'",
      "SELECT Id FROM Account -- WHERE Name = 'Test'",
    ]);
    for (const p of plan) expect(p).toMatchObject({ sobject: null, skip: expect.stringMatching(/comment/i) });
  });

  it('U125: a comment marker inside a string literal is text, and the query is planned', () => {
    const query = "SELECT Id FROM Account WHERE Website = 'http://example.com/*x*/' AND Name != '-- none --'";
    expect(planDataSetDelete([query])).toEqual([{ query, sobject: 'Account', idQuery: query }]);
  });

  it('U125: LIMIT and OFFSET are kept in the Id query, never dropped', async () => {
    writeSet(["SELECT Id, Name FROM Account WHERE Name LIKE 'Test%' ORDER BY Name DESC NULLS LAST LIMIT 5 OFFSET 10"]);
    execa.mockImplementation(fakeSf());

    await deleteDataSet(config, 'qa', 'dev');

    const [exportArgs] = calls();
    expect(exportArgs[exportArgs.indexOf('--query') + 1])
      .toBe("SELECT Id FROM Account WHERE Name LIKE 'Test%' ORDER BY Name DESC NULLS LAST LIMIT 5 OFFSET 10");
  });

  it('U125: everything from the top-level FROM onward reaches sf exactly as written', () => {
    const rests = [
      'FROM Account a WHERE a.Name != null',
      'FROM Account AS a WHERE a.Name != null',
      'FROM Account USING SCOPE mine',
      "FROM Account WHERE CreatedDate > 2024-01-01T00:00:00-08:00 AND Amount__c >= -1.5 AND Type IN ('A', 'B')",
      'FROM Account WHERE Id IN (SELECT AccountId FROM Contact WHERE Id IN (SELECT ContactId FROM Case))',
      'FROM Account WHERE CreatedDate = LAST_N_DAYS:30 WITH SECURITY_ENFORCED',
      'FROM Account ALL ROWS',
      'FROM Account\n  WHERE Name != null\n  LIMIT 200\n  FOR UPDATE',
    ];
    const plan = planDataSetDelete(rests.map((r) => `SELECT Id, Name ${r}`));
    expect(plan.map((p) => p.skip)).toEqual(rests.map(() => undefined));
    expect(plan.map((p) => p.idQuery)).toEqual(rests.map((r) => `SELECT Id ${r}`));
    expect(plan.every((p) => p.sobject === 'Account')).toBe(true);
  });

  it('U125: a select-list function not known to keep one row per record is refused', () => {
    const plan = planDataSetDelete([
      'SELECT Id, Account_Count(Id) FROM Account',
      'SELECT CALENDAR_YEAR(CreatedDate) FROM Opportunity',
      'SELECT FORMAT(MEDIAN(Amount)) FROM Opportunity',
    ]);
    for (const p of plan) expect(p).toMatchObject({ sobject: null, skip: expect.stringMatching(/function/) });
    expect(plan[0].skip).toMatch(/Account_Count\(\)/);
  });

  it('U125: select lists of fields, child subqueries, TYPEOF and row functions are planned', () => {
    const lists = [
      'Id',
      'Id, Name, Owner.Profile.Name, ns__Field__c',
      'a.Id, a.Name',
      'Id, (SELECT Id, LastName FROM Contacts WHERE Email != null ORDER BY LastName LIMIT 5), (SELECT Id FROM Opportunities)',
      'FIELDS(ALL)',
      'Id, toLabel(Industry), FORMAT(AnnualRevenue) rev, convertCurrency(AnnualRevenue) conv, FORMAT(convertCurrency(AnnualRevenue)) both',
      "Id, DISTANCE(Location__c, GEOLOCATION(37.775, -122.418), 'mi') dist",
      'Id, TYPEOF Owner WHEN User THEN FirstName, LastName WHEN Group THEN Name ELSE Name END, Name',
    ];
    const plan = planDataSetDelete(lists.map((l) => `SELECT ${l} FROM Account a LIMIT 200`));
    expect(plan.map((p) => p.skip)).toEqual(lists.map(() => undefined));
    expect(plan.every((p) => p.idQuery === 'SELECT Id FROM Account a LIMIT 200' && p.sobject === 'Account')).toBe(true);
  });

  it('U125: a select list that is empty or not made of fields is refused, not replaced by Id', () => {
    const plan = planDataSetDelete([
      'SELECT FROM Account',
      'SELECT * FROM Account',
      "SELECT Id, 'x FROM Contact' FROM Account",
      'SELECT DISTINCT Name FROM Account',
      'SELECT Id, FROM Account',
      'SELECT (Id) FROM Account',
      'SELECT Id, 5 FROM Account',
      'SELECT Id, FORMAT(AnnualRevenue > 5) FROM Account',
      'SELECT Id, toLabel((Industry)) FROM Account',
      'SELECT Id, FORMAT(AnnualRevenue) rev extra FROM Account',
      'SELECT Id, TYPEOF Owner WHEN User THEN FirstName FROM Account',
    ]);
    for (const p of plan) {
      expect(p.sobject, p.query).toBeNull();
      expect(p.idQuery, p.query).toBeUndefined();
      expect(p.skip, p.query).toMatch(/select list|SOQL does not use/);
    }
  });

  it('U125: a FROM clause with a second object or with text that is not a clause is refused', () => {
    const plan = planDataSetDelete([
      'SELECT c.Id FROM Contact c, c.Account a',
      'SELECT Id FROM Account, Contact',
      'SELECT Id FROM Account UNION SELECT Id FROM Contact',
      'SELECT Id FROM (SELECT Id FROM Account)',
      'SELECT Id FROM Account.Contacts',
      'SELECT Id FROM Account AS WHERE Name != null',
      "SELECT Id FROM Account WHERE Name = 'x' FROM Contact",
    ]);
    for (const p of plan) {
      expect(p.sobject, p.query).toBeNull();
      expect(p.idQuery, p.query).toBeUndefined();
      expect(p.skip, p.query).toMatch(/FROM/);
    }
  });

  it('U125: an unclosed string literal or an unbalanced parenthesis is refused', () => {
    const plan = planDataSetDelete([
      "SELECT Id FROM Account WHERE Name = 'unterminated",
      "SELECT Id FROM Account WHERE Name = 'it\\'",
      'SELECT Id) FROM Account',
      'SELECT Id FROM Account WHERE (Name != null',
      'SELECT Id FROM Account WHERE Name != null)',
    ]);
    for (const p of plan) {
      expect(p.sobject, p.query).toBeNull();
      expect(p.skip, p.query).toMatch(/never closed|unbalanced/);
    }
  });

  it('U125: a character SOQL does not use outside a string literal is refused', () => {
    const plan = planDataSetDelete([
      'SELECT Id FROM Account; SELECT Id FROM Contact',
      'SELECT Id FROM Account WHERE Name = "x FROM Contact"',
      'SELECT Id FROM Account\u00a0WHERE Name != null',
      'SELECT Id FROM Account WHERE Name != null | Id != null',
    ]);
    for (const p of plan) {
      expect(p.sobject, p.query).toBeNull();
      expect(p.idQuery, p.query).toBeUndefined();
      expect(p.skip, p.query).toMatch(/SOQL does not use/);
    }
  });

  it('U125: a control character is refused, inside a string literal too', () => {
    const plan = planDataSetDelete([
      'SELECT Name FROM Account GROUP\u001fBY Name',
      "SELECT Id FROM Account WHERE Name = 'a\u001b[2Kb'",
    ]);
    for (const p of plan) {
      expect(p).toMatchObject({ sobject: null, skip: expect.stringMatching(/control character/) });
      expect(p.idQuery).toBeUndefined();
    }
  });

  it('U125: a query that is not text is refused', async () => {
    writeSet([['SELECT Id FROM Account'], 42, null, { query: 'SELECT Id FROM Account' }]);
    execa.mockImplementation(fakeSf());

    const res = await deleteDataSet(config, 'qa', 'dev');

    expect(calls()).toHaveLength(0);
    for (const s of res.sobjects) expect(s).toMatchObject({ sobject: null, status: 'skipped', reason: expect.stringMatching(/not a text query/) });
  });

  it('U125: a top-level FROM directly after a closing parenthesis is found, and the parent object is deleted', async () => {
    writeSet(['SELECT Id,(SELECT Id FROM Contacts)FROM Account']);
    execa.mockImplementation(fakeSf());

    const res = await deleteDataSet(config, 'qa', 'dev');

    const [exportArgs, deleteArgs] = calls();
    expect(exportArgs[exportArgs.indexOf('--query') + 1]).toBe('SELECT Id FROM Account');
    expect(deleteArgs[deleteArgs.indexOf('--sobject') + 1]).toBe('Account');
    expect(res.sobjects[0]).toMatchObject({ sobject: 'Account', status: 'ok' });
  });

  it('U125: a delete that processed fewer records than were exported is an error, not ok', async () => {
    writeSet(['SELECT Id FROM Account']);
    const short = JSON.parse(sfFixture('data-delete-bulk.json'));
    short.result.jobInfo.numberRecordsProcessed = 1;
    const sf = fakeSf();
    execa.mockImplementation(async (bin, args) =>
      sfCommandId(args) === 'data:delete:bulk'
        ? { stdout: JSON.stringify(short), stderr: SF_STDERR_WARNING, exitCode: 0 }
        : sf(bin, args));

    const res = await deleteDataSet(config, 'qa', 'dev');

    expect(res.sobjects[0]).toMatchObject({ status: 'error', matched: 2, deleted: 1, jobId: '750000000000000AAA' });
    expect(res.sobjects[0].error).toMatch(/processed 1 of the 2 records/);
  });
});

describe('buildIdQuery', () => {
  it('U164: keeps FROM onward and selects only Id', () => {
    expect(buildIdQuery('select Name, Industry from Account where Name = \'From here\' limit 5'))
      .toBe("SELECT Id from Account where Name = 'From here' limit 5");
  });

  it('U164: returns null for text that is not a SELECT with a FROM', () => {
    expect(buildIdQuery('not soql')).toBeNull();
    expect(buildIdQuery('SELECT Id')).toBeNull();
  });
});
