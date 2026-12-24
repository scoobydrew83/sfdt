import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { getOrgId, getOrgIdentity, isSandboxOrg, getOrgUsername, getOrgSession } from '../../src/lib/org-session.js';
import { CURRENT_API_VERSION } from '../helpers/current-api-version.js';
import { sfArgvProblem, sfCommandId, sfFixture, SF_STDERR_WARNING } from '../helpers/sf-flags.js';

const display = (result) => ({ stdout: JSON.stringify({ status: 0, result }) });

beforeEach(() => { vi.mocked(execa).mockReset(); });

describe('org-session accessors', () => {
  it('getOrgId returns the org ID from sf org display', async () => {
    vi.mocked(execa).mockResolvedValue(display({ id: '00D000000000001AAA', accessToken: 'x' }));
    await expect(getOrgId('prod')).resolves.toBe('00D000000000001AAA');
    expect(execa).toHaveBeenCalledWith('sf', ['org', 'display', '--target-org', 'prod', '--json']);
  });

  it('U151: getOrgIdentity returns the id and the username from ONE sf org display, and no token', async () => {
    vi.mocked(execa).mockResolvedValue(
      display({ id: '00D000000000001AAA', username: 'user@example.invalid', accessToken: 'x', instanceUrl: 'https://example.invalid' }),
    );
    await expect(getOrgIdentity('prod')).resolves.toEqual({ id: '00D000000000001AAA', username: 'user@example.invalid' });
    expect(execa).toHaveBeenCalledTimes(1);
    expect(execa).toHaveBeenCalledWith('sf', ['org', 'display', '--target-org', 'prod', '--json']);
  });

  it('U151: getOrgIdentity never throws — a failed lookup is null, a missing field is null', async () => {
    vi.mocked(execa).mockRejectedValue(Object.assign(new Error('boom'), { stdout: '{"message":"No authorization"}' }));
    await expect(getOrgIdentity('prod')).resolves.toBeNull();
    await expect(getOrgIdentity(undefined)).resolves.toBeNull();
    vi.mocked(execa).mockResolvedValue(display({ id: '00D000000000001AAA' }));
    await expect(getOrgIdentity('prod')).resolves.toEqual({ id: '00D000000000001AAA', username: null });
    vi.mocked(execa).mockResolvedValue(display({ username: 7, id: '' }));
    await expect(getOrgIdentity('prod')).resolves.toEqual({ id: null, username: null });
  });

  it('getOrgId never throws — a failed lookup is null', async () => {
    vi.mocked(execa).mockRejectedValue(Object.assign(new Error('boom'), { stdout: '{"message":"No authorization"}' }));
    await expect(getOrgId('prod')).resolves.toBeNull();
    vi.mocked(execa).mockResolvedValue(display({}));
    await expect(getOrgId('prod')).resolves.toBeNull();
    await expect(getOrgId(undefined)).resolves.toBeNull();
  });

  it('isSandboxOrg is true only when the org itself answers IsSandbox: true (#130; every case is in org-kind.test.js)', async () => {
    vi.mocked(execa).mockResolvedValue(display({ records: [{ IsSandbox: true }], totalSize: 1, done: true }));
    await expect(isSandboxOrg('asked-sandbox')).resolves.toBe(true);
    expect(vi.mocked(execa).mock.calls[0][1].slice(0, 2)).toEqual(['data', 'query']);
    // What `sf org display` returns never makes an org a sandbox: it has no such field.
    vi.mocked(execa).mockResolvedValue(display({ isSandbox: true }));
    await expect(isSandboxOrg('asked-display-shape')).resolves.toBe(false);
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

// Fixtures (test/fixtures/sf-2.161.16), Salesforce CLI 2.161.16, plugin-org 7.0.20:
// - org-display.json is TAKEN FROM THE SOURCE (lib/commands/org/display.js): `accessToken` is
//   always the fixed text of messages/secrets-redacted.md, never the token.
// - org-auth-show-access-token.json is TAKEN FROM THE SOURCE
//   (lib/commands/org/auth/show-access-token.js): with --json it returns { accessToken } and puts
//   its security warning in `warnings` (and on stderr).
// - org-auth-show-access-token-no-org.json is CAPTURED: `sf org auth show-access-token
//   --target-org no-such-org --json --no-prompt` (an alias with no sign-in; stack trace removed).
// No org was signed in to; the token, ids and URLs are placeholders.
describe('getOrgSession reads the token from sf org auth show-access-token', () => {
  const REDACTED = JSON.parse(sfFixture('org-display.json')).result.accessToken;

  const fakeSf = (tokenReply) => async (bin, args) => {
    const problem = sfArgvProblem(args);
    if (problem) throw Object.assign(new Error('Command failed'), { stdout: JSON.stringify({ status: 2, message: problem }), stderr: SF_STDERR_WARNING });
    const id = sfCommandId(args);
    if (id === 'org:display') return { stdout: sfFixture('org-display.json'), stderr: SF_STDERR_WARNING };
    if (id === 'org:auth:show-access-token') return tokenReply();
    throw new Error(`unexpected sf ${args.join(' ')}`);
  };
  const tokenOk = () => ({ stdout: sfFixture('org-auth-show-access-token.json'), stderr: SF_STDERR_WARNING });

  it('U140: events tail gets the real token, not the redaction text sf org display returns', async () => {
    vi.mocked(execa).mockImplementation(fakeSf(tokenOk));

    const s = await getOrgSession('dev');

    expect(REDACTED).toMatch(/^\[REDACTED\]/);
    expect(s.accessToken).toBe('<ACCESS_TOKEN>');
    expect(s.instanceUrl).toBe('https://example.my.salesforce.com');
    expect(s.apiVersion).toBe('68.0');
  });

  it('U140: asks for the token with --json and --no-prompt, flags the installed CLI accepts', async () => {
    vi.mocked(execa).mockImplementation(fakeSf(tokenOk));

    await getOrgSession('dev');

    const tokenCall = vi.mocked(execa).mock.calls.find(([, args]) => sfCommandId(args) === 'org:auth:show-access-token');
    expect(tokenCall[1]).toEqual(['org', 'auth', 'show-access-token', '--target-org', 'dev', '--json', '--no-prompt']);
    expect(sfArgvProblem(tokenCall[1])).toBeNull();
  });

  it('U162: refuses a redaction text as a token instead of sending it to the CometD handshake', async () => {
    vi.mocked(execa).mockImplementation(fakeSf(() => ({
      stdout: JSON.stringify({ status: 0, result: { accessToken: REDACTED }, warnings: [] }),
      stderr: SF_STDERR_WARNING,
    })));

    await expect(getOrgSession('dev')).rejects.toThrow(/No usable session for "dev"/);
  });

  it('U162: a token reply that is not JSON is an error, never a session', async () => {
    vi.mocked(execa).mockImplementation(fakeSf(() => ({ stdout: '', stderr: SF_STDERR_WARNING })));

    await expect(getOrgSession('dev')).rejects.toThrow(/No usable session for "dev"/);
  });

  it("U162: a failed token lookup surfaces sf's message and nothing of the reply", async () => {
    vi.mocked(execa).mockImplementation(fakeSf(() => {
      throw Object.assign(new Error('Command failed with exit code 2'), {
        stdout: sfFixture('org-auth-show-access-token-no-org.json'),
        stderr: SF_STDERR_WARNING,
        exitCode: 2,
      });
    }));

    await expect(getOrgSession('dev')).rejects.toThrow(/No authorization information found for no-such-org/);
  });
});
