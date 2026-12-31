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
  path.join(EXT_ROOT, 'entrypoints', 'popup'),
  path.join(EXT_ROOT, 'entrypoints', 'sidepanel'),
];
const SCANNED_FILES = [path.join(EXT_ROOT, 'entrypoints', 'content.ts'), path.join(EXT_ROOT, 'lib', 'popup.ts')];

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

const SIGN_IN_INTERNALS = [
  'chrome.identity',
  'launchWebAuthFlow',
  'getRedirectURL',
  'storage.session',
  'sf-oauth',
  'sfdtSignIn_',
  '/services/oauth2/authorize',
  '/services/oauth2/token',
  '/services/oauth2/revoke',
  'access_token',
  'accessToken',
  'code_verifier',
];

const WORKER_ONLY_IMPORTERS = ['entrypoints/background.ts', 'lib/sf-api-proxy.ts'];

function allSourceFiles(): string[] {
  return ['features', 'ui', 'lib', 'entrypoints'].flatMap((dir) => collectTsFiles(path.join(EXT_ROOT, dir)));
}

const relative = (file: string): string => path.relative(EXT_ROOT, file).split(path.sep).join('/');

describe('sid never leaves the worker (P0-4 guard)', () => {
  const files = allScannedFiles();

  it('scans a non-trivial set of page-adjacent files', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it('U147: the popup and the side panel are among the scanned files', () => {
    expect(files.map(relative)).toEqual(
      expect.arrayContaining(['entrypoints/popup/main.ts', 'entrypoints/sidepanel/main.ts', 'lib/popup.ts']),
    );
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

  it.each(SIGN_IN_INTERNALS)('U147: no feature/UI/entrypoint code touches %s', (needle) => {
    const offenders = files.filter((f) => readFileSync(f, 'utf8').includes(needle)).map(relative);
    expect(offenders).toEqual([]);
  });

  it('U147: only the worker loads the sign-in module, and its request path knows the types only', () => {
    const importers = allSourceFiles()
      .filter((f) => /from '[^']*sf-oauth\.js'/.test(readFileSync(f, 'utf8')))
      .map(relative)
      .sort();
    expect(importers).toEqual([...WORKER_ONLY_IMPORTERS].sort());
    const atRuntime = importers.filter((rel) =>
      /^import (?!type )[^;]*from '[^']*sf-oauth\.js'/m.test(readFileSync(path.join(EXT_ROOT, rel), 'utf8')),
    );
    expect(atRuntime).toEqual(['entrypoints/background.ts']);
  });

  it('U147: the answer that still names the token is read by the stream worker only', () => {
    const readers = allSourceFiles()
      .filter((f) => readFileSync(f, 'utf8').includes('sfApiFetchTraced'))
      .map(relative)
      .sort();
    expect(readers).toEqual(['lib/sf-api-proxy.ts', 'lib/sf-stream-worker.ts']);
  });

  it('U147: only the worker calls chrome.identity', () => {
    const callers = allSourceFiles()
      .filter((f) => readFileSync(f, 'utf8').includes('chrome.identity'))
      .map(relative);
    expect(callers).toEqual(['entrypoints/background.ts']);
  });

  it('U147: the sign-in module writes the token to session storage only, and logs nothing', () => {
    const src = readFileSync(path.join(EXT_ROOT, 'lib', 'sf-oauth.ts'), 'utf8');
    const localWrites = [...src.matchAll(/deps\.local\.set\(([^)]*)\)/g)].map((m) => m[1]);
    expect(localWrites.length).toBeGreaterThan(0);
    expect(localWrites.every((args) => args === '{ [SIGN_IN_APPS_KEY]: apps }')).toBe(true);
    expect(src).not.toMatch(/console\./);
    expect(src).not.toMatch(/refresh_token/);
    expect(src).not.toMatch(/client_secret/);
    expect(src).not.toMatch(/chrome\./);
  });

  it('U147: the sign-in module never writes the token into a URL', () => {
    const src = readFileSync(path.join(EXT_ROOT, 'lib', 'sf-oauth.ts'), 'utf8');
    expect(src).not.toMatch(/`https:[^`]*\$\{[^}]*(accessToken|code|verifier)\b/i);
    expect(src).toContain('body: new URLSearchParams({ token: accessToken }).toString()');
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
