import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { sfApiFetch } from '../lib/sf-api-proxy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

const SCANNED_ROOTS = [
  path.join(EXT_ROOT, 'features'),
  path.join(EXT_ROOT, 'ui'),
  path.join(EXT_ROOT, 'entrypoints', 'app'),
  path.join(EXT_ROOT, 'entrypoints', 'options'),
];
const SCANNED_FILES = [path.join(EXT_ROOT, 'entrypoints', 'content.ts')];

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (full.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

function allScannedFiles(): string[] {
  const files = [...SCANNED_FILES];
  for (const root of SCANNED_ROOTS) {
    files.push(...collectTsFiles(root));
  }
  return files;
}

const BEARER_RE = /Authorization[^\n]*Bearer/;

describe('sid never leaves the worker (P0-4 guard)', () => {
  const files = allScannedFiles();

  it('scans a non-trivial set of page-adjacent files', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it('no feature/UI/entrypoint code reads the sid cookie', () => {
    const offenders = files.filter((f) => readFileSync(f, 'utf8').includes('chrome.cookies'));
    expect(offenders).toEqual([]);
  });

  it('no feature/UI/entrypoint code calls the getSidForUrls route', () => {
    const offenders = files.filter((f) => readFileSync(f, 'utf8').includes('getSidForUrls'));
    expect(offenders).toEqual([]);
  });

  it('no feature/UI/entrypoint code calls getSessionDetails (removed in PR2)', () => {
    const offenders = files.filter((f) => readFileSync(f, 'utf8').includes('getSessionDetails'));
    expect(offenders).toEqual([]);
  });

  it('no feature/UI/entrypoint code attaches a raw Authorization: Bearer header', () => {
    const offenders = files.filter((f) => BEARER_RE.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('an sfApiFetch worker response carries NO sid field', async () => {
    const cookieGet = async (): Promise<string> => 'THE-SECRET-SID';
    const fetchImpl = (async () =>
      ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async text() {
          return '{"records":[]}';
        },
      }) as unknown as Response) as typeof fetch;

    const resp = await sfApiFetch(
      { kind: 'json', method: 'GET', endpoint: '/services/data', targetOrigin: 'https://acme.lightning.force.com' },
      { fetchImpl, cookieGet },
    );

    expect(resp.ok).toBe(true);
    const serialized = JSON.stringify(resp);
    expect(serialized).not.toContain('THE-SECRET-SID');
    expect(serialized.toLowerCase()).not.toContain('"sid"');
    expect(serialized).not.toContain('Authorization');
    if (resp.ok) {
      expect(resp.bodyText).toBe('{"records":[]}');
      expect(Object.keys(resp)).not.toContain('sid');
    }
  });
});
