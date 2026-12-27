import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/lib/preflight-run.js', () => ({ runPreflightChecks: vi.fn() }));
vi.mock('../../src/lib/log-writer.js', () => ({ writeRawLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../src/lib/script-json.js', async (importOriginal) => ({ ...(await importOriginal()), runScriptCaptured: vi.fn() }));

import { runPreflightChecks } from '../../src/lib/preflight-run.js';
import { runScriptCaptured } from '../../src/lib/script-json.js';
import { runScriptDeployJson } from '../../src/lib/deploy-json.js';

const JOB = '0Af000000000001AAA';
const config = { _projectRoot: '/project', defaultOrg: 'dev' };
const deploy = (options = {}, scriptEnv = {}) => runScriptDeployJson(config, options, scriptEnv);

beforeEach(() => {
  vi.clearAllMocks();
  for (const name of ['SFDT_DRY_RUN', 'SFDT_VALIDATION_JOB_ID', 'SFDT_DEPLOY_SOURCE_DIR', 'SFDT_TARGET_ORG']) vi.stubEnv(name, '');
  runPreflightChecks.mockResolvedValue({ passed: true, checks: [], output: '' });
  runScriptCaptured.mockResolvedValue({ exitCode: 0, raw: '', output: '', error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe('runScriptDeployJson', () => {
  it('reports a full deploy, not a quick one, for a source directory with a validation job id set', async () => {
    vi.stubEnv('SFDT_VALIDATION_JOB_ID', JOB);
    expect(await deploy()).toMatchObject({ operation: 'quick-deploy', jobId: JOB });
    expect(await deploy({ sourceDir: 'force-app' })).toMatchObject({ operation: 'deploy', jobId: null });
    vi.stubEnv('SFDT_DEPLOY_SOURCE_DIR', 'force-app');
    expect(await deploy()).toMatchObject({ operation: 'deploy', jobId: null });
  });

  it('checks the org the script deploys to, and no org when the script gets none', async () => {
    await deploy({ org: 'qa' }, { SFDT_TARGET_ORG: 'qa' });
    expect(runPreflightChecks.mock.calls[0][1].org).toBe('qa');
    await deploy();
    expect(runPreflightChecks.mock.calls[1][1].org).toBeUndefined();
  });

  it('passes every accepted spelling of a dry run to the script as "true"', async () => {
    vi.stubEnv('SFDT_DRY_RUN', '1');
    expect(await deploy()).toMatchObject({ operation: 'validate', validated: true, deployed: false });
    expect(runScriptCaptured.mock.calls[0][2].env.SFDT_DRY_RUN).toBe('true');
  });

  it('does not say "not deployed" when the script failed, since it can fail after the deployment', async () => {
    runScriptCaptured.mockResolvedValue({ exitCode: 1, raw: '', output: 'archiving failed', error: null });
    const err = await deploy().catch((e) => e);
    expect(err.data).toMatchObject({ validated: null, deployed: null });
  });
});
