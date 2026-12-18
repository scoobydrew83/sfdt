import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { getOrgId, isSandboxOrg, getOrgUsername, getOrgSession } from '../../src/lib/org-session.js';
import { CURRENT_API_VERSION } from '../helpers/current-api-version.js';

const display = (result) => ({ stdout: JSON.stringify({ status: 0, result }) });

beforeEach(() => { vi.mocked(execa).mockReset(); });

describe('org-session accessors', () => {
  it('getOrgId returns the org ID from sf org display', async () => {
    vi.mocked(execa).mockResolvedValue(display({ id: '00D000000000001AAA', accessToken: 'x' }));
    await expect(getOrgId('prod')).resolves.toBe('00D000000000001AAA');
    expect(execa).toHaveBeenCalledWith('sf', ['org', 'display', '--target-org', 'prod', '--json']);
  });

  it('getOrgId never throws — a failed lookup is null', async () => {
    vi.mocked(execa).mockRejectedValue(Object.assign(new Error('boom'), { stdout: '{"message":"No authorization"}' }));
    await expect(getOrgId('prod')).resolves.toBeNull();
    vi.mocked(execa).mockResolvedValue(display({}));
    await expect(getOrgId('prod')).resolves.toBeNull();
    await expect(getOrgId(undefined)).resolves.toBeNull();
  });

  it('isSandboxOrg is true only for isSandbox: true', async () => {
    vi.mocked(execa).mockResolvedValue(display({ isSandbox: true }));
    await expect(isSandboxOrg('dev')).resolves.toBe(true);
    vi.mocked(execa).mockResolvedValue(display({}));
    await expect(isSandboxOrg('dev')).resolves.toBe(false);
  });

  it("getOrgUsername surfaces sf's structured error message", async () => {
    const execaErr = Object.assign(new Error('execa noise'), { stdout: '{"message":"No authorization found for dev"}' });
    vi.mocked(execa).mockRejectedValue(execaErr);
    let thrown;
    try {
      await getOrgUsername('dev');
    } catch (err) {
      thrown = err;
    }
    expect(thrown?.message).toBe('No authorization found for dev');
  });
});

// `sf org display --json` (plugin-org in sf 2.161.16) copies `apiVersion` from
// the auth file's `instanceApiVersion`, which is unset until the CLI has asked
// the org for it, so the key can be missing from the result.
describe('getOrgSession API version', () => {
  const session = (over) => display({ accessToken: '<ACCESS_TOKEN>', instanceUrl: 'https://example.my.salesforce.com/', ...over });

  it("U141: CometD uses the org's reported version when sf has one", async () => {
    vi.mocked(execa).mockResolvedValue(session({ apiVersion: '68.0' }));
    await expect(getOrgSession('dev')).resolves.toMatchObject({ apiVersion: '68.0', instanceUrl: 'https://example.my.salesforce.com' });
  });

  it('U141: CometD falls back to the api-version registry value, not 62.0, when sf reports no version', async () => {
    vi.mocked(execa).mockResolvedValue(session({}));
    const s = await getOrgSession('dev');
    expect(s.apiVersion).toBe(CURRENT_API_VERSION);
  });

  it('U163: the MCP events tools get the registry value, not 62.0, when sf reports a blank version', async () => {
    vi.mocked(execa).mockResolvedValue(session({ apiVersion: '  ' }));
    const s = await getOrgSession('dev');
    expect(s.apiVersion).toBe(CURRENT_API_VERSION);
  });
});
