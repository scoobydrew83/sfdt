/**
 * Sandbox or production (#130): one answer, from the org itself.
 *
 * `sf org display --json` has no `isSandbox` field, so the old lookup called every
 * org production. `isSandboxOrg()` now asks the org (`Organization.IsSandbox`).
 * The fixtures are described in test/fixtures/sf-2.161.16/README.md.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { isSandboxOrg, readSandboxStatus, forgetSandboxStatus } from '../../src/lib/org-session.js';
import { isProductionOrg, guardProduction } from '../../src/lib/org-facts.js';
import { sfArgvProblem, sfCommandId, sfFixture, SF_STDERR_WARNING } from '../helpers/sf-flags.js';

const SANDBOX = sfFixture('data-query-organization-sandbox.json');
const PRODUCTION = sfFixture('data-query-organization-production.json');
const NO_ORG = sfFixture('data-query-no-org.json');

const answers = (stdout) => vi.mocked(execa).mockResolvedValue({ stdout, stderr: SF_STDERR_WARNING });
const records = (...rows) => JSON.stringify({ status: 0, result: { records: rows, totalSize: rows.length, done: true }, warnings: [] });
const sfCalls = () => vi.mocked(execa).mock.calls.filter(([bin]) => bin === 'sf');

beforeEach(() => {
  vi.mocked(execa).mockReset();
  forgetSandboxStatus();
});

describe('isSandboxOrg asks the org', () => {
  it('I130: fresh asks again, so an alias re-pointed from a sandbox to production is production at once', async () => {
    answers(SANDBOX);
    await expect(isProductionOrg('dev')).resolves.toBe(false);
    answers(PRODUCTION);
    await expect(isProductionOrg('dev', { fresh: true })).resolves.toBe(true);
    await expect(isProductionOrg('dev')).resolves.toBe(true);
    expect(sfCalls()).toHaveLength(2);
  });

  it('I130: a scratch org or sandbox (IsSandbox: true) is a sandbox, and sf org display is not asked', async () => {
    answers(SANDBOX);

    await expect(isSandboxOrg('dev')).resolves.toBe(true);

    expect(sfCalls()).toHaveLength(1);
    const [, args, options] = sfCalls()[0];
    expect(args).toEqual(['data', 'query', '--query', 'SELECT IsSandbox FROM Organization LIMIT 1', '--target-org', 'dev', '--json']);
    expect(sfCommandId(args)).toBe('data:query');
    expect(sfArgvProblem(args)).toBeNull();
    expect(options.timeout).toBeGreaterThan(0);
    expect(options.timeout).toBeLessThanOrEqual(60_000);
  });

  it('I130: an org that answers IsSandbox: false is production', async () => {
    answers(PRODUCTION);
    await expect(isSandboxOrg('prod')).resolves.toBe(false);
    await expect(readSandboxStatus('prod')).resolves.toEqual({ isSandbox: false, known: true, reason: null });
  });

  it.each([
    ['the text "true"', { IsSandbox: 'true' }],
    ['the number 1', { IsSandbox: 1 }],
    ['null', { IsSandbox: null }],
    ['no IsSandbox field', { Name: 'Example' }],
    ['a lower-case isSandbox field', { isSandbox: true }],
  ])('I130: only a literal true is a sandbox: %s is production', async (_label, row) => {
    answers(records(row));
    const status = await readSandboxStatus('odd');
    expect(status.isSandbox).toBe(false);
    expect(status.known).toBe(false);
    expect(status.reason).toMatch(/IsSandbox/);
  });

  it.each([
    ['no rows', records()],
    ['two rows', records({ IsSandbox: true }, { IsSandbox: true })],
    ['a row that is not an object', records('IsSandbox: true')],
    ['empty output', ''],
    ['output that is not JSON', 'IsSandbox: true'],
    ['JSON without a result', '{"status":0}'],
    ['records that are not a list', '{"status":0,"result":{"records":{"IsSandbox":true}}}'],
    ['the old sf org display shape', '{"status":0,"result":{"isSandbox":true}}'],
  ])('I130: an empty or odd answer is production: %s', async (_label, stdout) => {
    answers(stdout);
    const status = await readSandboxStatus('odd');
    expect(status).toMatchObject({ isSandbox: false, known: false });
    expect(status.reason).toBeTruthy();
  });

  it('I130: a failed lookup is production and does not throw; the reason is the message sf gave', async () => {
    vi.mocked(execa).mockRejectedValue(Object.assign(new Error('Command failed with exit code 2'), { exitCode: 2, stdout: NO_ORG, stderr: SF_STDERR_WARNING }));

    const status = await readSandboxStatus('no-such-alias-placeholder');

    expect(status).toMatchObject({ isSandbox: false, known: false });
    expect(status.reason).toContain('No authorization information found for no-such-alias-placeholder.');
    expect(status.reason).not.toMatch(/[\n\t]/);
    await expect(isSandboxOrg('no-such-alias-placeholder')).resolves.toBe(false);
  });

  it('I130: an answer that does not come in time is production', async () => {
    vi.mocked(execa).mockRejectedValue(Object.assign(new Error('Command timed out after 30000 milliseconds: sf data query'), { timedOut: true, stdout: '', stderr: '' }));
    const status = await readSandboxStatus('slow');
    expect(status).toMatchObject({ isSandbox: false, known: false });
    expect(status.reason).toMatch(/no answer within \d+ seconds/);
  });

  it('the reason of a failed lookup never repeats what the command printed', async () => {
    vi.mocked(execa).mockRejectedValue(
      Object.assign(new Error('Command failed: sf data query\nPRINTED OUTPUT'), { shortMessage: 'Command failed: sf data query', stdout: '', stderr: '' }),
    );
    const { reason } = await readSandboxStatus('dev', { fresh: true });
    expect(reason).toBe('Command failed: sf data query');
  });

  it('I130: no org named is production, without a call to sf', async () => {
    await expect(readSandboxStatus(undefined)).resolves.toMatchObject({ isSandbox: false, known: false });
    await expect(isSandboxOrg('')).resolves.toBe(false);
    expect(sfCalls()).toHaveLength(0);
  });
});

describe('one question per org and run', () => {
  afterEach(() => vi.useRealTimers());

  it('I130: asks an org once, however often and by whichever function it is asked', async () => {
    answers(SANDBOX);

    const [a, b] = await Promise.all([isSandboxOrg('dev'), isProductionOrg('dev')]);
    await guardProduction('dev', {}, 'change things');
    await guardProduction('dev', { production: true }, 'change things');
    await readSandboxStatus('dev');

    expect([a, b]).toEqual([true, false]);
    expect(sfCalls()).toHaveLength(1);
  });

  it('I130: a second org is asked for itself', async () => {
    vi.mocked(execa).mockImplementation(async (_bin, args) => ({ stdout: args.includes('dev') ? SANDBOX : PRODUCTION }));

    await expect(isSandboxOrg('dev')).resolves.toBe(true);
    await expect(isSandboxOrg('prod')).resolves.toBe(false);
    await expect(isSandboxOrg('dev')).resolves.toBe(true);

    expect(sfCalls()).toHaveLength(2);
  });

  it('I130: a failed lookup is kept too: the run does not ask again', async () => {
    vi.mocked(execa).mockRejectedValue(new Error('no auth'));
    await expect(isProductionOrg('x')).resolves.toBe(true);
    answers(SANDBOX);
    await expect(isProductionOrg('x')).resolves.toBe(true);
    expect(sfCalls()).toHaveLength(1);
  });

  it('I130: a process that lives on (MCP server, dashboard) asks again after a minute: an alias can be pointed at another org', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-24T10:00:00Z') });
    answers(SANDBOX);
    await expect(isSandboxOrg('dev')).resolves.toBe(true);

    vi.setSystemTime(new Date('2026-12-24T10:00:59Z'));
    answers(PRODUCTION);
    await expect(isSandboxOrg('dev')).resolves.toBe(true);
    expect(sfCalls()).toHaveLength(1);

    vi.setSystemTime(new Date('2026-12-24T10:01:01Z'));
    await expect(isSandboxOrg('dev')).resolves.toBe(false);
    expect(sfCalls()).toHaveLength(2);
  });
});

describe('the production guard reads the same answer', () => {
  it('I130: a sandbox or scratch org no longer needs --production', async () => {
    answers(SANDBOX);
    await expect(isProductionOrg('dev')).resolves.toBe(false);
    await expect(guardProduction('dev', {}, 'change things')).resolves.toEqual({ isProduction: false, acknowledged: false });
  });

  it('I130: production is refused without --production, and the message says the org answered', async () => {
    answers(PRODUCTION);
    const err = await guardProduction('prod', {}, 'change things').catch((e) => e);
    expect(err.exitCode).toBe(1);
    expect(err.message).toContain('"prod" is a production org');
    expect(err.message).toContain('this would change things');
    expect(err.message).toContain('Re-run with --production');
    expect(err.message).not.toMatch(/could not/i);
  });

  it('I130: an org that could not be asked is refused as production, and the message says why', async () => {
    vi.mocked(execa).mockRejectedValue(Object.assign(new Error('failed'), { exitCode: 2, stdout: NO_ORG }));
    const err = await guardProduction('typo', {}, 'change things').catch((e) => e);
    expect(err.exitCode).toBe(1);
    expect(err.message).toContain('Could not tell whether "typo" is a sandbox');
    expect(err.message).toContain('No authorization information found');
    expect(err.message).toContain('treated as production');
    expect(err.message).toContain('Re-run with --production');
  });

  it('I130: --production acknowledges either way', async () => {
    answers(PRODUCTION);
    await expect(guardProduction('prod', { production: true }, 'x')).resolves.toEqual({ isProduction: true, acknowledged: true });
    forgetSandboxStatus();
    answers(SANDBOX);
    await expect(guardProduction('dev', { production: true }, 'x')).resolves.toEqual({ isProduction: false, acknowledged: true });
  });
});
