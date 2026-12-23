import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf-8'));
import { Command } from 'commander';

vi.mock('../../src/lib/output.js', () => ({
  print: {
    header: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    step: vi.fn(),
  },
  createSpinner: vi.fn(() => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn().mockReturnThis(),
    fail: vi.fn().mockReturnThis(),
    stop: vi.fn().mockReturnThis(),
  })),
}));

vi.mock('execa', () => ({
  execa: vi.fn(),
}));

vi.mock('inquirer', () => ({
  default: { prompt: vi.fn() },
}));

vi.mock('../../src/lib/update-checker.js', async (importActual) => ({
  // Keep the real (pure) isUpdateAvailable; only stub the network call.
  ...(await importActual()),
  fetchLatestVersion: vi.fn(),
}));

vi.mock('../../src/lib/install-route.js', async (importActual) => ({
  ...(await importActual()),
  // The machine running the tests must not decide the route.
  detectInstallRoute: vi.fn(() => 'npm-global'),
}));

import { print } from '../../src/lib/output.js';
import { execa } from 'execa';
import inquirer from 'inquirer';
import { fetchLatestVersion } from '../../src/lib/update-checker.js';
import { registerUpdateCommand } from '../../src/commands/update.js';
import { detectInstallRoute } from '../../src/lib/install-route.js';

const CURRENT_VERSION = pkg.version;
const LATEST_VERSION = `${parseInt(pkg.version.split('.')[0]) + 1}.0.0`;

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerUpdateCommand(program);
  return program;
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  fetchLatestVersion.mockResolvedValue(LATEST_VERSION);
  detectInstallRoute.mockReturnValue('npm-global');
});

describe('update command', () => {
  it('fetches latest version from npm registry', async () => {
    inquirer.prompt.mockResolvedValue({ confirm: false });

    await createProgram().parseAsync(['node', 'sfdt', 'update']);

    expect(fetchLatestVersion).toHaveBeenCalledOnce();
  });

  it('shows current and latest version then prompts for confirmation', async () => {
    inquirer.prompt.mockResolvedValue({ confirm: true });
    execa.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'update']);

    expect(inquirer.prompt).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ name: 'confirm', type: 'confirm' }),
      ]),
    );
  });

  it('runs npm install -g when confirmed', async () => {
    inquirer.prompt.mockResolvedValue({ confirm: true });
    execa.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'update']);

    expect(execa).toHaveBeenCalledWith(
      'npm',
      ['install', '--global', '@sfdt/cli@latest'],
      expect.objectContaining({ stdio: 'inherit' }),
    );
    expect(print.success).toHaveBeenCalled();
  });

  it('skips prompt and installs directly with --force', async () => {
    execa.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'update', '--force']);

    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(execa).toHaveBeenCalledWith(
      'npm',
      ['install', '--global', '@sfdt/cli@latest'],
      expect.objectContaining({ stdio: 'inherit' }),
    );
  });

  it('prints up-to-date message and skips install when already on latest', async () => {
    fetchLatestVersion.mockResolvedValue(CURRENT_VERSION);

    await createProgram().parseAsync(['node', 'sfdt', 'update']);

    expect(execa).not.toHaveBeenCalled();
    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('up to date'));
  });

  it('does not offer a downgrade when the installed version is ahead of npm', async () => {
    // Local/pre-release build ahead of the published version.
    fetchLatestVersion.mockResolvedValue('0.0.1');

    await createProgram().parseAsync(['node', 'sfdt', 'update']);

    expect(execa).not.toHaveBeenCalled();
    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('up to date'));
  });

  it('aborts without installing when user declines confirmation', async () => {
    inquirer.prompt.mockResolvedValue({ confirm: false });

    await createProgram().parseAsync(['node', 'sfdt', 'update']);

    expect(execa).not.toHaveBeenCalled();
    expect(print.info).toHaveBeenCalledWith(expect.stringContaining('Cancelled'));
  });

  it('handles npm registry fetch failure gracefully', async () => {
    fetchLatestVersion.mockRejectedValue(new Error('ENOTFOUND'));

    await createProgram().parseAsync(['node', 'sfdt', 'update']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('ENOTFOUND'));
    expect(process.exitCode).toBe(1);
  });

  it('handles npm install failure gracefully', async () => {
    inquirer.prompt.mockResolvedValue({ confirm: true });
    execa.mockRejectedValue(new Error('npm ERR! permission denied'));

    await createProgram().parseAsync(['node', 'sfdt', 'update']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('permission denied'));
    expect(process.exitCode).toBe(1);
  });

  it('U188: as the sf plugin, prints sf plugins update and never runs a global npm install', async () => {
    detectInstallRoute.mockReturnValue('sf-plugin');

    await createProgram().parseAsync(['node', 'sfdt', 'update', '--force']);

    expect(execa).not.toHaveBeenCalled();
    const said = print.info.mock.calls.map((c) => c[0]).join('\n');
    expect(said).toContain('sf plugins update');
    expect(process.exitCode).toBeUndefined();
  });

  it('U188: in the Docker image, prints the new image tag and never runs a global npm install', async () => {
    detectInstallRoute.mockReturnValue('docker');

    await createProgram().parseAsync(['node', 'sfdt', 'update', '--force']);

    expect(execa).not.toHaveBeenCalled();
    const said = print.info.mock.calls.map((c) => c[0]).join('\n');
    expect(said).toContain(`ghcr.io/scoobydrew83/sfdt:${LATEST_VERSION}`);
  });
});
