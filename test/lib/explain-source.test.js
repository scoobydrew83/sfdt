import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { findLatestDeployLog, readLogFile } from '../../src/lib/explain-source.js';

let dir;

function write(rel, content, mtimeSec) {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  fs.utimesSync(p, mtimeSec, mtimeSec);
  return p;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-explain-src-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('default log for sfdt explain (U065)', () => {
  it('U065: picks the newest deploy log, not a newer test, quality or other text file', async () => {
    write('deploy-latest.log', 'deploy output', 1000);
    write('test-results/run.txt', 'tests', 3000);
    write('quality.log', 'quality', 3000);
    write('notes.txt', 'notes', 4000);
    write('deploy-history.json', '[]', 5000);
    const found = await findLatestDeployLog(dir);
    expect(found.path).toBe(path.join(dir, 'deploy-latest.log'));
    expect(found.kind).toBe('deploy-log');
  });

  it('U065: a newer deploy-history archive (logs/deploy-results) wins over an older deploy log', async () => {
    write('deploy-latest.log', 'deploy output', 1000);
    const archive = write(
      'deploy-results/2026-12-19T10-00-00-000Z-abcde.json',
      JSON.stringify({ schemaVersion: 'raw-1', type: 'deploy', rawOutput: 'Component Failures [1]' }),
      2000,
    );
    write('rollback-results/2026-12-19T11-00-00-000Z-fghij.json', '{}', 3000);
    const found = await findLatestDeployLog(dir);
    expect(found.path).toBe(archive);
    expect(found.kind).toBe('deploy-history');
  });

  it('#188: skips the smart deploy summary, which is no log', async () => {
    const log = write('deploy-old.log', 'deploy output', 1000);
    write('deploy-summary-latest.json', '{"ok":false}', 2000);
    expect((await findLatestDeployLog(dir)).path).toBe(log);
  });

  it('#188: skips a deploy-history entry without output', async () => {
    const log = write('deploy-old.log', 'deploy output', 1000);
    write('deploy-results/a.json', JSON.stringify({ schemaVersion: 'raw-1', rawOutput: '' }), 2000);
    expect((await findLatestDeployLog(dir)).path).toBe(log);
  });

  it('U065: no deploy log at all is reported as nothing found, even with other logs present', async () => {
    write('quality.log', 'quality', 3000);
    write('test-run.txt', 'tests', 3000);
    expect(await findLatestDeployLog(dir)).toBeNull();
  });

  it('U065: a deploy-history archive is read as the deploy output it holds', async () => {
    const p = write('deploy-results/a.json', JSON.stringify({ schemaVersion: 'raw-1', rawOutput: 'the output' }), 1000);
    expect(await readLogFile(dir, p)).toBe('the output');
    const plain = write('deploy-1.log', 'plain text', 1000);
    expect(await readLogFile(dir, plain)).toBe('plain text');
  });

  it('U065: a deploy log that is a link to a file outside the project is refused, not read', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-outside-'));
    try {
      fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
      const link = path.join(dir, 'deploy-linked.log');
      fs.symlinkSync(path.join(outside, 'secret.txt'), link);
      await expect(readLogFile(dir, link)).rejects.toThrow(/Invalid log/);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
