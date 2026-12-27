import { it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';

const h = vi.hoisted(() => ({ spawn: vi.fn(), findPortOwner: vi.fn(), killPid: vi.fn(async () => true), showErrorMessage: vi.fn() }));

vi.mock('vscode', () => ({ window: { showErrorMessage: h.showErrorMessage, activeColorTheme: { kind: 2 } }, ViewColumn: { Active: -1 } }));
vi.mock('node:child_process', async (original) => ({ ...(await original<object>()), spawn: h.spawn }));
vi.mock('../src/lib/port.js', async (original) => ({
  ...(await original<object>()),
  findPortOwner: h.findPortOwner,
  killPid: h.killPid,
}));

import { DashboardController } from '../src/dashboard.js';

beforeEach(() => {
  vi.clearAllMocks();
  h.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), killed: false, kill: () => true });
    setImmediate(() => {
      child.stderr.emit('data', 'Port 7654 is already in use');
      child.emit('exit', 1);
    });
    return child;
  });
});

const open = async () => {
  await new DashboardController(() => 'sfdt', () => '/project', () => 7654).open().catch((err: Error) => h.showErrorMessage(err.message));
  return h.showErrorMessage.mock.calls.flat().join(' ');
};

it('frees the port from an old sfdt server, and never from another program', async () => {
  h.findPortOwner.mockResolvedValue({ pid: 11, command: 'postgres' });
  expect(await open()).toContain('in use by another process (PID 11: postgres)');
  expect(h.killPid).not.toHaveBeenCalled();

  h.findPortOwner.mockResolvedValue({ pid: 12, command: 'node /usr/local/bin/sfdt ui' });
  await open();
  expect(h.killPid.mock.calls.map((args: unknown[]) => args[0])).toEqual([12]);
});
