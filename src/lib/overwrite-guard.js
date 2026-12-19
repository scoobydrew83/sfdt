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
 * Fails closed: `block` lets a member through only when it positively knows
 * it is safe — the org copy matches the recorded sync, or the member is
 * provably not in the org and has no recorded sync. Everything else is
 * "changed" or "unverified" (no record, no date, a type the org cannot list, a
 * listing that timed out or is not known to be complete, a record that cannot
 * be read), and `block` stops on it. It never deploys, retrieves or deletes
 * anything itself.
 */

export const OVERWRITE_GUARD_MODES = ['off', 'warn', 'block'];
export const DEFAULT_OVERWRITE_GUARD_MODE = 'warn';

/** Types whose listMetadata query needs a folder (Metadata API ListMetadataQuery.folder). */
export const FOLDER_TYPES = new Set(['Dashboard', 'Document', 'EmailTemplate', 'Report']);

/**
 * Types whose listing (`sf org list metadata`, i.e. Metadata API
 * listMetadata) is taken as complete: every member is user-created and listed,
 * so a member missing from a non-empty listing, with no recorded sync, is
 * provably not in the org. Any other type is "not known to be complete" and a
 * missing member is unverified, never "new". Left out on purpose:
 * - child types (the installed CLI's registry, source-deploy-retrieve
 *   metadataRegistry.json, nests them under a parent: CustomField, RecordType,
 *   ValidationRule, ListView, WebLink, CompactLayout, FieldSet,
 *   BusinessProcess, SharingReason, Index under CustomObject; CustomLabel,
 *   Workflow* and Sharing* rules, BotVersion, …) — CustomField is handled by
 *   name below;
 * - types with standard or built-in members that the listing may not return:
 *   CustomObject (handled by name below), Layout, Profile, CustomTab,
 *   CustomApplication, QuickAction, Group, FlexiPage, Settings;
 * - StandardValueSet and BotVersion, whose listMetadata the installed
 *   source-deploy-retrieve (connectionResolver) works around because it
 *   returns nothing.
 */
export const COMPLETE_LISTING_TYPES = new Set([
  'ApexClass',
  'ApexComponent',
  'ApexPage',
  'ApexTrigger',
  'AuraDefinitionBundle',
  'CustomMetadata',
  'ExternalServiceRegistration',
  'Flow',
  'GlobalValueSet',
  'LightningComponentBundle',
  'PermissionSet',
  'StaticResource',
]);

/** Custom object suffixes: custom object, custom metadata type, platform event, big object, external object. */
const CUSTOM_OBJECT_NAME = /__(c|mdt|e|b|x)$/i;
const CUSTOM_FIELD_NAME = /^[^.]+\.[^.]+__c$/i;

/** Default bound for one `sf org list metadata` call. */
export const DEFAULT_LIST_TIMEOUT_MS = 120_000;
/** Extra wait after the timeout before giving up on a call whose child processes keep its output open. */
const KILL_GRACE_MS = 2_000;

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
export async function listOrgMembers(org, type, folder, { timeoutMs = DEFAULT_LIST_TIMEOUT_MS } = {}) {
  const args = ['org', 'list', 'metadata', '--metadata-type', type, '--json', '--target-org', org];
  if (folder) args.push('--folder', folder);
  const timedOut = {
    ok: false,
    timedOut: true,
    reason: `sf org list metadata did not answer within ${Math.round(timeoutMs / 100) / 10} s`,
  };
  // execa's timeout kills `sf`, but a child process that keeps the output
  // open would still hold the call; the deadline below gives up on it.
  const sub = execa('sf', args, { timeout: timeoutMs });
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => {
      stopProcess(sub);
      resolve({ timedOut: true });
    }, timeoutMs + KILL_GRACE_MS);
  });
  let outcome;
  try {
    outcome = await Promise.race([
      Promise.resolve(sub).then((res) => ({ res }), (err) => ({ err })),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (outcome.timedOut || outcome.err?.timedOut) return timedOut;
  if (outcome.err) return { ok: false, reason: errorReason(outcome.err) };
  const stdout = outcome.res?.stdout;
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: 'unreadable output from sf org list metadata' };
  }
  if (parsed?.status !== 0) return { ok: false, reason: oneLine(parsed?.message ?? 'sf org list metadata failed') };
  const { result } = parsed;
  const usable = (m) => m && typeof m === 'object' && typeof m.fullName === 'string' && m.fullName;
  if (Array.isArray(result)) return { ok: true, members: result.filter(usable) };
  if (usable(result)) return { ok: true, members: [result] };
  return { ok: false, reason: 'unexpected result from sf org list metadata' };
}

function stopProcess(sub) {
  try {
    sub?.kill?.('SIGKILL');
    sub?.stdout?.destroy?.();
    sub?.stderr?.destroy?.();
  } catch {
    // already gone
  }
}

/**
 * Why a member missing from a non-empty listing of its type cannot be proven
 * new, or null when the listing is complete for it.
 */
export function listingGap(type, name) {
  if (type === 'CustomField') {
    return CUSTOM_FIELD_NAME.test(name)
      ? null
      : 'the org lists custom fields only, so a standard field missing from the listing cannot be proven new';
  }
  if (type === 'CustomObject') {
    return CUSTOM_OBJECT_NAME.test(name)
      ? null
      : 'it is a standard object, which the org listing does not reliably include, so it cannot be proven new';
  }
  if (COMPLETE_LISTING_TYPES.has(type) || FOLDER_TYPES.has(type)) return null;
  return `the org's listing of ${type} is not known to be complete, so a member missing from it cannot be proven new`;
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
          // The folder is everything before the last "/" (nested folders keep their path).
          const slash = name.lastIndexOf('/');
          const folder = name.slice(0, slash);
          if (slash < 0) item.reason = 'folders are not compared';
          else if (!folder || !name.slice(slash + 1) || folder.split('/').some((part) => !part)) {
            item.reason = 'the folder of this member cannot be determined from its name';
          } else item.query = { type, folder };
        } else {
          item.query = { type, folder: null };
        }
        items.push(item);
      }
    }
  }
  return items;
}

async function listAll(org, items, { timeoutMs = DEFAULT_LIST_TIMEOUT_MS } = {}) {
  const keys = new Map();
  for (const it of items) {
    if (!it.query) continue;
    const key = `${it.query.type}\u0000${it.query.folder ?? ''}`;
    it.key = key;
    if (!keys.has(key)) keys.set(key, it.query);
  }
  const listings = new Map();
  const entries = [...keys.entries()];
  // Once one call times out the org is not answering: do not queue more waits.
  let gaveUp = false;
  for (let i = 0; i < entries.length; i += LIST_CONCURRENCY) {
    await Promise.all(
      entries.slice(i, i + LIST_CONCURRENCY).map(async ([key, q]) => {
        if (gaveUp) {
          listings.set(key, { ok: false, reason: 'not listed because an earlier listing call timed out' });
          return;
        }
        const res = await listOrgMembers(org, q.type, q.folder, { timeoutMs });
        if (res.timedOut) gaveUp = true;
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
export async function checkOverwrites({ org, additive, destructive, cacheDir, timeoutMs = DEFAULT_LIST_TIMEOUT_MS }) {
  const items = deltaItems(additive, destructive);
  const listings = await listAll(org, items, { timeoutMs });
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
        // "Not in the org" needs proof: a complete listing without it, and no recorded sync.
        const gap = listingGap(it.type, it.name);
        const recorded = db ? recordFor(it.type).get(normName(it.name)) : null;
        if (listing.members.length === 0) {
          report.unverified.push({ ...base, reason: `the org listed no ${it.type} members, so it cannot tell whether this one exists` });
        } else if (gap) {
          report.unverified.push({ ...base, reason: gap });
        } else if (recorded) {
          report.changed.push({
            ...base,
            recordedLastModified: recorded.lastModified,
            recordedLastModifiedBy: recorded.lastModifiedByName,
            reason: 'it has a recorded sync but the org no longer lists it (deleted or renamed in the org)',
          });
        } else if (recordError) {
          report.unverified.push({ ...base, reason: `not in the org listing, but the record could not be read (${recordError}), so it cannot tell whether it was synced before` });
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
      const what = m.reason ? oneLine(m.reason) : d.when;
      const recWhen = m.recordedLastModified ? oneLine(m.recordedLastModified) : 'no date';
      return `${d.label} — ${what} (recorded sync: ${recWhen}${recBy})`;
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
    print.info(`Overwrite guard: ${report.notInOrg.length} member(s) not found in the org and never recorded, so there is nothing there to overwrite: ${names}${more}`);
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
export async function runOverwriteGuard({ config, org, prep, options = {}, print = defaultPrint, listTimeoutMs = DEFAULT_LIST_TIMEOUT_MS }) {
  const mode = resolveOverwriteGuardMode(config, options);
  if (mode === 'off') return { mode, blocked: false };
  const validateOnly = !!options.dryRun;
  const cacheDir = config?._configDir ? path.join(config._configDir, 'cache') : null;
  print.info(`Overwrite guard (${mode}): comparing the delta with ${oneLine(org)} and the last recorded sync…`);
  const report = await checkOverwrites({ org, additive: prep.additive, destructive: prep.destructive, cacheDir, timeoutMs: listTimeoutMs });
  const decision = decideOverwriteGuard(report, { mode, validateOnly });
  printReport(report, decision, { mode, validateOnly }, print);
  return { mode, blocked: decision.block, report };
}

/**
 * After a successful (non-validate) smart deploy, record the date and user the
 * org now reports for each deployed member, and forget deleted members. A
 * deployed member it cannot read back keeps a record with no date: the next
 * deploy then reports it as unverified (or as changed when the org no longer
 * lists it), never as new, until a pull or a deploy records it again. Never
 * throws: the deploy already happened.
 *
 * @returns {Promise<{recorded: number, unreadable: number, forgotten: number, failed: boolean}>}
 */
export async function recordDeploySync({ config, org, prep, print = defaultPrint, listTimeoutMs = DEFAULT_LIST_TIMEOUT_MS }) {
  const cacheDir = config?._configDir ? path.join(config._configDir, 'cache') : null;
  try {
    const items = deltaItems(prep.additive, prep.destructive);
    const listings = await listAll(org, items.filter((it) => it.change === 'deploy'), { timeoutMs: listTimeoutMs });
    const rows = [];
    const forget = [];
    let recorded = 0;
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
        recorded += 1;
      } else if (it.change === 'deploy' && it.query) {
        // Deployed, but the org's date could not be read: keep it known, without a date.
        rows.push({ type: it.type, name: it.name, lastModified: '', lastModifiedById: null, lastModifiedByName: null });
        unreadable += 1;
      } else {
        forget.push({ type: it.type, name: it.name });
      }
    }
    const { db, error } = openRecord(cacheDir, org);
    if (!db) {
      print.warning(`Overwrite guard: could not record this deploy (${error}); the next deploy will report these members as changed or unverified.`);
      return { recorded: 0, unreadable: 0, forgotten: 0, failed: true };
    }
    try {
      recordMembers(db, rows, { metaKey: RECORD_META_KEY });
      forgetMembers(db, forget);
    } finally {
      db.close();
    }
    if (unreadable) {
      print.warning(
        `Overwrite guard: recorded the sync of ${recorded} member(s); ${unreadable} could not be read back from the org. ` +
          'They are kept without a date, so the next deploy reports them as unverified (or as changed if the org no longer lists them) until a pull or a deploy records them.',
      );
    } else {
      print.info(`Overwrite guard: recorded the sync of ${recorded} member(s).`);
    }
    return { recorded, unreadable, forgotten: forget.length, failed: false };
  } catch (err) {
    print.warning(`Overwrite guard: could not record this deploy (${oneLine(err.message)}); the next deploy may report these members as changed or unverified.`);
    return { recorded: 0, unreadable: 0, forgotten: 0, failed: true };
  }
}
