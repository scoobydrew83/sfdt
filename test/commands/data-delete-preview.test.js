/**
 * The `sfdt data delete` confirmation names what the delete will really do.
 *
 * Unlike test/commands/data.test.js this runs the real data-runner, so the object the prompt
 * names and the object `sf data delete bulk` is given come from the same code. `sf` is a
 * stand-in that refuses what the installed CLI 2.161.16 refuses (flag list CAPTURED, see
 * test/helpers/sf-flags.js) and answers with the fixtures that test/lib/data-delete.test.js
 * describes. No org is involved.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Command } from 'commander';

const ORIGINAL_IS_TTY = process.stdin.isTTY;

vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/org-facts.js', () => ({
  guardProduction: vi.fn().mockResolvedValue({ isProduction: false, acknowledged: false }),
  isProductionOrg: vi.fn().mockResolvedValue(false),
}));
vi.mock('inquirer', () => ({ default: { prompt: vi.fn() } }));
vi.mock('ora', () => ({
  default: vi.fn(() => ({ start: vi.fn().mockReturnThis(), succeed: vi.fn().mockReturnThis(), fail: vi.fn().mockReturnThis(), warn: vi.fn().mockReturnThis() })),
}));

import { execa } from 'execa';
import inquirer from 'inquirer';
import { loadConfig } from '../../src/lib/config.js';
import { guardProduction } from '../../src/lib/org-facts.js';
import { registerDataCommand } from '../../src/commands/data.js';
import { sfArgvProblem, sfCommandId, sfFixture, SF_STDERR_WARNING } from '../helpers/sf-flags.js';

let root;
let logs;

function writeSet(queries) {
  const dir = path.join(root, '.sfdt', 'data', 'qa');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'queries.json'), JSON.stringify({ queries }));
}

async function fakeSf(bin, args) {
  const problem = sfArgvProblem(args);
  if (problem) {
    throw Object.assign(new Error('Command failed with exit code 2'), {
      stdout: JSON.stringify({ status: 2, name: 'NonExistentFlagsError', message: problem }),
      stderr: SF_STDERR_WARNING,
      exitCode: 2,
    });
  }
  const id = sfCommandId(args);
  if (id === 'data:export:bulk') {
    fs.writeFileSync(args[args.indexOf('--output-file') + 1], 'Id\n001000000000001AAA\n001000000000002AAA\n');
    return { stdout: sfFixture('data-export-bulk-ids.json'), stderr: SF_STDERR_WARNING, exitCode: 0 };
  }
  if (id === 'data:delete:bulk') return { stdout: sfFixture('data-delete-bulk.json'), stderr: SF_STDERR_WARNING, exitCode: 0 };
  throw new Error(`unexpected sf call: ${args.join(' ')}`);
}

async function runDelete() {
  const program = new Command();
  program.exitOverride();
  registerDataCommand(program);
  await program.parseAsync(['node', 'sfdt', 'data', 'delete', 'qa']);
}

const printed = () => logs.mock.calls.map((c) => String(c[0])).join('\n');
const affectedLine = () => printed().split('\n').find((l) => l.includes('Objects affected')) ?? '';

beforeEach(() => {
  vi.clearAllMocks();
  process.exitCode = undefined;
  process.stdin.isTTY = true;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-delete-preview-'));
  loadConfig.mockResolvedValue({ _projectRoot: root, defaultOrg: 'dev', data: { dir: '.sfdt/data' } });
  guardProduction.mockResolvedValue({ isProduction: false, acknowledged: false });
  execa.mockImplementation(fakeSf);
  logs = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  process.stdin.isTTY = ORIGINAL_IS_TTY;
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('data delete confirmation', () => {
  const TREE_QUERY = "SELECT Id, Name, (SELECT Id, LastName FROM Contacts) FROM Account WHERE Name LIKE 'Test%'";

  it('U125: with a child subquery, the prompt names Account (what is deleted), not Contacts', async () => {
    writeSet([TREE_QUERY]);
    inquirer.prompt.mockResolvedValue({ confirmed: false });

    await runDelete();

    expect(affectedLine()).toMatch(/Account/);
    expect(affectedLine()).not.toMatch(/Contacts/);
    expect(execa, 'a declined prompt runs no sf command').not.toHaveBeenCalled();
  });

  it('U125: after a yes, sf data delete bulk is given the object the prompt named', async () => {
    writeSet([TREE_QUERY]);
    inquirer.prompt.mockResolvedValue({ confirmed: true });

    await runDelete();

    const deleteArgs = execa.mock.calls.map(([, args]) => args).find((a) => sfCommandId(a) === 'data:delete:bulk');
    expect(deleteArgs[deleteArgs.indexOf('--sobject') + 1]).toBe('Account');
    expect(affectedLine()).toMatch(/Account/);
  });

  it('U125: the prompt shows which queries will be skipped, and why', async () => {
    writeSet(['SELECT Id FROM Account', 'DELETE FROM Contact']);
    inquirer.prompt.mockResolvedValue({ confirmed: false });

    await runDelete();

    const out = printed();
    expect(affectedLine()).toMatch(/Account/);
    expect(affectedLine()).not.toMatch(/Contact\b/);
    expect(out).toMatch(/skipped[^\n]*not a SELECT/i);
    expect(out).toMatch(/1 query will be skipped/i);
  });
});
