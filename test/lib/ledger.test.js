import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import {
  canonicalJson,
  hashEntry,
  readLedger,
  verifyLedger,
  foldEntries,
  listChanges,
  findChange,
  recordIntent,
  recordOutcome,
  undoChange,
  registerReverser,
  hasReverser,
  _resetReversersForTests,
  LEDGER_FILE,
} from '../../src/lib/ledger.js';

let logDir;
const ledgerFile = () => path.join(logDir, LEDGER_FILE);
const lines = async () =>
  (await fs.readFile(ledgerFile(), 'utf8')).split('\n').filter((l) => l.trim());

beforeEach(async () => {
  logDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-ledger-'));
  _resetReversersForTests();
});

afterEach(async () => {
  await fs.remove(logDir);
});

const intent = (over = {}) => ({
  org: 'dev',
  kind: 'test.thing',
  target: 'Account.Thing',
  summary: 'did a thing',
  before: { active: true },
  after: { active: false },
  ...over,
});

describe('canonicalJson', () => {
  it('is key-order independent, so identical content hashes identically', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }));
    expect(canonicalJson({ a: { z: 1, y: 2 } })).toBe(canonicalJson({ a: { y: 2, z: 1 } }));
  });

  it('preserves array order, which is meaningful', () => {
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });

  it('handles null and undefined without throwing', () => {
    expect(canonicalJson(null)).toBe('null');
    expect(canonicalJson(undefined)).toBe('null');
  });
});

describe('append-only writing', () => {
  it('records an intent and chains the first entry to null', async () => {
    const entry = await recordIntent(logDir, intent());

    expect(entry.seq).toBe(1);
    expect(entry.prevHash).toBeNull();
    expect(entry.hash).toBe(hashEntry(entry));
    expect(entry.id).toMatch(/[0-9a-f-]{36}/);
    expect(await lines()).toHaveLength(1);
  });

  it('only ever appends — an earlier line is never rewritten', async () => {
    const first = await recordIntent(logDir, intent());
    const firstLine = (await lines())[0];

    await recordIntent(logDir, intent({ target: 'Other' }));
    await recordOutcome(logDir, first.id, { status: 'applied' });

    const all = await lines();
    expect(all).toHaveLength(3);
    expect(all[0]).toBe(firstLine);
  });

  it('chains each entry to the one before it', async () => {
    const a = await recordIntent(logDir, intent());
    const b = await recordIntent(logDir, intent({ target: 'B' }));

    expect(b.prevHash).toBe(a.hash);
    expect(b.seq).toBe(2);
  });

  it('stores the payload RAW — a redacted before-state cannot restore anything', async () => {
    await recordIntent(logDir, intent({ before: { accessToken: 'SECRET', ok: 'keep' } }));
    const [entry] = await readLedger(logDir);

    expect(entry.before.accessToken).toBe('SECRET');
    expect(entry.before.ok).toBe('keep');
  });

  it('redacts on the READ side, so nothing shown or emitted carries a secret', async () => {
    const written = await recordIntent(logDir, intent({ before: { accessToken: 'SECRET', ok: 'keep' } }));

    const shown = await findChange(logDir, written.id);
    expect(shown.before.accessToken).toBe('[REDACTED]');
    expect(shown.before.ok).toBe('keep');

    const [listed] = await listChanges(logDir);
    expect(listed.before.accessToken).toBe('[REDACTED]');
  });

  it('keeps the chain intact under concurrent appends', async () => {
    await Promise.all(
      Array.from({ length: 12 }, (_, i) => recordIntent(logDir, intent({ target: `T${i}` }))),
    );

    const result = await verifyLedger(logDir);
    expect(result).toMatchObject({ ok: true, entries: 12 });

    const entries = await readLedger(logDir);
    expect(entries.map((e) => e.seq).sort((a, b) => a - b)).toEqual([...Array(12).keys()].map((n) => n + 1));
    expect(new Set(entries.map((e) => e.target)).size).toBe(12);
  });

  it('takes over at once a lock that a crashed process left', async () => {
    const lock = `${ledgerFile()}.lock`;
    await fs.writeFile(lock, '');
    const old = new Date(Date.now() - 3_600_000);
    await fs.utimes(lock, old, old);
    await recordIntent(logDir, intent());
    expect(await lines()).toHaveLength(1);
    expect(await fs.pathExists(lock)).toBe(false);
  }, 10_000);

  it('leaves no lock file behind', async () => {
    await recordIntent(logDir, intent());
    expect(await fs.pathExists(`${ledgerFile()}.lock`)).toBe(false);
  });

  it('refuses an entry with no kind — the reverser lookup depends on it', async () => {
    await expect(recordIntent(logDir, intent({ kind: undefined }))).rejects.toThrow(/needs a kind/);
  });
});

describe('recordIntent THROWS — the principle #5 carve-out', () => {
  it('propagates a write failure instead of degrading silently', async () => {
    await fs.ensureDir(ledgerFile());

    await expect(recordIntent(logDir, intent())).rejects.toThrow();
  });

  it('refuses to append onto a broken chain', async () => {
    await recordIntent(logDir, intent());
    await fs.appendFile(ledgerFile(), 'not json\n', 'utf8');

    await expect(recordIntent(logDir, intent())).rejects.toThrow(/broken chain/);
  });
});

describe('recordOutcome is best-effort, by contrast', () => {
  it('does not throw when it cannot write — the org has already changed', async () => {
    const entry = await recordIntent(logDir, intent());
    await fs.remove(logDir);
    await fs.ensureDir(path.join(logDir, LEDGER_FILE));

    await expect(recordOutcome(logDir, entry.id, { status: 'applied' })).resolves.toBeNull();
  });
});

describe('verifyLedger', () => {
  it('verifies an untouched chain', async () => {
    await recordIntent(logDir, intent());
    await recordIntent(logDir, intent({ target: 'B' }));

    expect(await verifyLedger(logDir)).toMatchObject({ ok: true, entries: 2, brokenAt: null });
  });

  it('verifies an empty ledger', async () => {
    expect(await verifyLedger(logDir)).toMatchObject({ ok: true, entries: 0 });
  });

  it('detects an EDITED line and names its position', async () => {
    await recordIntent(logDir, intent());
    await recordIntent(logDir, intent({ target: 'B' }));

    const all = await lines();
    const tampered = JSON.parse(all[0]);
    tampered.summary = 'something else entirely';
    all[0] = JSON.stringify(tampered);
    await fs.writeFile(ledgerFile(), `${all.join('\n')}\n`, 'utf8');

    const result = await verifyLedger(logDir);
    expect(result.ok).toBe(false);
    expect(result.brokenAt).toBe(1);
    expect(result.reason).toContain('does not match its own hash');
  });

  it('detects a REMOVED line', async () => {
    await recordIntent(logDir, intent());
    await recordIntent(logDir, intent({ target: 'B' }));
    await recordIntent(logDir, intent({ target: 'C' }));

    const all = await lines();
    await fs.writeFile(ledgerFile(), `${[all[0], all[2]].join('\n')}\n`, 'utf8');

    const result = await verifyLedger(logDir);
    expect(result.ok).toBe(false);
    expect(result.brokenAt).toBe(3);
    expect(result.atLine).toBe(2);
    expect(result.reason).toContain('a line was edited or removed');
  });

  it('reports only the FIRST break, not every consequence of it', async () => {
    for (let i = 0; i < 4; i++) await recordIntent(logDir, intent({ target: `T${i}` }));
    const all = await lines();
    all[0] = JSON.stringify({ ...JSON.parse(all[0]), summary: 'x' });
    await fs.writeFile(ledgerFile(), `${all.join('\n')}\n`, 'utf8');

    expect((await verifyLedger(logDir)).brokenAt).toBe(1);
  });

  it('detects a line that is not JSON at all', async () => {
    await recordIntent(logDir, intent());
    await fs.appendFile(ledgerFile(), '{ truncated\n', 'utf8');

    expect(await verifyLedger(logDir)).toMatchObject({ ok: false, brokenAt: 2 });
  });
});

describe('status is derived, never stored', () => {
  it('leaves a change pending until an outcome says otherwise', async () => {
    const entry = await recordIntent(logDir, intent());
    expect(foldEntries(await readLedger(logDir))[0].status).toBe('pending');

    await recordOutcome(logDir, entry.id, { status: 'applied' });
    expect(foldEntries(await readLedger(logDir))[0].status).toBe('applied');
  });

  it('records a failed write as failed', async () => {
    const entry = await recordIntent(logDir, intent());
    await recordOutcome(logDir, entry.id, { status: 'failed', error: 'INSUFFICIENT_ACCESS' });

    expect((await findChange(logDir, entry.id)).status).toBe('failed');
  });

  it('lists newest first', async () => {
    await recordIntent(logDir, intent({ target: 'A' }));
    await recordIntent(logDir, intent({ target: 'B' }));

    expect((await listChanges(logDir)).map((c) => c.target)).toEqual(['B', 'A']);
  });
});

describe('undo', () => {
  it('calls the registered reverser with the before-state', async () => {
    const seen = [];
    registerReverser('test.thing', async (before) => {
      seen.push(before);
      return 'restored';
    });

    const entry = await recordIntent(logDir, intent());
    await recordOutcome(logDir, entry.id, { status: 'applied' });

    const result = await undoChange(logDir, entry.id, { org: 'dev' });
    expect(seen).toEqual([{ active: true }]);
    expect(result).toMatchObject({ ok: true, undone: entry.id, result: 'restored' });
  });

  it('records an undo with the before and after of the original swapped', async () => {
    registerReverser('test.thing', async () => 'ok');
    const entry = await recordIntent(logDir, intent({ before: { active: true }, after: { active: false } }));
    await undoChange(logDir, entry.id);
    const undo = (await readLedger(logDir)).find((e) => e.kind === 'undo:test.thing');
    expect(undo).toMatchObject({ before: { active: false }, after: { active: true } });
  });

  it('appends rather than editing the original entry', async () => {
    registerReverser('test.thing', async () => 'ok');
    const entry = await recordIntent(logDir, intent());
    const originalLine = (await lines())[0];

    await undoChange(logDir, entry.id);

    expect((await lines())[0]).toBe(originalLine);
    expect((await findChange(logDir, entry.id)).status).toBe('undone');
    expect((await verifyLedger(logDir)).ok).toBe(true);
  });

  it('refuses a second undo — that would re-apply the change', async () => {
    registerReverser('test.thing', async () => 'ok');
    const entry = await recordIntent(logDir, intent());
    await undoChange(logDir, entry.id);

    await expect(undoChange(logDir, entry.id)).rejects.toThrow(/already been undone/);
  });

  it('refuses to undo a change that failed', async () => {
    registerReverser('test.thing', async () => 'ok');
    const entry = await recordIntent(logDir, intent());
    await recordOutcome(logDir, entry.id, { status: 'failed', error: 'nope' });

    await expect(undoChange(logDir, entry.id)).rejects.toThrow(/nothing to undo/);
  });

  it('reports an unreversible kind and says WHERE the before-state is, rather than skipping it', async () => {
    const entry = await recordIntent(logDir, intent({ kind: 'unknown.kind', before: { accessToken: 'SECRET' } }));

    expect(hasReverser('unknown.kind')).toBe(false);
    await expect(undoChange(logDir, entry.id)).rejects.toThrow(/cannot be undone automatically/);
    await expect(undoChange(logDir, entry.id)).rejects.toThrow(new RegExp(LEDGER_FILE));
    await expect(undoChange(logDir, entry.id)).rejects.toThrow(new RegExp(entry.id));

    const err = await undoChange(logDir, entry.id).catch((e) => e);
    expect(err.before.accessToken).toBe('[REDACTED]');
    expect(await fs.readFile(ledgerFile(), 'utf8')).toContain('SECRET');
  });

  it('records the undo as failed when the reverser throws, and leaves the original undone-free', async () => {
    registerReverser('test.thing', async () => {
      throw new Error('org refused');
    });
    const entry = await recordIntent(logDir, intent());

    await expect(undoChange(logDir, entry.id)).rejects.toThrow('org refused');
    expect((await findChange(logDir, entry.id)).status).toBe('pending');
    expect((await verifyLedger(logDir)).ok).toBe(true);
  });

  it('errors clearly on an unknown id', async () => {
    await expect(undoChange(logDir, 'nope')).rejects.toThrow(/No ledger entry/);
  });
});
