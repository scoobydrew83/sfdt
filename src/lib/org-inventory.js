import path from 'path';
import { execa } from 'execa';
import { glob } from 'glob';
import { getMetadataType, getMemberName } from './metadata-mapper.js';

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

/**
 * Fetch inventory from a Salesforce org via sf CLI.
 * Batches metadata type queries in groups of BATCH_SIZE.
 *
 * @param {string} orgAlias
 * @param {object|null} _config - reserved for future use
 * @param {object} [options]
 * @param {boolean} [options.withDates] - emit Map<name, lastModifiedDate> values
 * @param {string[]|null} [options.metadataTypes] - when a non-empty array,
 *   restricts the inventory to these xmlNames instead of querying every type
 *   exposed by the org (`sf org list metadata-types`).
 * @param {function} [options.onUnlisted] - called with `{ types, total, message }`
 *   when some of the `total` types could not be listed: they are missing from
 *   the inventory, which is not the same as having no members. Whoever passes it
 *   reports them; without it a warning is printed.
 */
export async function fetchOrgInventory(
  orgAlias,
  _config,
  { withDates = false, metadataTypes = null, onUnlisted } = {},
) {
  const types = Array.isArray(metadataTypes) && metadataTypes.length > 0
    ? metadataTypes
    : await listMetadataTypes(orgAlias);
  const inventory = new Map();
  const failedTypes = [];

  for (let i = 0; i < types.length; i += BATCH_SIZE) {
    const batch = types.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (type) => {
        const members = await listMetadataMembers(orgAlias, type);
        if (members === null) {
          failedTypes.push(type);
          return;
        }
        if (members.length > 0) {
          if (withDates) {
            inventory.set(type, new Map(members.map((m) => [m.name, m.lastModifiedDate])));
          } else {
            inventory.set(type, new Set(members.map((m) => m.name)));
          }
        }
      }),
    );
  }

  if (failedTypes.length > 0) {
    // Strip CR/LF from externally-derived values (metadata type names, org
    // alias) before logging so they cannot forge additional log lines.
    const oneLine = (s) => String(s).replace(/\n/g, ' ').replace(/\r/g, ' ');
    const shown = oneLine(failedTypes.slice(0, 10).join(', '));
    const more = failedTypes.length > 10 ? ` (+${failedTypes.length - 10} more)` : '';
    const safeAlias = oneLine(orgAlias);
    const message = `could not list ${failedTypes.length} metadata type(s) from ${safeAlias}: ${shown}${more}`;
    if (onUnlisted) onUnlisted({ types: failedTypes, total: types.length, message });
    else console.warn(`Warning: ${message}. Inventory may be incomplete.`);
  }

  return inventory;
}

/**
 * Fetch inventory from local source files via glob.
 */
export async function fetchLocalInventory(config) {
  const sourcePath = config.defaultSourcePath ?? 'force-app/main/default';
  const root = config._projectRoot ?? process.cwd();
  const absSource = path.join(root, sourcePath);

  const files = await glob('**/*', {
    cwd: absSource,
    nodir: true,
    absolute: false,
  });

  const inventory = new Map();

  for (const file of files) {
    const type = getMetadataType(file);
    if (type === 'SKIP' || type === 'UNKNOWN') continue;
    const member = getMemberName(file, type);
    if (!inventory.has(type)) inventory.set(type, new Set());
    inventory.get(type).add(member);
  }

  return inventory;
}

/**
 * List every metadata type exposed by an org (`sf org list metadata-types`).
 * Throws on sf CLI failure — callers surface the error rather than
 * fabricating an empty type list.
 *
 * @param {string} orgAlias
 * @returns {Promise<string[]>} xmlNames
 */
export async function listMetadataTypes(orgAlias) {
  const result = await execa('sf', [
    'org',
    'list',
    'metadata-types',
    '--json',
    '--target-org',
    orgAlias,
  ]);
  const parsed = JSON.parse(result.stdout);
  return (parsed.result?.metadataObjects ?? []).map((obj) => obj.xmlName);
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
  try {
    const result = await execa('sf', [
      'org',
      'list',
      'metadata',
      '--metadata-type',
      metadataType,
      '--json',
      '--target-org',
      orgAlias,
    ]);
    const parsed = JSON.parse(result.stdout);
    return (parsed.result ?? []).map((item) => ({
      name: item.fullName,
      lastModifiedDate: item.lastModifiedDate ?? '',
    }));
  } catch {
    // Some metadata types are not listable; null lets the caller distinguish
    // "failed to list" from "type has no members" and report the gap.
    return null;
  }
}
