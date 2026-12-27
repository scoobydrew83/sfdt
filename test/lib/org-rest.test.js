import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { orgRest } from '../../src/lib/org-rest.js';

beforeEach(() => vi.resetAllMocks());

describe('orgRest', () => {
  it('U139: passes request headers to sf api request rest as --header key:value', async () => {
    execa.mockResolvedValueOnce({ stdout: '' });
    await orgRest('dev', '/services/data/v68.0/sobjects/Lead/00Q000000000001AAA', {
      method: 'PATCH',
      body: { Status: 'Open' },
      headers: { 'Sforce-Auto-Assign': 'FALSE' },
    });
    const args = execa.mock.calls[0][1];
    expect(args).toEqual(expect.arrayContaining(['--header', 'Sforce-Auto-Assign:FALSE']));
    expect(args.indexOf('--header')).toBe(args.indexOf('Sforce-Auto-Assign:FALSE') - 1);
  });

  it('turns color off, which sf uses here even without a terminal', async () => {
    execa.mockResolvedValueOnce({ stdout: '{}' });
    await orgRest('dev', '/services/data');
    expect(execa.mock.calls[0][2].env).toMatchObject({ NO_COLOR: '1', FORCE_COLOR: '0' });
  });

  it('sends no --header when none are given', async () => {
    execa.mockResolvedValueOnce({ stdout: '{}' });
    await orgRest('dev', '/services/data');
    expect(execa.mock.calls[0][1]).not.toContain('--header');
  });
});
