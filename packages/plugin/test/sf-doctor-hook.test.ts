import { existsSync, readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const execaMock = vi.fn();
vi.mock('execa', () => ({ execa: (...args: unknown[]) => execaMock(...args) }));

// `sfdt doctor --core --json`, captured from the CLI in an empty directory (no project, no org).
const DOCTOR_CORE = readFileSync(new URL('./fixtures/sfdt-doctor-core.json', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  name: string;
  oclif: { hooks?: Record<string, string> };
};

const FAKE_BIN = '/fake/node_modules/@sfdt/cli/bin/sfdt.js';

function fakeDoctor() {
  return {
    statuses: [] as Array<{ testName: string; status: string }>,
    data: [] as Array<[string, unknown]>,
    suggestions: [] as string[],
    addDiagnosticStatus(s: { testName: string; status: string }) {
      this.statuses.push(s);
    },
    addPluginData(name: string, d: unknown) {
      this.data.push([name, d]);
    },
    addSuggestion(s: string) {
      this.suggestions.push(s);
    },
  };
}

describe('sf doctor hook', () => {
  beforeEach(() => {
    execaMock.mockReset();
    process.env.SFDT_CLI_ENTRYPOINT = FAKE_BIN;
  });

  it('G13: package.json declares the sf-doctor-<plugin> hook that sf doctor fires', () => {
    expect(pkg.name).toBe('@sfdt/plugin');
    expect(pkg.oclif.hooks).toEqual({ 'sf-doctor-@sfdt/plugin': './dist/hooks/sf-doctor' });
    expect(existsSync(new URL('../src/hooks/sf-doctor.ts', import.meta.url))).toBe(true);
  });

  it('G13: runs the bundled sfdt doctor --core --json and reports every check to sf doctor', async () => {
    execaMock.mockResolvedValue({ exitCode: 0, stdout: DOCTOR_CORE, stderr: '' });
    const { default: hook } = await import('../src/hooks/sf-doctor');
    const doctor = fakeDoctor();
    const log = vi.fn();

    await hook.call({ log }, { doctor });

    const [cmd, args, opts] = execaMock.mock.calls[0] as [string, string[], Record<string, unknown>];
    expect(cmd).toBe('node');
    expect(args).toEqual([FAKE_BIN, 'doctor', '--core', '--json']);
    expect(opts.reject).toBe(false);
    expect((opts.env as Record<string, string>).SFDT_NON_INTERACTIVE).toBe('true');

    expect(doctor.statuses).toHaveLength(10);
    expect(doctor.statuses).toContainEqual({ testName: 'sfdt: sf CLI', status: 'pass' });
    expect(doctor.statuses).toContainEqual({ testName: 'sfdt: config', status: 'warn' });
    expect(doctor.suggestions).toContainEqual(expect.stringContaining('run `sfdt init`'));
    expect(doctor.data).toEqual([['@sfdt/plugin', expect.objectContaining({ command: 'sfdt doctor --core --json', ok: true })]]);
  });

  it('G13: a failed check is a fail status with its fix as a suggestion', async () => {
    const env = JSON.parse(DOCTOR_CORE);
    env.result.ok = false;
    env.result.results[0] = { name: 'sf CLI', status: 'fail', detail: 'Not found on PATH.', group: 'core' };
    execaMock.mockResolvedValue({ exitCode: 1, stdout: JSON.stringify(env), stderr: '' });
    const { default: hook } = await import('../src/hooks/sf-doctor');
    const doctor = fakeDoctor();

    await hook.call({}, { doctor });

    expect(doctor.statuses).toContainEqual({ testName: 'sfdt: sf CLI', status: 'fail' });
    expect(doctor.suggestions).toContainEqual('sfdt: sf CLI — Not found on PATH.');
  });

  it('G13: a CLI that prints no envelope is one unknown status and a suggestion; the hook never throws', async () => {
    execaMock.mockResolvedValue({ exitCode: 1, stdout: '', stderr: "error: unknown option '--core'" });
    const { default: hook } = await import('../src/hooks/sf-doctor');
    const doctor = fakeDoctor();

    await hook.call({}, { doctor });
    expect(doctor.statuses).toEqual([{ testName: 'sfdt: doctor', status: 'unknown' }]);
    expect(doctor.suggestions[0]).toContain("unknown option '--core'");

    execaMock.mockRejectedValue(new Error('spawn node ENOENT'));
    const again = fakeDoctor();
    await expect(hook.call({}, { doctor: again })).resolves.toBeUndefined();
    expect(again.statuses).toEqual([{ testName: 'sfdt: doctor', status: 'unknown' }]);
  });
});
