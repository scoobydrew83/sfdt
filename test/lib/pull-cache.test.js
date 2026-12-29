import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  initCache, getLastSync, getDelta, updateCache, getCacheStatus,
} from '../../src/lib/pull-cache.js';

let tmpDir, db;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'sfdt-cache-test-'));
  db = initCache(tmpDir, 'test-org');
});

afterEach(() => { db.close(); rmSync(tmpDir, { recursive: true }); });

describe('initCache', () => {
  it('creates components and sync_meta tables', () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
    expect(tables).toContain('components');
    expect(tables).toContain('sync_meta');
  });
});

describe('guarded workarounds', () => {
  it('an org alias cannot lead the cache file out of the cache folder', () => {
    const cacheDir = join(tmpDir, 'cache');
    initCache(cacheDir, '../escaped').close();
    expect(existsSync(join(tmpDir, 'escaped.db'))).toBe(false);
  });

  it('a linked cache folder or file is refused and what it points to is left alone', () => {
    const outside = join(tmpDir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'app.db'), '');
    symlinkSync(outside, join(tmpDir, 'linked-folder'));
    const cacheDir = join(tmpDir, 'cache');
    mkdirSync(cacheDir);
    symlinkSync(join(outside, 'app.db'), join(cacheDir, 'dev.db'));
    symlinkSync(join(outside, 'new.db'), join(cacheDir, 'dangling.db'));
    symlinkSync(join(outside, 'app.db'), join(cacheDir, 'side.db-journal'));
    for (const [dir, org] of [['linked-folder', 'dev'], ['cache', 'dev'], ['cache', 'dangling'], ['cache', 'side']]) {
      expect(() => initCache(join(tmpDir, dir), org), `${dir}/${org}`).toThrow(/symlinks are not allowed/);
    }
    const project = join(tmpDir, 'project');
    mkdirSync(project);
    symlinkSync(outside, join(project, '.sfdt'));
    expect(() => initCache(join(project, '.sfdt', 'cache'), 'dev')).toThrow(/leads outside the project/);
    expect(readdirSync(outside)).toEqual(['app.db']);
    expect(readFileSync(join(outside, 'app.db'), 'utf8')).toBe('');
  });

  it('a cached date that cannot be read counts as the oldest, so the component is retrieved again', () => {
    updateCache(db, new Map([['ApexClass', new Map([['A', 'not a date']])]]));
    const delta = getDelta(db, new Map([['ApexClass', new Map([['A', '2026-04-01T00:00:00.000Z']])]]));
    expect([...delta.get('ApexClass')]).toEqual(['A']);
  });
});

describe('getLastSync', () => {
  it('returns null before any sync', () => expect(getLastSync(db)).toBeNull());
  it('returns ISO timestamp after updateCache', () => {
    updateCache(db, new Map([['ApexClass', new Map([['MyClass', '2026-04-01T00:00:00.000Z']])]]));
    expect(getLastSync(db)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe('getDelta', () => {
  it('returns all components when cache is empty', () => {
    const inv = new Map([['ApexClass', new Map([['A', '2026-04-01T00:00:00.000Z'], ['B', '2026-04-02T00:00:00.000Z']])]]);
    const delta = getDelta(db, inv);
    expect(delta.get('ApexClass')).toEqual(new Set(['A', 'B']));
  });

  it('returns only changed/new components after a prior sync', () => {
    updateCache(db, new Map([['ApexClass', new Map([['A', '2026-04-01T00:00:00.000Z']])]]));
    const fresh = new Map([['ApexClass', new Map([['A', '2026-04-10T00:00:00.000Z'], ['B', '2026-04-05T00:00:00.000Z']])]]);
    const delta = getDelta(db, fresh);
    expect(delta.get('ApexClass')).toEqual(new Set(['A', 'B']));
  });

  it('returns an empty map when nothing changed', () => {
    const inv = new Map([['ApexClass', new Map([['A', '2026-04-01T00:00:00.000Z']])]]);
    updateCache(db, inv);
    expect(getDelta(db, inv).size).toBe(0);
  });

  it('handles dates with and without milliseconds correctly', () => {
    updateCache(db, new Map([['ApexClass', new Map([['A', '2026-04-01T00:00:00.000Z']])]]));
    const fresh = new Map([['ApexClass', new Map([['A', '2026-04-01T00:00:00Z']])]]);
    expect(getDelta(db, fresh).size).toBe(0);
  });
});

describe('updateCache', () => {
  it('upserts components and sets last_sync', () => {
    updateCache(db, new Map([['Flow', new Map([['MyFlow', '2026-04-01T00:00:00.000Z']])]]));
    const row = db.prepare('SELECT * FROM components WHERE type=? AND name=?').get('Flow', 'MyFlow');
    expect(row.last_modified).toBe('2026-04-01T00:00:00.000Z');
  });

  it('overwrites stale data on re-sync', () => {
    updateCache(db, new Map([['ApexClass', new Map([['A', '2026-04-01T00:00:00.000Z']])]]));
    updateCache(db, new Map([['ApexClass', new Map([['A', '2026-04-10T00:00:00.000Z']])]]));
    const row = db.prepare('SELECT last_modified FROM components WHERE name=?').get('A');
    expect(row.last_modified).toBe('2026-04-10T00:00:00.000Z');
  });
});

describe('updateCache after a delta pull', () => {
  const at = '2026-04-01T00:00:00.000Z';
  const later = '2026-04-10T00:00:00.000Z';
  const names = () => db.prepare('SELECT name FROM components ORDER BY name').all().map((r) => r.name);

  it('U016: upserting only the retrieved delta keeps every other cached row', () => {
    updateCache(db, new Map([['ApexClass', new Map([['A', at], ['B', at], ['C', at]])]]));

    updateCache(db, new Map([['ApexClass', new Map([['B', later]])]]));

    expect(names()).toEqual(['A', 'B', 'C']);
    expect(db.prepare('SELECT last_modified FROM components WHERE name = ?').get('B').last_modified).toBe(later);
  });

  it('U016: the next delta after a delta pull is empty when nothing changed again', () => {
    const fresh = new Map([['ApexClass', new Map([['A', at], ['B', later], ['C', at]])]]);
    updateCache(db, new Map([['ApexClass', new Map([['A', at], ['B', at], ['C', at]])]]));
    updateCache(db, new Map([['ApexClass', new Map([['B', later]])]]), { fullInventory: fresh });

    expect(getDelta(db, fresh).size).toBe(0);
  });

  it('U016: prunes only against the full fresh inventory: a component gone from the org leaves the cache', () => {
    updateCache(db, new Map([['ApexClass', new Map([['A', at], ['B', at], ['C', at]])]]));

    const fresh = new Map([['ApexClass', new Map([['A', at], ['B', later]])]]);
    updateCache(db, new Map([['ApexClass', new Map([['B', later]])]]), { fullInventory: fresh });

    expect(names()).toEqual(['A', 'B']);
  });

  it('U016: types the full inventory does not list are left alone', () => {
    updateCache(db, new Map([
      ['ApexClass', new Map([['A', at]])],
      ['Flow', new Map([['F', at]])],
    ]));

    updateCache(db, new Map([['ApexClass', new Map([['A', later]])]]), {
      fullInventory: new Map([['ApexClass', new Map([['A', later]])]]),
    });

    expect(names()).toEqual(['A', 'F']);
  });
});

describe('getCacheStatus', () => {
  it('reports zero components on fresh cache', () => {
    expect(getCacheStatus(db, 'test-org')).toEqual({ orgAlias: 'test-org', componentCount: 0, lastSync: null });
  });

  it('reports accurate count after sync', () => {
    updateCache(db, new Map([['ApexClass', new Map([['A', '2026-04-01T00:00:00.000Z'], ['B', '2026-04-01T00:00:00.000Z']])]]));
    const s = getCacheStatus(db, 'test-org');
    expect(s.componentCount).toBe(2);
    expect(s.lastSync).not.toBeNull();
  });
});
