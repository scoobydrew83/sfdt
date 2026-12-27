import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { query, rawQuery, count } from '../../src/lib/org-query.js';

beforeEach(() => vi.resetAllMocks());

describe('org-query query()', () => {
  it('returns the records array from sf data query --json', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ result: { records: [{ Id: '1' }, { Id: '2' }] } }),
    });
    const records = await query('dev', 'SELECT Id FROM Account');
    expect(records).toEqual([{ Id: '1' }, { Id: '2' }]);
  });

  it('passes the SOQL and org alias to sf', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ result: { records: [] } }) });
    await query('staging', 'SELECT Id FROM User');
    const [, args] = execa.mock.calls[0];
    expect(args).toEqual(
      expect.arrayContaining(['data', 'query', '--query', 'SELECT Id FROM User', '--target-org', 'staging', '--json']),
    );
    expect(args).not.toContain('--use-tooling-api');
  });

  it('adds --use-tooling-api when tooling option is set', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ result: { records: [] } }) });
    await query('dev', 'SELECT Id FROM ApexClass', { tooling: true });
    expect(execa.mock.calls[0][1]).toContain('--use-tooling-api');
  });

  it('adds --all-rows when all option is set', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ result: { records: [] } }) });
    await query('dev', 'SELECT Id FROM Account', { all: true });
    expect(execa.mock.calls[0][1]).toContain('--all-rows');
  });

  it('throws a friendly error when no org alias is given', async () => {
    await expect(query('', 'SELECT Id FROM Account')).rejects.toThrow(/No org specified/);
    expect(execa).not.toHaveBeenCalled();
  });

  it('returns [] when the response has no records key', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ result: {} }) });
    expect(await query('dev', 'SELECT Id FROM Account')).toEqual([]);
  });

  it('passes { timeout } to execa when timeoutMs is set', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ result: { records: [] } }) });
    await query('dev', 'SELECT Id FROM Account', { timeoutMs: 5000 });
    expect(execa).toHaveBeenCalledWith(
      'sf',
      expect.arrayContaining(['data', 'query']),
      { timeout: 5000 },
    );
  });

  it('passes no options to execa when timeoutMs is not set (backward-compatible)', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ result: { records: [] } }) });
    await query('dev', 'SELECT Id FROM Account');
    expect(execa).toHaveBeenCalledWith('sf', expect.arrayContaining(['data', 'query']));
    expect(execa.mock.calls[0]).toHaveLength(2);
  });

  it('surfaces the structured sf error message on failure', async () => {
    const err = new Error('Command failed');
    err.stdout = JSON.stringify({ status: 1, message: 'No such column Foo on Account' });
    err.stderr = '';
    execa.mockRejectedValueOnce(err);
    await expect(query('dev', 'SELECT Foo FROM Account')).rejects.toThrow(/No such column Foo/);
  });

  it('falls back to the structured error message on stderr when stdout is empty', async () => {
    const err = new Error('Command failed with exit code 1');
    err.stdout = '';
    err.stderr = JSON.stringify({ status: 1, message: 'No authorization information found for dev.' });
    execa.mockRejectedValueOnce(err);
    await expect(query('dev', 'SELECT Id FROM Account')).rejects.toThrow(/No authorization information found/);
  });

  it('prefers the stdout message over stderr when both carry one', async () => {
    const err = new Error('Command failed with exit code 1');
    err.stdout = JSON.stringify({ status: 1, message: 'STDOUT message wins' });
    err.stderr = JSON.stringify({ status: 1, message: 'STDERR message' });
    execa.mockRejectedValueOnce(err);
    await expect(query('dev', 'SELECT Id FROM Account')).rejects.toThrow(/STDOUT message wins/);
  });
});

describe('org-query query() with { strict: true }', () => {
  it('U113: throws when sf exits 0 but stdout is empty or not JSON, instead of returning no records', async () => {
    for (const stdout of ['', '{"status":0,"result":{"records":[{"Id":"1"}', 'not json']) {
      execa.mockResolvedValueOnce({ stdout });
      await expect(query('dev', 'SELECT Id FROM EventLogFile', { strict: true })).rejects.toMatchObject({
        code: 'SFDT_QUERY_UNREADABLE',
      });
    }
  });

  it('U113: throws when the result has no records array', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ status: 0, result: { totalSize: 0 } }) });
    await expect(query('dev', 'SELECT Id FROM EventLogFile', { strict: true })).rejects.toMatchObject({
      code: 'SFDT_QUERY_UNREADABLE',
    });
  });

  it('U113: returns the records of a readable result, an empty one included', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ status: 0, result: { records: [], totalSize: 0, done: true } }) });
    expect(await query('dev', 'SELECT Id FROM EventLogFile', { strict: true })).toEqual([]);
  });

  it('without strict, an unreadable result still reads as no records (unchanged for other callers)', async () => {
    execa.mockResolvedValueOnce({ stdout: '' });
    expect(await query('dev', 'SELECT Id FROM Account')).toEqual([]);
  });
});

describe('org-query rawQuery()', () => {
  it('returns records, totalSize, and done', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ result: { records: [{ Id: '1' }], totalSize: 1, done: true } }),
    });
    const res = await rawQuery('dev', 'SELECT Id FROM Account');
    expect(res).toEqual({ records: [{ Id: '1' }], totalSize: 1, done: true });
  });
});

describe('org-query count()', () => {
  it('returns totalSize for a regular query', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ result: { records: [{ Id: '1' }, { Id: '2' }, { Id: '3' }], totalSize: 3 } }),
    });
    expect(await count('dev', 'SELECT Id FROM Account')).toBe(3);
  });

  it('returns totalSize for an aggregate COUNT() query (empty records)', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ result: { records: [], totalSize: 42 } }),
    });
    expect(await count('dev', 'SELECT COUNT() FROM Account')).toBe(42);
  });
});

describe('the error of a failed query', () => {
  it('is read from stderr when the envelope on stdout has no message', async () => {
    execa.mockRejectedValueOnce(
      Object.assign(new Error('Command failed'), { stdout: '{"status":1}', stderr: '{"message":"sObject type Foo is not supported"}' }),
    );
    await expect(query('dev', 'SELECT Id FROM Foo')).rejects.toThrow('sObject type Foo is not supported');
  });
});
