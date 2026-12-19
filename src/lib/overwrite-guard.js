import path from 'path';
import { execa } from 'execa';
import fs from 'fs';
import { cachePath, initCache, getRecordedMembers, recordMembers, forgetMembers } from './pull-cache.js';
import { print as defaultPrint } from './output.js';

/**
 * Overwrite guard for smart deploys (G09).
 *
 * Salesforce's own conflict detection runs only where the org allows source
 * tracking, and production orgs never do. A git-delta deploy to such an org
 * replaces whatever an admin changed there since the team last synced. Before
 * the deploy, this compares each delta member's last-modified date and user in
 * the org (`sf org list metadata`, read-only) with the last recorded sync, and
 * warns or stops when the org copy changed.
 *
 * The record of the last sync is the per-org pull cache
 * (`.sfdt/cache/<org>.db`): `sfdt pull` writes the date it retrieved, and a
 * successful smart deploy writes the date and user the org reports for the
 * members it deployed.
 *
 * Fails closed: a member it cannot compare (no record, no date, a type the org
 * cannot list) is reported as unverified, and `block` stops on it the same way
 * as on a change. It never deploys, retrieves or deletes anything itself.
 */

export const OVERWRITE_GUARD_MODES = ['off', 'warn', 'block'];
export const DEFAULT_OVERWRITE_GUARD_MODE = 'warn';

/** Types whose listMetadata query needs a folder (Metadata API ListMetadataQuery.folder). */
export const FOLDER_TYPES = new Set(['Dashboard', 'Document', 'EmailTemplate', 'Report']);

const LIST_CONCURRENCY = 5;
const SHOW_MAX = 20;
const RECORD_META_KEY = 'last_deploy_record';

/** Resolve the mode: flag, then `deployment.smart.overwriteGuard`, then `warn`. */
export function resolveOverwriteGuardMode(config, options = {}) {
  const raw = options.overwriteGuard ?? config?.deployment?.smart?.overwriteGuard ?? DEFAULT_OVERWRITE_GUARD_MODE;
  if (!OVERWRITE_GUARD_MODES.includes(raw)) {
    const err = new Error(`Unknown overwrite guard mode "${oneLine(raw)}" — use one of: ${OVERWRITE_GUARD_MODES.join(', ')}.`);
    err.exitCode = 2;
    throw err;
  }
  return raw;
}

function oneLine(value) {
  return String(value).replace(/[\r\n]+/g, ' ');
}

function normName(name) {
  let n = String(name);
  try {
    n = decodeURIComponent(n);
  } catch {
    // not URI-encoded — compare as is
  }
  return n.toLowerCase();
}

/** ISO date → ms; 0 for missing, unparseable or epoch dates (treated as "no date"). */
function toMs(value) {
  if (!value) return 0;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) || ms <= 0 ? 0 : ms;
}

function errorReason(err) {
  try {
    const parsed = JSON.parse(err.stdout);
    if (parsed?.message) return oneLine(parsed.message).slice(0, 200);
  } catch {
    // not the CLI's JSON error envelope
  }
  return oneLine(err.shortMessage || err.message || 'unknown error').slice(0, 200);
}

/**
 * Read-only listing of one type (and folder) via `sf org list metadata --json`.
 * @returns {Promise<{ok: true, members: object[]} | {ok: false, reason: string}>}
 */
export async function listOrgMembers(org, type, folder) {
  const args = ['org', 'list', 'metadata', '--metadata-type', type, '--json', '--target-org', org];
  if (folder) args.push('--folder', folder);
  let stdout;
  try {
    ({ stdout } = await execa('sf', args));
  } catch (err) {
    return { ok: false, reason: errorReason(err) };
  }
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: 'unreadable output from sf org list metadata' };
  }
  if (parsed?.status !== 0) return { ok: false, reason: oneLine(parsed?.message ?? 'sf org list metadata failed') };
  const { result } = parsed;
  if (Array.isArray(result)) return { ok: true, members: result };
  if (result && typeof result === 'object' && result.fullName) return { ok: true, members: [result] };
  return { ok: false, reason: 'unexpected result from sf org list metadata' };
}

function toList(members) {
  if (!members) return [];
  if (typeof members === 'string') return [members];
  return Array.from(members);
}

/** Flatten the delta into items with the query each one needs. */
function deltaItems(additive = {}, destructive = {}) {
  const items = [];
  for (const [change, map] of [['deploy', additive], ['delete', destructive]]) {
    for (const [type, members] of Object.entries(map || {})) {
      for (const name of toList(members)) {
        const item = { type, name, change, query: null, reason: null };
        if (name === '*') {
          item.reason = 'a wildcard member cannot be compared';
        } else if (FOLDER_TYPES.has(type)) {
          const slash = name.indexOf('/');
          if (slash <= 0) item.reason = 'folders are not compared';
          else item.query = { type, folder: name.slice(0, slash) };
        } else {
          item.query = { type, folder: null };
        }
        items.push(item);
      }
    }
  }
  return items;
}

async function listAll(org, items) {
  const keys = new Map();
  for (const it of items) {
    if (!it.query) continue;
    const key = `${it.query.type}\u0000${it.query.folder ?? ''}`;
    it.key = key;
    if (!keys.has(key)) keys.set(key, it.query);
  }
  const listings = new Map();
  const entries = [...keys.entries()];
  for (let i = 0; i < entries.length; i += LIST_CONCURRENCY) {
    await Promise.all(
      entries.slice(i, i + LIST_CONCURRENCY).map(async ([key, q]) => {
        const res = await listOrgMembers(org, q.type, q.folder);
        if (res.ok) res.byName = new Map(res.members.map((m) => [normName(m.fullName), m]));
        listings.set(key, res);
      }),
    );
  }
  return listings;
}

function openRecord(cacheDir, org, { create = true } = {}) {
  if (!cacheDir) return { db: null, error: 'no .sfdt directory to keep it in' };
  // The check only reads: it does not create a cache file that is not there.
  if (!create && !fs.existsSync(cachePath(cacheDir, org))) return { db: null, error: null };
  try {
    return { db: initCache(cacheDir, org), error: null };
  } catch (err) {
    return { db: null, error: oneLine(err.message) };
  }
}

/**
 * Compare each delta member with the org and the last recorded sync.
 *
 * @returns {Promise<{changed: object[], unverified: object[], notInOrg: object[], unchanged: object[]}>}
 */
export async function checkOverwrites({ org, additive, destructive, cacheDir }) {
  const items = deltaItems(additive, destructive);
  const listings = await listAll(org, items);
  const report = { changed: [], unverified: [], notInOrg: [], unchanged: [] };

  const { db, error: recordError } = openRecord(cacheDir, org, { create: false });
  const recordByType = new Map();
  const recordFor = (type) => {
    if (!db) return null;
    if (!recordByType.has(type)) {
      const byName = new Map();
      for (const rec of getRecordedMembers(db, type).values()) byName.set(normName(rec.name), rec);
      recordByType.set(type, byName);
    }
    return recordByType.get(type);
  };

  try {
    for (const it of items) {
      const base = { type: it.type, name: it.name, change: it.change };
      if (it.reason) {
        report.unverified.push({ ...base, reason: it.reason });
        continue;
      }
      const listing = listings.get(it.key);
      if (!listing.ok) {
        report.unverified.push({ ...base, reason: `the org could not list ${it.type}: ${listing.reason}` });
        continue;
      }
      const props = listing.byName.get(normName(it.name));
      if (!props) {
        if (listing.members.length === 0) {
          report.unverified.push({ ...base, reason: `the org listed no ${it.type} members, so it cannot tell whether this one exists` });
        } else {
          report.notInOrg.push(base);
        }
        continue;
      }
      const orgInfo = {
        orgLastModified: props.lastModifiedDate || null,
        orgLastModifiedBy: props.lastModifiedByName || null,
      };
      const orgMs = toMs(props.lastModifiedDate);
      if (!orgMs) {
        report.unverified.push({ ...base, ...orgInfo, reason: 'the org gives no last-modified date for it' });
        continue;
      }
      const recorded = db ? recordFor(it.type).get(normName(it.name)) : null;
      if (!recorded) {
        const reason = db || !recordError
          ? 'no recorded sync for it in this org'
          : `no recorded sync (the record could not be read: ${recordError})`;
        report.unverified.push({ ...base, ...orgInfo, reason });
        continue;
      }
      const rec = {
        recordedLastModified: recorded.lastModified,
        recordedLastModifiedBy: recorded.lastModifiedByName,
      };
      const recMs = toMs(recorded.lastModified);
      if (!recMs) {
        report.unverified.push({ ...base, ...orgInfo, ...rec, reason: 'the recorded sync has no usable date' });
        continue;
      }
      const userDiffers =
        recorded.lastModifiedById && props.lastModifiedById && recorded.lastModifiedById !== props.lastModifiedById;
      if (orgMs !== recMs || userDiffers) report.changed.push({ ...base, ...orgInfo, ...rec });
      else report.unchanged.push({ ...base, ...orgInfo, ...rec });
    }
  } finally {
    db?.close();
  }
  return report;
}

/** Block only in `block` mode, never on a validate-only run, and on anything not proven unchanged. */
export function decideOverwriteGuard(report, { mode, validateOnly = false } = {}) {
  const attention = report.changed.length + report.unverified.length;
  return { attention, block: mode === 'block' && !validateOnly && attention > 0 };
}

function memberText(m) {
  const who = m.orgLastModifiedBy ? ` by ${oneLine(m.orgLastModifiedBy)}` : '';
  const when = m.orgLastModified ? `last changed ${oneLine(m.orgLastModified)}${who}` : '';
  const del = m.change === 'delete' ? ' [would be deleted]' : '';
  return { label: `${oneLine(m.type)}:${oneLine(m.name)}${del}`, when };
}

function printList(list, line, print) {
  for (const m of list.slice(0, SHOW_MAX)) print.step(`  ${line(m)}`);
  if (list.length > SHOW_MAX) print.step(`  … and ${list.length - SHOW_MAX} more`);
}

function printReport(report, decision, { mode, validateOnly }, print) {
  const loud = decision.block ? print.error : print.warning;
  if (report.changed.length) {
    loud(`Overwrite guard: ${report.changed.length} member(s) changed in the org since the last recorded sync — deploying would overwrite those changes:`);
    printList(report.changed, (m) => {
      const d = memberText(m);
      const recBy = m.recordedLastModifiedBy ? ` by ${oneLine(m.recordedLastModifiedBy)}` : '';
      return `${d.label} — ${d.when} (recorded sync: ${oneLine(m.recordedLastModified)}${recBy})`;
    }, print);
  }
  if (report.unverified.length) {
    loud(`Overwrite guard: ${report.unverified.length} member(s) could not be compared with a recorded sync:`);
    printList(report.unverified, (m) => {
      const d = memberText(m);
      return `${d.label} — ${m.reason}${d.when ? ` (org: ${d.when})` : ''}`;
    }, print);
  }
  if (report.notInOrg.length) {
    const names = report.notInOrg.slice(0, SHOW_MAX).map((m) => memberText(m).label).join(', ');
    const more = report.notInOrg.length > SHOW_MAX ? ` … and ${report.notInOrg.length - SHOW_MAX} more` : '';
    print.info(`Overwrite guard: ${report.notInOrg.length} member(s) not found in the org (deployed as new): ${names}${more}`);
  }
  if (report.unchanged.length) {
    print.info(`Overwrite guard: ${report.unchanged.length} member(s) unchanged in the org since the last recorded sync.`);
  }
  if (!decision.attention) return;
  if (decision.block) {
    print.error(
      'Overwrite guard (block): deploy stopped — nothing was deployed. Bring the org changes into source first ' +
        '(for example `sf project retrieve start --metadata <Type:Name>`), or re-run with --overwrite-guard warn to deploy over them.',
    );
  } else if (mode === 'block' && validateOnly) {
    print.warning('Overwrite guard: validation only writes nothing, so it is not stopped. A real deploy would stop here.');
  } else if (mode === 'warn') {
    print.warning('Overwrite guard (warn): deploying anyway. Set deployment.smart.overwriteGuard to "block" (or pass --overwrite-guard block) to stop instead.');
  }
}

/**
 * Run the guard before a smart deploy and print what it found.
 * @returns {Promise<{mode: string, blocked: boolean, report?: object}>}
 */
export async function runOverwriteGuard({ config, org, prep, options = {}, print = defaultPrint }) {
  const mode = resolveOverwriteGuardMode(config, options);
  if (mode === 'off') return { mode, blocked: false };
  const validateOnly = !!options.dryRun;
  const cacheDir = config?._configDir ? path.join(config._configDir, 'cache') : null;
  print.info(`Overwrite guard (${mode}): comparing the delta with ${oneLine(org)} and the last recorded sync…`);
  const report = await checkOverwrites({ org, additive: prep.additive, destructive: prep.destructive, cacheDir });
  const decision = decideOverwriteGuard(report, { mode, validateOnly });
  printReport(report, decision, { mode, validateOnly }, print);
  return { mode, blocked: decision.block, report };
}

/**
 * After a successful (non-validate) smart deploy, record the date and user the
 * org now reports for each deployed member, and forget deleted members and
 * any deployed member it cannot read back — so the next deploy reports those
 * as unverified rather than trusting a stale record. Never throws: the deploy
 * already happened.
 *
 * @returns {Promise<{recorded: number, forgotten: number, failed: boolean}>}
 */
export async function recordDeploySync({ config, org, prep, print = defaultPrint }) {
  const cacheDir = config?._configDir ? path.join(config._configDir, 'cache') : null;
  try {
    const items = deltaItems(prep.additive, prep.destructive);
    const listings = await listAll(org, items.filter((it) => it.change === 'deploy'));
    const rows = [];
    const forget = [];
    let unreadable = 0;
    for (const it of items) {
      const listing = it.change === 'deploy' && it.query ? listings.get(it.key) : null;
      const props = listing?.ok ? listing.byName.get(normName(it.name)) : null;
      if (props && toMs(props.lastModifiedDate)) {
        rows.push({
          type: it.type,
          name: props.fullName,
          lastModified: props.lastModifiedDate,
          lastModifiedById: props.lastModifiedById || null,
          lastModifiedByName: props.lastModifiedByName || null,
        });
      } else {
        forget.push({ type: it.type, name: it.name });
        if (it.change === 'deploy') unreadable += 1;
      }
    }
    const { db, error } = openRecord(cacheDir, org);
    if (!db) {
      print.warning(`Overwrite guard: could not record this deploy (${error}); the next deploy will report these members as unverified.`);
      return { recorded: 0, forgotten: 0, failed: true };
    }
    try {
      recordMembers(db, rows, { metaKey: RECORD_META_KEY });
      forgetMembers(db, forget);
    } finally {
      db.close();
    }
    if (unreadable) {
      print.warning(`Overwrite guard: recorded ${rows.length} member(s); ${unreadable} could not be read back and will show as unverified next time.`);
    } else {
      print.info(`Overwrite guard: recorded the sync of ${rows.length} member(s).`);
    }
    return { recorded: rows.length, forgotten: forget.length, failed: false };
  } catch (err) {
    print.warning(`Overwrite guard: could not record this deploy (${oneLine(err.message)}); the next deploy may report these members as changed or unverified.`);
    return { recorded: 0, forgotten: 0, failed: true };
  }
}
