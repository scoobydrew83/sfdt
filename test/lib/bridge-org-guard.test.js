/**
 * The check a bridge runner makes before it changes an org: is the org behind
 * its target alias the org that is open in the browser?
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/lib/org-session.js', () => ({
  getOrgIdentity: vi.fn(async () => ({ id: '00D000000000009AAA', username: 'someone@example.invalid' })),
}));

import * as contract from '@sfdt/flow-core/bridge-contract';
import { getOrgIdentity } from '../../src/lib/org-session.js';
import { isOrgId, sameOrgId, verifyBrowserOrg } from '../../src/lib/bridge/org-guard.js';

const BROWSER = '00D000000000001AAA';
const OTHER = '00D000000000002AAA';
const USERNAME = 'user@example.invalid';
const org = (id, username = USERNAME) => ({ id, username });

describe('bridge org guard', () => {
  it('U151: passes when the target alias resolves to the browser org, and hands back the username it resolved', async () => {
    const resolveOrg = vi.fn(async () => org(BROWSER));
    expect(await verifyBrowserOrg({ targetOrg: 'uat', browserOrgId: BROWSER, resolveOrg })).toEqual({
      ok: true,
      username: USERNAME,
    });
    expect(resolveOrg).toHaveBeenCalledTimes(1);
    expect(resolveOrg).toHaveBeenCalledWith('uat');
  });

  it('U151: passes across the 15- and 18-character forms of one id', async () => {
    const resolveOrg = async () => org(BROWSER);
    expect(
      await verifyBrowserOrg({ targetOrg: 'uat', browserOrgId: BROWSER.slice(0, 15), resolveOrg }),
    ).toEqual({ ok: true, username: USERNAME });
  });

  it('U151: ORG_MISMATCH names the alias and both orgs, and says nothing happened', async () => {
    const res = await verifyBrowserOrg({
      targetOrg: 'prod',
      browserOrgId: BROWSER,
      action: 'deployed',
      resolveOrg: async () => org(OTHER),
    });
    expect(res).toMatchObject({ ok: false, code: 'ORG_MISMATCH' });
    expect(res.username).toBeUndefined();
    expect(res.error).toContain('"prod"');
    expect(res.error).toContain(BROWSER.slice(0, 15));
    expect(res.error).toContain(OTHER.slice(0, 15));
    expect(res.error).toContain('Nothing was deployed');
    expect(res.error).not.toContain(USERNAME);
  });

  it('U151: ORG_UNVERIFIED when the target org id is missing, malformed or the lookup throws', async () => {
    for (const resolveOrg of [
      async () => null,
      async () => org(null),
      async () => org(''),
      async () => org('prod'),
      async () => ({}),
      async () => {
        throw new Error('no auth');
      },
    ]) {
      const res = await verifyBrowserOrg({ targetOrg: 'prod', browserOrgId: BROWSER, resolveOrg });
      expect(res).toMatchObject({ ok: false, code: 'ORG_UNVERIFIED' });
      expect(res.error).toContain('sf org display --target-org prod');
    }
  });

  it('U151: ORG_UNVERIFIED when the org matches but no usable username came with it', async () => {
    for (const username of [undefined, null, '', 7, '-o', '--target-org', 'two words', 'tab\tbed', 'line\nbreak']) {
      const res = await verifyBrowserOrg({
        targetOrg: 'prod',
        browserOrgId: BROWSER,
        action: 'deployed',
        resolveOrg: async () => ({ id: BROWSER, username }),
      });
      expect(res, String(username)).toMatchObject({ ok: false, code: 'ORG_UNVERIFIED' });
      expect(res.error).toContain('Nothing was deployed');
    }
  });

  it('U151: takes the usernames Salesforce allows', async () => {
    for (const username of ['user@example.invalid', 'first.last+sandbox@example.invalid.uat', 'test-abc123@example.invalid']) {
      const res = await verifyBrowserOrg({
        targetOrg: 'prod',
        browserOrgId: BROWSER,
        resolveOrg: async () => ({ id: BROWSER, username }),
      });
      expect(res).toEqual({ ok: true, username });
    }
  });

  it('U151: REQUEST_INVALID without a browser org id, before the target org is looked up', async () => {
    const resolveOrg = vi.fn(async () => org(BROWSER));
    for (const browserOrgId of [undefined, null, '', 'prod', '001000000000001AAA', 7, {}]) {
      const res = await verifyBrowserOrg({ targetOrg: 'prod', browserOrgId, resolveOrg });
      expect(res).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    }
    expect(resolveOrg).not.toHaveBeenCalled();
  });

  it('U151: reads the target org through org-session (one sf org display) by default', async () => {
    const res = await verifyBrowserOrg({ targetOrg: 'prod', browserOrgId: BROWSER });
    expect(getOrgIdentity).toHaveBeenCalledTimes(1);
    expect(getOrgIdentity).toHaveBeenCalledWith('prod');
    expect(res.code).toBe('ORG_MISMATCH');
  });

  it('U151: two unreadable ids are never "the same org"', () => {
    expect(sameOrgId(undefined, undefined)).toBe(false);
    expect(sameOrgId('', '')).toBe(false);
    expect(sameOrgId(BROWSER, BROWSER)).toBe(true);
    expect(sameOrgId(BROWSER, OTHER)).toBe(false);
    expect(isOrgId(BROWSER)).toBe(true);
    expect(isOrgId('00D00000000001')).toBe(false);
  });

  it('accepts and rejects the same org ids as the bridge contract', () => {
    const samples = ['00D000000000001', BROWSER, '00D0000000000', '00D0000000000012', '00D00000000000123', '001000000000001AAA', '', null];
    for (const v of samples) expect(isOrgId(v), String(v)).toBe(contract.isValidOrgId(v));
    for (const a of samples) for (const b of samples) expect(sameOrgId(a, b)).toBe(contract.sameOrgId(a, b));
  });
});
