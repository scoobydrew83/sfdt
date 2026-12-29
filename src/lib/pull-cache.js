import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import fs from 'fs-extra';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS components (
    type          TEXT NOT NULL,
    name          TEXT NOT NULL,
    last_modified TEXT NOT NULL,
    PRIMARY KEY (type, name)
  );
  CREATE TABLE IF NOT EXISTS sync_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

// GUARD(test: test/lib/pull-cache.test.js::a cached date that cannot be read counts as the oldest, so the component is): NaN makes every comparison false, so a change would be missed
function toMs(dateStr) {
  if (!dateStr) return 0;
  const ms = new Date(dateStr).getTime();
  return isNaN(ms) ? 0 : ms;
}

export function cachePath(cacheDir, orgAlias) {
  // GUARD(test: test/lib/pull-cache.test.js::an org alias cannot lead the cache file out of the cache folder): an alias could lead out of the cache folder
  const safeAlias = orgAlias.replace(/[^a-zA-Z0-9_\-\.]/g, '_');
  return path.join(cacheDir, `${safeAlias}.db`);
}

function refuseLinks(paths) {
  for (const p of paths) {
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Invalid cache path: symlinks are not allowed (${p})`);
    }
  }
}

function refuseLinkOutOfProject(configDir) {
  if (!fs.lstatSync(configDir, { throwIfNoEntry: false })?.isSymbolicLink()) return;
  const project = fs.realpathSync(path.dirname(configDir));
  const real = fs.existsSync(configDir) ? fs.realpathSync(configDir) : '';
  if (!real.startsWith(project + path.sep)) throw new Error(`Invalid cache path: ${configDir} is a link that leads outside the project`);
}

export function initCache(cacheDir, orgAlias) {
  const dbPath = cachePath(cacheDir, orgAlias);
  // GUARD(test: test/lib/pull-cache.test.js::a linked cache folder or file is refused and what it points to is left alone): a committed link would make sfdt write into another database
  refuseLinks([cacheDir, dbPath, ...['-journal', '-wal', '-shm'].map((suffix) => dbPath + suffix)]);
  refuseLinkOutOfProject(path.dirname(cacheDir));
  fs.ensureDirSync(cacheDir);
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

function migrate(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(components)').all().map((c) => c.name));
  if (!cols.has('last_modified_by_id')) db.exec('ALTER TABLE components ADD COLUMN last_modified_by_id TEXT');
  if (!cols.has('last_modified_by_name')) db.exec('ALTER TABLE components ADD COLUMN last_modified_by_name TEXT');
}

export function getLastSync(db) {
  const row = db.prepare('SELECT value FROM sync_meta WHERE key = ?').get('last_sync');
  return row ? row.value : null;
}

export function getDelta(db, freshInventory) {
  const delta = new Map();
  const query = db.prepare('SELECT last_modified FROM components WHERE type = ? AND name = ?');
  for (const [type, members] of freshInventory) {
    for (const [name, lastModified] of members) {
      const cached = query.get(type, name);
      if (!cached || toMs(cached.last_modified) < toMs(lastModified)) {
        if (!delta.has(type)) delta.set(type, new Set());
        delta.get(type).add(name);
      }
    }
  }
  return delta;
}

/**
 * Record retrieved components in the cache.
 *
 * `retrieved` holds only what this pull retrieved (after a delta pull, the
 * delta), so it is upserted and nothing else is touched: pruning against it
 * would drop every unchanged component and make the next pull retrieve them all
 * again. Rows are pruned only when `fullInventory` — the complete fresh listing
 * of the org — is passed: a cached row of a type it lists, under a name it no
 * longer lists, is a component the org no longer has. Types it does not list
 * (not fetched, or not listable this time) are left alone.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Map<string, Map<string, string>>} retrieved  type → (name → lastModified)
 * @param {{ fullInventory?: Map<string, Map<string, string>> }} [opts]
 */
export function updateCache(db, retrieved, { fullInventory = null } = {}) {
  const upsert = db.prepare(
    'INSERT OR REPLACE INTO components (type, name, last_modified) VALUES (?, ?, ?)',
  );
  const deleteStale = db.prepare(
    'DELETE FROM components WHERE type = ? AND name NOT IN (SELECT value FROM json_each(?))',
  );
  const setSync = db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)');
  db.exec('BEGIN');
  try {
    for (const [type, members] of retrieved) {
      for (const [name, lastModified] of members) {
        upsert.run(type, name, lastModified);
      }
    }
    if (fullInventory) {
      for (const [type, members] of fullInventory) {
        deleteStale.run(type, JSON.stringify([...members.keys()]));
      }
    }
    setSync.run('last_sync', new Date().toISOString());
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getCacheStatus(db, orgAlias) {
  const { count } = db.prepare('SELECT COUNT(*) as count FROM components').get();
  return { orgAlias, componentCount: count, lastSync: getLastSync(db) };
}

/**
 * Recorded sync state for every member of one type, keyed by lower-cased
 * member name (Salesforce names are case-insensitive, so a case difference
 * between source and org must not hide a member).
 *
 * @returns {Map<string, {name: string, lastModified: string, lastModifiedById: string|null, lastModifiedByName: string|null}>}
 */
export function getRecordedMembers(db, type) {
  const rows = db
    .prepare('SELECT name, last_modified, last_modified_by_id, last_modified_by_name FROM components WHERE type = ?')
    .all(type);
  const out = new Map();
  for (const r of rows) {
    out.set(String(r.name).toLowerCase(), {
      name: r.name,
      lastModified: r.last_modified,
      lastModifiedById: r.last_modified_by_id ?? null,
      lastModifiedByName: r.last_modified_by_name ?? null,
    });
  }
  return out;
}

/**
 * Upsert the sync state of individual members. Unlike `updateCache`, this
 * never prunes other members of the same type: a deploy only knows about the
 * members it deployed.
 *
 * @param {Array<{type: string, name: string, lastModified: string, lastModifiedById?: string, lastModifiedByName?: string}>} rows
 */
export function recordMembers(db, rows, { metaKey = null } = {}) {
  const drop = db.prepare('DELETE FROM components WHERE type = ? AND lower(name) = lower(?)');
  const insert = db.prepare(
    'INSERT INTO components (type, name, last_modified, last_modified_by_id, last_modified_by_name) VALUES (?, ?, ?, ?, ?)',
  );
  const setMeta = db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)');
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      drop.run(r.type, r.name);
      insert.run(r.type, r.name, r.lastModified, r.lastModifiedById ?? null, r.lastModifiedByName ?? null);
    }
    if (metaKey) setMeta.run(metaKey, new Date().toISOString());
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Drop the sync state of individual members, so the next check treats them as
 * having no record.
 *
 * @param {Array<{type: string, name: string}>} members
 */
export function forgetMembers(db, members) {
  const drop = db.prepare('DELETE FROM components WHERE type = ? AND lower(name) = lower(?)');
  db.exec('BEGIN');
  try {
    for (const m of members) drop.run(m.type, m.name);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
