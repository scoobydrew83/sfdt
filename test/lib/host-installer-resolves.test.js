/**
 * Regression guard for host/installers/install-host.js, which
 * src/lib/native-host.js loads only when `sfdt extension install-host` runs.
 *
 * If the file were renamed, moved, or left out of the published tarball's
 * `files` array, that command would fail on a fresh global install, and the
 * unit tests would not catch it because they mock the module. This test
 * deliberately does NOT mock.
 *
 * It goes away together with host/ (test/lib/native-host-absent.test.js covers
 * the CLI without it).
 */

import { describe, it, expect } from 'vitest';
import { installNativeHost } from '../../src/lib/native-host.js';

describe('host/installers/install-host.js, while host/ ships', () => {
  it('V22: is reached through src/lib/native-host.js', async () => {
    // The installer's own answer to a missing id: nothing is written.
    expect(await installNativeHost({})).toEqual({ ok: false, error: 'extensionId is required' });
  });

  it('is included in @sfdt/cli published files', async () => {
    const { default: rootPkg } = await import('../../package.json', {
      with: { type: 'json' },
    });
    expect(rootPkg.files).toEqual(
      expect.arrayContaining(['host/installers/', 'host/manifests/', 'host/src/', 'host/package.json']),
    );
  });
});
