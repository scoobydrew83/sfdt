import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/events-runner.js', async (importOriginal) => ({
  ...(await importOriginal()),
  listEventChannels: vi.fn(),
  publishEvent: vi.fn(),
  tailEvents: vi.fn(),
}));
vi.mock('../../src/lib/org-facts.js', () => ({ guardProduction: vi.fn() }));

import { loadConfig } from '../../src/lib/config.js';
import { publishEvent, tailEvents } from '../../src/lib/events-runner.js';
import { guardProduction } from '../../src/lib/org-facts.js';
import { registerEventsCommand } from '../../src/commands/events.js';

const run = (...args) => {
  const program = new Command();
  program.exitOverride();
  registerEventsCommand(program);
  return program.parseAsync(['node', 'sfdt', 'events', ...args]);
};

let stdout;
const printed = () => stdout.mock.calls.flat().join('');

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({ _projectRoot: '/p', defaultOrg: 'dev' });
  stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('events tail guards', () => {
  let log;
  let stderr;
  beforeEach(() => {
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    tailEvents.mockImplementation(async (_org, _channel, { onStatus, onEvent }) => {
      onStatus('subscribed', false);
      onEvent({ id: 1 });
      return { events: [{ id: 1 }], outcome: 'timeout', matched: false };
    });
  });

  it('SIGINT aborts the tail', async () => {
    const before = process.listeners('SIGINT');
    tailEvents.mockImplementation(async (_org, _channel, { signal }) => {
      const added = process.listeners('SIGINT').filter((l) => !before.includes(l));
      added.forEach((listener) => listener());
      return { events: [], outcome: signal.aborted ? 'aborted' : 'timeout', matched: false };
    });
    await run('tail', '/event/X__e', '--json');
    expect(JSON.parse(printed()).result.outcome).toBe('aborted');
    expect(process.listeners('SIGINT')).toEqual(before);
  });

  it('writes status lines to stderr', async () => {
    await run('tail', '/event/X__e');
    expect(stderr.mock.calls.flat().join('')).toContain('subscribed');
    expect(log.mock.calls.flat().join('')).not.toContain('subscribed');
  });

  it('--json prints one envelope and no live events', async () => {
    await run('tail', '/event/X__e', '--json');
    expect(log).not.toHaveBeenCalled();
    expect(JSON.parse(printed()).result.events).toEqual([{ id: 1 }]);
  });

  it('--expect exits 1 when no event matched', async () => {
    await run('tail', '/event/X__e', '--expect', 'Status__c=Done', '--json');
    expect(process.exitCode).toBe(1);
  });
});

describe('events publish guards', () => {
  it('asks the production guard before publishing', async () => {
    guardProduction.mockRejectedValue(new Error('Re-run with --production'));
    await run('publish', 'X__e', '--yes', '--json');
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it('refuses without --yes when non-interactive', async () => {
    await run('publish', 'X__e', '--json');
    expect(publishEvent).not.toHaveBeenCalled();
    expect(JSON.parse(printed()).message).toMatch(/re-run with --yes/);
  });
});
