import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(),
}));

vi.mock('open', () => ({
  default: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../src/lib/gui-server/index.js', () => ({
  startGuiServer: vi.fn(),
}));

vi.mock('../../src/lib/output.js', () => ({
  print: {
    header: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    step: vi.fn(),
  },
  printSplash: vi.fn(),
  formatSplash: vi.fn(() => 'sfdt'),
}));

import { loadConfig } from '../../src/lib/config.js';
import { startGuiServer } from '../../src/lib/gui-server/index.js';
import { print } from '../../src/lib/output.js';
import { registerUiCommand } from '../../src/commands/ui.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerUiCommand(program);
  return program;
}

const mockServer = {
  launchToken: 'test-launch-token',
  close: vi.fn((cb) => cb && cb()),
};

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;

  loadConfig.mockResolvedValue({
    _projectRoot: '/project',
    defaultOrg: 'dev',
    features: {},
  });

  startGuiServer.mockResolvedValue(mockServer);
});

describe('ui command', () => {
  it('starts the GUI server on the default port', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'ui', '--no-open']);

    expect(startGuiServer).toHaveBeenCalledWith(
      7654,
      expect.any(Object),
      expect.any(String),
    );
    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('localhost:7654'));
  });

  it('prints the launch URL with the auth token so it is copy-pasteable', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'ui', '--no-open']);

    expect(print.success).toHaveBeenCalledWith(
      expect.stringContaining('localhost:7654?token=test-launch-token'),
    );
  });

  it('starts the GUI server on a custom port with --port', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'ui', '--port', '9000', '--no-open']);

    expect(startGuiServer).toHaveBeenCalledWith(9000, expect.any(Object), expect.any(String));
    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('localhost:9000'));
  });

  it('falls back gracefully when config cannot be loaded', async () => {
    loadConfig.mockRejectedValue(new Error('No project found'));

    await createProgram().parseAsync(['node', 'sfdt', 'ui', '--no-open']);

    expect(startGuiServer).toHaveBeenCalledWith(
      7654,
      expect.objectContaining({ _projectRoot: expect.any(String) }),
      expect.any(String),
    );
  });

  it('sets exitCode 1 when port is already in use', async () => {
    const addrInUse = new Error('address in use');
    addrInUse.code = 'EADDRINUSE';
    startGuiServer.mockRejectedValue(addrInUse);

    await createProgram().parseAsync(['node', 'sfdt', 'ui', '--no-open']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('already in use'));
    expect(process.exitCode).toBe(1);
  });

  it('sets exitCode 1 when server fails to start for other reasons', async () => {
    startGuiServer.mockRejectedValue(new Error('EACCES'));

    await createProgram().parseAsync(['node', 'sfdt', 'ui', '--no-open']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Failed to start server'));
    expect(process.exitCode).toBe(1);
  });

  it('opens the browser by default when --no-open is not passed', async () => {
    const { default: open } = await import('open');

    await createProgram().parseAsync(['node', 'sfdt', 'ui']);

    expect(open).toHaveBeenCalledTimes(1);
    const url = open.mock.calls[0][0];
    expect(url).toMatch(/^file:\/\/\/.*sfdt-launch-[0-9a-f]+\.html$/);
    expect(() => new URL(url)).not.toThrow();
    expect(new URL(url).protocol).toBe('file:');
  });

  it('never passes the launch token to open() as an argv element', async () => {
    const { default: open } = await import('open');

    await createProgram().parseAsync(['node', 'sfdt', 'ui']);

    expect(open).toHaveBeenCalled();
    expect(open.mock.calls[0][0]).not.toContain('test-launch-token');
    expect(open.mock.calls[0][0]).not.toContain('token=');
  });

  it('writes the redirect stub 0600, carrying the tokened URL', async () => {
    const fsExtra = (await import('fs-extra')).default;
    const { default: open } = await import('open');
    const writeSpy = vi.spyOn(fsExtra, 'writeFile').mockResolvedValue(undefined);
    vi.spyOn(fsExtra, 'remove').mockResolvedValue(undefined);

    await createProgram().parseAsync(['node', 'sfdt', 'ui']);

    expect(writeSpy).toHaveBeenCalled();
    const [stubPath, html, opts] = writeSpy.mock.calls[0];
    expect(opts).toEqual({ mode: 0o600 });
    expect(html).toContain('http://localhost:7654?token=test-launch-token');
    expect(open.mock.calls[0][0]).toBe(`file://${stubPath}`);
    writeSpy.mockRestore();
  });

  it('does not open browser when --no-open is passed', async () => {
    const { default: open } = await import('open');

    await createProgram().parseAsync(['node', 'sfdt', 'ui', '--no-open']);

    expect(open).not.toHaveBeenCalled();
  });

  it('prints fallback message when open module throws', async () => {
    const { default: open } = await import('open');
    open.mockRejectedValueOnce(new Error('not found'));

    await createProgram().parseAsync(['node', 'sfdt', 'ui']);

    expect(print.info).toHaveBeenCalledWith(expect.stringContaining('http://localhost:7654'));
  });

  describe('signal handlers', () => {
    let registeredHandlers;
    let exitSpy;

    beforeEach(() => {
      registeredHandlers = {};
      vi.spyOn(process, 'on').mockImplementation((sig, fn) => {
        registeredHandlers[sig] = fn;
        return process;
      });
      exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('registers SIGINT and SIGTERM handlers', async () => {
      await createProgram().parseAsync(['node', 'sfdt', 'ui', '--no-open']);

      expect(registeredHandlers).toHaveProperty('SIGINT');
      expect(registeredHandlers).toHaveProperty('SIGTERM');
    });

    it('closes the server and exits on SIGINT', async () => {
      mockServer.close = vi.fn((cb) => cb && cb());

      await createProgram().parseAsync(['node', 'sfdt', 'ui', '--no-open']);
      await registeredHandlers['SIGINT']();

      expect(mockServer.close).toHaveBeenCalled();
      expect(exitSpy).toHaveBeenCalledWith(0);
    });

    it('closes the server and exits on SIGTERM', async () => {
      mockServer.close = vi.fn((cb) => cb && cb());

      await createProgram().parseAsync(['node', 'sfdt', 'ui', '--no-open']);
      await registeredHandlers['SIGTERM']();

      expect(mockServer.close).toHaveBeenCalled();
      expect(exitSpy).toHaveBeenCalledWith(0);
    });

    it('calls server.cleanup if present during shutdown', async () => {
      const cleanup = vi.fn().mockResolvedValue(undefined);
      startGuiServer.mockResolvedValue({ ...mockServer, close: vi.fn((cb) => cb && cb()), cleanup });

      await createProgram().parseAsync(['node', 'sfdt', 'ui', '--no-open']);
      await registeredHandlers['SIGTERM']();

      expect(cleanup).toHaveBeenCalled();
    });
  });
});

describe('ui redirect stub guards', () => {
  let fsExtra;
  beforeEach(async () => {
    fsExtra = (await import('fs-extra')).default;
    vi.spyOn(fsExtra, 'writeFile').mockResolvedValue(undefined);
    vi.spyOn(fsExtra, 'remove').mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('hands open() an encoded file URL, not a joined string', async () => {
    const os = (await import('os')).default;
    vi.spyOn(os, 'tmpdir').mockReturnValue('/tmp/with space');
    const { default: open } = await import('open');
    await createProgram().parseAsync(['node', 'sfdt', 'ui']);
    expect(open.mock.calls[0][0]).toMatch(/^file:\/\/\/tmp\/with%20space\/sfdt-launch-/);
  });

  it('keeps the stub until the browser has had time to read it, then removes it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await createProgram().parseAsync(['node', 'sfdt', 'ui']);
    expect(fsExtra.remove).not.toHaveBeenCalled();
    vi.advanceTimersByTime(15_000);
    expect(fsExtra.remove).toHaveBeenCalledWith(expect.stringContaining('sfdt-launch-'));
  });
});
