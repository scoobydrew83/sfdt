import path from 'path';
import { execa } from './exec.js';
import { buildSourceInventory } from './source-inventory.js';
import { query } from './org-query.js';

const BATCH_SIZE = 5;

/**
 * Fetch metadata member inventory from an org or local source.
 * @param {string} source - Org alias or 'local'
 * @param {object} config - Loaded sfdt config
 * @returns {Promise<Map<string, Set<string>>>} Map of type → Set of member names
 */
export async function fetchInventory(source, config, options = {}) {
  if (source === 'local') return fetchLocalInventory(config);
  return fetchOrgInventory(source, config, options);
}

const FOLDER_TYPES = { Report: 'ReportFolder', Dashboard: 'DashboardFolder', Document: 'DocumentFolder', EmailTemplate: 'EmailFolder' };

const NESTED_FOLDER_TYPES = ['Report', 'Dashboard'];

/** True for a folder of a foldered type, as an inventory names it: `Sales/` for reports and dashboards, `Mail` for the others. */
export const isFolderMember = (type, member) => Object.hasOwn(FOLDER_TYPES, type) && (member.endsWith('/') || !member.includes('/'));

async function inBatches(items, run) {
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    await Promise.all(items.slice(i, i + BATCH_SIZE).map(run));
  }
}

/**
 * Where a listed member comes from, as far as the org says: `managed` for a
 * member of a namespace or of an installed package, `standard` for a standard
 * object (the one kind of CustomObject listed without an id) and for the
 * namespace `standard`, and for a folder without an id (`unfiled$public`).
 * Standard list views, layouts and profiles carry no mark in the listing and
 * get none here.
 */
function originOf(type, row) {
  if (row.namespacePrefix === 'standard' || ((type === 'CustomObject' || type.endsWith('Folder')) && !row.id)) return 'standard';
  if (row.namespacePrefix || String(row.manageableState ?? '').startsWith('installed')) return 'managed';
  return null;
}

/**
 * The path of every Report and Dashboard folder that has a parent, by its own
 * name: `sf org list metadata` names a nested folder without its parents, and
 * lists its members under their full path only when asked with that path.
 */
async function nestedFolderPaths(orgAlias) {
  const folders = await query(orgAlias, "SELECT Id, DeveloperName, ParentId, Type FROM Folder WHERE Type IN ('Report', 'Dashboard')", { strict: true });
  const byId = new Map(folders.map((folder) => [folder.Id, folder]));
  const pathOf = (folder, seen = new Set()) => {
    const parent = byId.get(folder.ParentId);
    if (!parent || seen.has(folder.Id)) return folder.DeveloperName;
    return `${pathOf(parent, seen.add(folder.Id))}/${folder.DeveloperName}`;
  };
  const paths = new Map();
  for (const folder of folders) {
    if (folder.ParentId) paths.set(`${folder.Type}:${folder.DeveloperName}`, pathOf(folder));
  }
  return paths;
}

/**
 * Read the inventory of an org and what could not be read of it.
 *
 * The members of a type that lives in folders (Report, Dashboard, Document,
 * EmailTemplate, and any other type the org marks `inFolder`) are listed folder
 * by folder: without `--folder` the org lists none of them. A folder itself is
 * not a member. With `withChildren`, the child types of the org's types
 * (CustomField, ListView, WorkflowAlert, ...) are listed as well. Never more
 * than BATCH_SIZE listings run side by side.
 *
 * @param {string} orgAlias
 * @param {object} [options]
 * @param {boolean} [options.withDates] - the values of `inventory` are Map<name, lastModifiedDate>
 * @param {string[]|null} [options.metadataTypes] - list these types only, as named
 * @param {boolean} [options.withChildren] - also list child types; only without `metadataTypes`
 * @returns {Promise<{ inventory: Map, total: number, failed: string[], unlistable: string[],
 *   folders: Array<{type: string, folder: string}>, origins: Map<string, 'managed'|'standard'> }>}
 *   `failed`: types that could not be asked for. `unlistable`: types the org
 *   answered it cannot list. `folders`: folders whose members could not be
 *   listed. `origins`: `Type:name` of the members the org marks as managed or standard.
 *   `folderEntries`: per type, the org's own folders as a local source
 *   inventory names them (`X9Folder/` for a report or dashboard folder).
 */
export async function readOrgInventory(orgAlias, { withDates = false, metadataTypes = null, withChildren = false } = {}) {
  const named = Array.isArray(metadataTypes) && metadataTypes.length > 0;
  const described = named ? [] : await describeMetadataTypes(orgAlias);
  const types = named
    ? metadataTypes
    : [...new Set(described.flatMap((type) => [type.xmlName, ...(withChildren ? type.childXmlNames : [])]))];
  const folderTypeOf = (type) =>
    FOLDER_TYPES[type] ?? (described.some((d) => d.xmlName === type && d.inFolder) ? `${type}Folder` : undefined);

  const inventory = new Map();
  const origins = new Map();
  const failed = [];
  const unlistable = [];
  const folders = [];
  const add = (type, rows) => {
    if (rows.length === 0) return;
    if (!inventory.has(type)) inventory.set(type, withDates ? new Map() : new Set());
    for (const row of rows) {
      if (withDates) inventory.get(type).set(row.name, row.lastModifiedDate);
      else inventory.get(type).add(row.name);
      if (row.origin) origins.set(`${type}:${row.name}`, row.origin);
    }
  };
  const notListed = (type, answer) => (answer.fault ? unlistable : failed).push(type);

  await inBatches(types.filter((type) => !folderTypeOf(type)), async (type) => {
    const answer = await listRows(orgAlias, type);
    if (answer.rows) add(type, answer.rows);
    else notListed(type, answer);
  });

  const walks = [];
  await inBatches(types.filter(folderTypeOf), async (type) => {
    const answer = await listRows(orgAlias, folderTypeOf(type));
    if (answer.rows) walks.push(...answer.rows.map((row) => ({ type, folder: row.name, standard: row.origin === 'standard' })));
    else notListed(type, answer);
  });
  if (walks.some(({ type }) => NESTED_FOLDER_TYPES.includes(type))) {
    try {
      const paths = await nestedFolderPaths(orgAlias);
      for (const walk of walks) walk.folder = paths.get(`${walk.type}:${walk.folder}`) ?? walk.folder;
    } catch {
      // GUARD(test: test/lib/org-inventory-coverage.test.js::U100: when the paths of nested report folders cannot be read): a member of a nested folder would be listed under a name no retrieve returns
      for (const type of NESTED_FOLDER_TYPES.filter((nested) => walks.some((walk) => walk.type === nested))) failed.push(type);
      walks.splice(0, walks.length, ...walks.filter(({ type }) => !NESTED_FOLDER_TYPES.includes(type)));
    }
  }
  await inBatches(walks, async ({ type, folder }) => {
    const answer = await listRows(orgAlias, type, folder);
    if (answer.rows) add(type, answer.rows);
    else folders.push({ type, folder });
  });

  const folderEntries = new Map();
  for (const { type, folder, standard } of walks) {
    if (standard) continue;
    if (!folderEntries.has(type)) folderEntries.set(type, []);
    folderEntries.get(type).push(NESTED_FOLDER_TYPES.includes(type) ? `${folder}/` : folder);
  }

  const inOrder = (list) => types.filter((type) => list.includes(type));
  return { inventory, total: types.length, failed: inOrder(failed), unlistable: inOrder(unlistable), folders, origins, folderEntries };
}

// GUARD(test: test/lib/org-inventory.test.js::a line break in a type name or org alias cannot forge a log line): a line break in a name could forge a log line
const oneLine = (s) => String(s).replace(/\n/g, ' ').replace(/\r/g, ' ');

const shortList = (names) => oneLine(names.slice(0, 10).join(', ')) + (names.length > 10 ? ` (+${names.length - 10} more)` : '');

/** One sentence for what `readOrgInventory` did not cover; empty when it covered everything. */
export function notCoveredMessage({ failed, unlistable, folders }, orgAlias) {
  const parts = [];
  if (failed.length > 0) parts.push(`could not list ${failed.length} metadata type(s) from ${oneLine(orgAlias)}: ${shortList(failed)}`);
  if (unlistable.length > 0) parts.push(`the org cannot list ${unlistable.length} metadata type(s): ${shortList(unlistable)}`);
  if (folders.length > 0) parts.push(`could not list ${folders.length} folder(s): ${shortList(folders.map((f) => `${f.type} in ${f.folder}`))}`);
  return parts.join('; ');
}

/**
 * Fetch inventory from a Salesforce org via sf CLI (`readOrgInventory`).
 *
 * @param {string} orgAlias
 * @param {object|null} _config - reserved for future use
 * @param {object} [options]
 * @param {boolean} [options.withDates] - emit Map<name, lastModifiedDate> values
 * @param {string[]|null} [options.metadataTypes] - when a non-empty array,
 *   restricts the inventory to these xmlNames instead of querying every type
 *   exposed by the org (`sf org list metadata-types`).
 * @param {boolean} [options.withChildren] - also list the child types
 * @param {function} [options.onUnlisted] - called with `{ types, total, message,
 *   failed, unlistable, folders }` when something could not be listed: it is
 *   missing from the inventory, which is not the same as having no members.
 *   `types` holds the `failed` and the `unlistable` types, of `total` asked for.
 *   Whoever passes it reports them; without it a warning is printed.
 * @param {Map} [options.origins] - filled with the `origins` of `readOrgInventory`
 */
export async function fetchOrgInventory(
  orgAlias,
  _config,
  { withDates = false, metadataTypes = null, withChildren = false, onUnlisted, origins } = {},
) {
  const read = await readOrgInventory(orgAlias, { withDates, metadataTypes, withChildren });
  for (const [member, origin] of read.origins) origins?.set(member, origin);

  const message = notCoveredMessage(read, orgAlias);
  if (message) {
    const { failed, unlistable, folders, total } = read;
    if (onUnlisted) onUnlisted({ types: [...failed, ...unlistable], total, message, failed, unlistable, folders });
    else console.warn(`Warning: ${message}. Inventory may be incomplete.`);
  }

  return read.inventory;
}

/**
 * Fetch inventory from local source files. Types and members come from the
 * Salesforce metadata registry (src/lib/source-inventory.js), so a local type
 * is never missing from the inventory only because sfdt had no row for it.
 */
export async function fetchLocalInventory(config) {
  const sourcePath = config.defaultSourcePath ?? 'force-app/main/default';
  const root = config._projectRoot ?? process.cwd();
  const { inventory } = await buildSourceInventory(path.join(root, sourcePath), { projectRoot: root });
  return inventory;
}

/**
 * The metadata types an org exposes (`sf org list metadata-types`), with what
 * the inventory needs of each. Throws on sf CLI failure — callers surface the
 * error rather than fabricating an empty type list.
 *
 * @param {string} orgAlias
 * @returns {Promise<Array<{ xmlName: string, inFolder: boolean, childXmlNames: string[] }>>}
 */
export async function describeMetadataTypes(orgAlias) {
  const result = await execa('sf', [
    'org',
    'list',
    'metadata-types',
    '--json',
    '--target-org',
    orgAlias,
  ]);
  const parsed = JSON.parse(result.stdout);
  return (parsed.result?.metadataObjects ?? []).map((obj) => ({
    xmlName: obj.xmlName,
    inFolder: obj.inFolder === true,
    childXmlNames: Array.isArray(obj.childXmlNames) ? obj.childXmlNames : [],
  }));
}

/**
 * List every metadata type exposed by an org.
 *
 * @param {string} orgAlias
 * @returns {Promise<string[]>} xmlNames
 */
export async function listMetadataTypes(orgAlias) {
  return (await describeMetadataTypes(orgAlias)).map((type) => type.xmlName);
}

const parsed = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * One `sf org list metadata` call.
 *
 * @returns {Promise<{ rows: Array<{name: string, lastModifiedDate: string, origin: string|null}> }|{ fault: string|null }>}
 *   `fault` is the code of a fault the Metadata API answered with (`sf:INVALID_TYPE`):
 *   the org cannot list the type. It is null when the listing failed another way.
 */
async function listRows(orgAlias, metadataType, folder) {
  const args = ['org', 'list', 'metadata', '--metadata-type', metadataType, ...(folder ? ['--folder', folder] : []), '--json', '--target-org', orgAlias];
  try {
    const result = await execa('sf', args);
    const rows = JSON.parse(result.stdout).result ?? [];
    return {
      rows: rows.map((item) => ({ name: item.fullName, lastModifiedDate: item.lastModifiedDate ?? '', origin: originOf(metadataType, item) })),
    };
  } catch (err) {
    const name = parsed(err?.stdout)?.name;
    return { fault: typeof name === 'string' && name.startsWith('sf:') ? name : null };
  }
}

/**
 * List the members of one metadata type in an org (`sf org list metadata`).
 * Returns null when the type could not be listed (not-listable type, org
 * unreachable) so callers can distinguish "failed" from "empty".
 *
 * @param {string} orgAlias
 * @param {string} metadataType
 * @returns {Promise<Array<{name: string, lastModifiedDate: string}>|null>}
 */
export async function listMetadataMembers(orgAlias, metadataType) {
  const { rows } = await listRows(orgAlias, metadataType);
  // GUARD(test: test/lib/org-inventory.test.js::U159: a caller that asks is told, and told how many were asked for; the others): a failed listing must not look like an empty type
  return rows ? rows.map(({ name, lastModifiedDate }) => ({ name, lastModifiedDate })) : null;
}

/**
 * `sfdt scan`: the inventory of an org with its child types, and what could
 * not be listed.
 *
 * @returns {Promise<{ timestamp: string, org: string, inventory: Object<string, string[]>,
 *   summary: { totalTypes: number, totalMembers: number },
 *   notCovered: { failed: string[], unlistable: string[], folders: Array<{type: string, folder: string}> } }>}
 */
export async function scanOrg(orgAlias) {
  const { inventory, failed, unlistable, folders } = await readOrgInventory(orgAlias, { withChildren: true });
  return {
    timestamp: new Date().toISOString(),
    org: orgAlias,
    inventory: Object.fromEntries([...inventory.entries()].map(([type, members]) => [type, [...members]])),
    summary: {
      totalTypes: inventory.size,
      totalMembers: [...inventory.values()].reduce((n, members) => n + members.size, 0),
    },
    notCovered: { failed, unlistable, folders },
  };
}
