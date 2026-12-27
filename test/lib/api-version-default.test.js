import { describe, it, expect, vi } from 'vitest';

describe('default API version guards', () => {
  it('finds its registry when the CWD is outside the package', async () => {
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue('/somewhere/else');
    vi.resetModules();
    try {
      const { registryMaxVersion } = await import('../../src/lib/api-version-default.js');
      expect(registryMaxVersion()).toBeGreaterThan(60);
    } finally {
      cwd.mockRestore();
    }
  });
});
