import { it, expect, vi } from 'vitest';

vi.mock('../../src/lib/script-json.js', async (original) => ({ ...(await original()), runScriptCaptured: vi.fn() }));

import { runScriptCaptured } from '../../src/lib/script-json.js';
import { runPreflightJson } from '../../src/lib/preflight-run.js';

it('a script that succeeds without one readable check is not a pass', async () => {
  runScriptCaptured.mockResolvedValue({ exitCode: 0, raw: 'something else', output: 'something else' });
  await expect(runPreflightJson({ _projectRoot: '/project' })).rejects.toMatchObject({
    message: expect.stringContaining('could not be read'),
    data: { passed: false },
  });
});
