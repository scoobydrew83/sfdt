import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/script-runner.js', () => ({ runScript: vi.fn() }));
vi.mock('../../src/lib/output.js', () => ({
  print: { header: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), step: vi.fn() },
}));
vi.mock('../../src/lib/log-writer.js', () => ({ writeRawLog: vi.fn().mockResolvedValue({}) }));
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/smart-deploy.js', async (orig) => ({ ...(await orig()), prepareSmartDeploy: vi.fn() }));
vi.mock('../../src/lib/org-facts.js', () => ({ isProductionOrg: vi.fn().mockResolvedValue(false) }));
vi.mock('../../src/lib/pr-comment.js', () => ({ postHostComment: vi.fn() }));
vi.mock('../../src/lib/pr-summary.js', async (orig) => ({ ...(await orig()), saveSummarySnapshot: vi.fn() }));

import { execa } from 'execa';
import { loadConfig } from '../../src/lib/config.js';
import { prepareSmartDeploy } from '../../src/lib/smart-deploy.js';
import { isProductionOrg } from '../../src/lib/org-facts.js';
import { postHostComment } from '../../src/lib/pr-comment.js';
import { saveSummarySnapshot } from '../../src/lib/pr-summary.js';
import { registerDeployCommand } from '../../src/commands/deploy.js';

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'uat', features: {} });
  isProductionOrg.mockResolvedValue(false);
  prepareSmartDeploy.mockResolvedValue({
    addCount: 3, delCount: 1, removed: [], unknown: [], tests: ['InvoiceServiceTest'],
    testLevel: 'RunSpecifiedTests', testReason: 'changed classes', manifestPath: '/tmp/m/package.xml',
  });
  postHostComment.mockResolvedValue({ ok: true, host: 'gitlab', action: 'updated' });
});

describe('deploy --smart --pr-comment', () => {
  it('U057: saves the validation summary and updates the one sticky deploy comment', async () => {
    execa.mockResolvedValue({ stdout: '' });
    const program = new Command();
    program.exitOverride();
    registerDeployCommand(program);
    await program.parseAsync([
      'node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--dry-run', '--org', 'uat', '--delta-base', 'origin/main', '--pr-comment',
    ]);
    expect(saveSummarySnapshot).toHaveBeenCalledWith(
      expect.any(Object),
      'deploy',
      expect.objectContaining({ validation: true, ok: true, org: 'uat', addCount: 3, delCount: 1, tests: ['InvoiceServiceTest'] }),
    );
    const [body, opts] = postHostComment.mock.calls[0];
    expect(body).toMatch(/^### SFDT Smart Validation: passed/m);
    expect(opts).toMatchObject({ cwd: '/project', stickyKey: 'deploy' });
  });
});
