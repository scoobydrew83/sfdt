import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { orgTracksSource, isNotTrackedError } from '../../src/lib/source-tracking.js';

const row = (alias, over = {}) => ({ alias, username: `${alias}@example.invalid`, accessToken: 'PLACEHOLDER-ACCESS-TOKEN', ...over });
const listed = (result) => execa.mockResolvedValue({ stdout: JSON.stringify({ status: 0, result, warnings: [] }) });

beforeEach(() => vi.resetAllMocks());

describe('orgTracksSource', () => {
  it('U024: reads tracksSource of the named org from sf org list, by alias or by username, without connecting to any org', async () => {
    listed({
      scratchOrgs: [row('tracked', { tracksSource: true }), row('untracked', { tracksSource: false })],
      nonScratchOrgs: [row('prod', { tracksSource: false })],
    });

    expect(await orgTracksSource('tracked')).toBe(true);
    expect(await orgTracksSource('untracked')).toBe(false);
    expect(await orgTracksSource('prod@example.invalid')).toBe(false);
    expect(execa).toHaveBeenCalledWith('sf', ['org', 'list', '--json', '--skip-connection-status'], expect.any(Object));
  });

  it('U024: an org listed in several groups keeps the answer of the group that has one', async () => {
    listed({ other: [row('uat')], sandboxes: [row('uat', { tracksSource: true })], nonScratchOrgs: [row('uat')] });
    expect(await orgTracksSource('uat')).toBe(true);
  });

  it('U024: is unknown when the org has no tracksSource, is not listed, or sf org list fails', async () => {
    listed({ nonScratchOrgs: [row('jwt')] });
    expect(await orgTracksSource('jwt')).toBeNull();
    expect(await orgTracksSource('elsewhere')).toBeNull();

    execa.mockRejectedValue(Object.assign(new Error('boom'), { stdout: '' }));
    expect(await orgTracksSource('jwt')).toBeNull();
  });
});

describe('isNotTrackedError', () => {
  it('U024: knows the error names of the preview and of a retrieve on an org without source tracking, and no other', () => {
    expect(isNotTrackedError('NonSourceTrackedOrgError')).toBe(true);
    expect(isNotTrackedError('noSourceTracking')).toBe(true);
    expect(isNotTrackedError('NamedOrgNotFoundError')).toBe(false);
    expect(isNotTrackedError(undefined)).toBe(false);
  });
});
