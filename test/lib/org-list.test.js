import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { listOrgs } from '../../src/lib/org-list.js';

const entry = (alias, over = {}) => ({
  alias,
  username: `${alias}@example.invalid`,
  orgId: '00D000000000000AAA',
  accessToken: 'PLACEHOLDER-ACCESS-TOKEN',
  instanceUrl: 'https://example.invalid',
  clientId: 'PLACEHOLDER-CLIENT',
  isDefaultUsername: false,
  isDevHub: false,
  ...over,
});
const LIST = {
  status: 0,
  result: {
    other: [entry('prod', { isDevHub: true })],
    devHubs: [entry('prod', { isDevHub: true })],
    nonScratchOrgs: [entry('prod', { isDevHub: true }), entry('uat', { isSandbox: true, isDefaultUsername: true })],
    sandboxes: [entry('uat', { isSandbox: true, isDefaultUsername: true })],
    scratchOrgs: [entry('feature', { expirationDate: '2027-01-01', isExpired: false })],
  },
  warnings: [],
};

beforeEach(() => vi.resetAllMocks());

describe('listOrgs', () => {
  it('U182: lists each authenticated org once, with the default marked', async () => {
    execa.mockResolvedValue({ stdout: JSON.stringify(LIST) });
    const orgs = await listOrgs();
    expect(execa).toHaveBeenCalledWith('sf', ['org', 'list', '--json', '--skip-connection-status'], expect.any(Object));
    expect(orgs.map((o) => [o.alias, o.kind, o.isDefault])).toEqual([
      ['prod', 'other', false],
      ['uat', 'sandbox', true],
      ['feature', 'scratch', false],
    ]);
    expect(orgs[0].isDevHub).toBe(true);
    expect(orgs[2].expirationDate).toBe('2027-01-01');
  });

  it('keeps what an earlier group said about an org that is listed again', async () => {
    execa.mockResolvedValue({
      stdout: JSON.stringify({
        result: {
          sandboxes: [entry('uat', { isSandbox: true, isDefaultUsername: true })],
          other: [{ username: 'uat@example.invalid' }],
        },
      }),
    });
    expect(await listOrgs()).toEqual([expect.objectContaining({ alias: 'uat', kind: 'sandbox', isDefault: true })]);
  });

  it('U182: returns no token, client id, org id or URL', async () => {
    execa.mockResolvedValue({ stdout: JSON.stringify(LIST) });
    const text = JSON.stringify(await listOrgs());
    expect(text).not.toMatch(/PLACEHOLDER|00D0|https:/);
  });

  it('U182: a failed lookup names the reason and never the raw output', async () => {
    const err = new Error('Command failed\nPLACEHOLDER-ACCESS-TOKEN');
    err.stdout = JSON.stringify({ status: 1, message: 'No orgs', data: 'PLACEHOLDER-ACCESS-TOKEN' });
    execa.mockRejectedValue(err);
    await expect(listOrgs()).rejects.toThrow('sf org list failed: No orgs');

    err.stdout = 'PLACEHOLDER-ACCESS-TOKEN not json';
    await expect(listOrgs()).rejects.toThrow(/^sf org list failed: no readable answer$/);

    execa.mockResolvedValue({ stdout: 'PLACEHOLDER-ACCESS-TOKEN not json' });
    await expect(listOrgs()).rejects.toThrow(/^sf org list failed: no readable answer$/);
  });
});
