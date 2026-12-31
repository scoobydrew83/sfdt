import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('inquirer', () => ({ default: { prompt: vi.fn() } }));
vi.mock('../../src/lib/script-runner.js', () => ({ runScript: vi.fn() }));
vi.mock('../../src/lib/exec.js', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/org-list.js', () => ({ listOrgs: vi.fn() }));
vi.mock('../../src/lib/run-history.js', () => ({ recordRun: vi.fn() }));
vi.mock('../../src/lib/non-interactive.js', () => ({ isNonInteractive: vi.fn() }));

import inquirer from 'inquirer';
import { runScript } from '../../src/lib/script-runner.js';
import { listOrgs } from '../../src/lib/org-list.js';
import { recordRun } from '../../src/lib/run-history.js';
import { isNonInteractive } from '../../src/lib/non-interactive.js';
import { runSmoke } from '../../src/lib/smoke.js';

const WHOLE_ORG_FAILED = '{"status":100,"result":{"summary":{"outcome":"Failed","passing":3,"failing":1}}}';

describe('sfdt smoke at a terminal', () => {
  let log;

  beforeEach(() => {
    vi.resetAllMocks();
    delete process.env.SFDT_SMOKE_TESTS;
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    listOrgs.mockResolvedValue([{ alias: 'uat' }, { alias: null }]);
  });

  afterEach(() => {
    log.mockRestore();
  });

  const printed = () => log.mock.calls.map((c) => String(c[0])).join('\n');

  it('V04: with no org it lists the known aliases and asks for one', async () => {
    isNonInteractive.mockReturnValue(false);
    inquirer.prompt.mockResolvedValueOnce({ alias: ' uat ' });
    runScript.mockResolvedValue({ stdout: '{"status":0,"result":{"summary":{"outcome":"Passed"},"tests":[{"Outcome":"Pass","FullName":"A_Test.works"}]}}' });

    const smoke = await runSmoke({ _projectRoot: '/project', smokeTests: { testClasses: ['A_Test'] } }, {});

    expect(printed()).toContain('uat');
    expect(runScript.mock.calls[0][2].env).toMatchObject({ SFDT_TARGET_ORG: 'uat', SFDT_TEST_CLASSES: 'A_Test' });
    expect(smoke.status).toBe('passed');
  });

  it('V04: with no org and nobody to ask it stops before anything runs', async () => {
    isNonInteractive.mockReturnValue(true);

    await expect(runSmoke({ _projectRoot: '/project', smokeTests: { testClasses: ['A_Test'] } }, {})).rejects.toThrow(/No target org specified/);

    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(runScript).not.toHaveBeenCalled();
  });

  it('V04: an empty answer to the org question aborts', async () => {
    isNonInteractive.mockReturnValue(false);
    inquirer.prompt.mockResolvedValueOnce({ alias: '' });

    await expect(runSmoke({ _projectRoot: '/project' }, {})).rejects.toThrow(/No target org specified/);
    expect(runScript).not.toHaveBeenCalled();
  });

  it('V04: with no smoke classes it offers RunLocalTests, runs it through the test engine and records the outcome sf reported with exit code 100', async () => {
    isNonInteractive.mockReturnValue(false);
    inquirer.prompt.mockResolvedValueOnce({ run: true });
    runScript.mockRejectedValue(Object.assign(new Error('Script exited with code 100'), { exitCode: 100, stdout: `summary\n${WHOLE_ORG_FAILED}\n` }));

    const smoke = await runSmoke({ _projectRoot: '/project', defaultOrg: 'dev' }, {});

    expect(runScript).toHaveBeenCalledWith('core/enhanced-test-runner.sh', expect.any(Object), expect.any(Object));
    expect(runScript.mock.calls[0][2].env).toMatchObject({ SFDT_TEST_LEVEL: 'RunLocalTests', SFDT_TARGET_ORG: 'dev', SFDT_NON_INTERACTIVE: 'true' });
    expect(printed()).toContain('[FAIL] RunLocalTests - outcome: Failed, 3 passed, 1 failed');
    expect(smoke.status).toBe('failed');
    expect(recordRun).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ type: 'smoke', status: 'fail', exitCode: 1 }));
  });

  it('U039: declining the RunLocalTests fallback is SKIPPED, not passed', async () => {
    isNonInteractive.mockReturnValue(false);
    inquirer.prompt.mockResolvedValueOnce({ run: false });

    const smoke = await runSmoke({ _projectRoot: '/project', defaultOrg: 'dev' }, {});

    expect(runScript).not.toHaveBeenCalled();
    expect(smoke.status).toBe('skipped');
    expect(printed()).toContain('SMOKE TESTS: SKIPPED');
    expect(recordRun).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ status: 'skipped', exitCode: 0 }));
  });

  it('V04: a test engine that could not start is an error, not a failed test', async () => {
    isNonInteractive.mockReturnValue(true);
    runScript.mockRejectedValue(new Error('spawn bash ENOENT'));

    await expect(runSmoke({ _projectRoot: '/project', defaultOrg: 'dev', smokeTests: { testClasses: ['A_Test'] } }, {})).rejects.toThrow(/ENOENT/);
  });
});
