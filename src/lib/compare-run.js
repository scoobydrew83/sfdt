import { fetchLocalInventory, readOrgInventory } from './org-inventory.js';
import { diffInventories } from './org-diff.js';
import { hasNoFileOfItsOwn } from './shared-metadata-files.js';

const LOCAL = 'local';

/**
 * A child type whose members a local source keeps inside the file of their
 * parent and does not list one by one. Labels are listed.
 */
const listedOnlyByAnOrg = (type) => hasNoFileOfItsOwn(type) && type !== 'CustomLabel';

/**
 * One side of a comparison: its inventory, the types it does not cover (type →
 * why), and where the org says a member comes from.
 */
async function readSide(side, config) {
  if (side === LOCAL) return { inventory: await fetchLocalInventory(config), uncovered: new Map(), origins: new Map() };

  const read = await readOrgInventory(side, { withChildren: true });
  const inventory = new Map([...read.inventory].map(([type, members]) => [type, new Set(members)]));
  for (const [type, folders] of read.folderEntries) {
    if (!inventory.has(type)) inventory.set(type, new Set());
    for (const folder of folders) inventory.get(type).add(folder);
  }
  const uncovered = new Map();
  for (const type of read.failed) uncovered.set(type, `could not be listed in ${side}`);
  for (const type of read.unlistable) uncovered.set(type, `${side} cannot list this type`);
  for (const { type, folder } of read.folders) uncovered.set(type, `its folder ${folder} could not be listed in ${side}`);
  return { inventory, uncovered, origins: read.origins };
}

const without = (inventory, types) => new Map([...inventory].filter(([type]) => !types.has(type)));

/**
 * Compare the metadata of two orgs, or of the local source and an org, by name.
 *
 * Both sides must cover a type for it to be compared: a type one side could
 * not list, or does not list member by member, would show every member of the
 * other side as one-sided. Such a type is left out of `items` and named in
 * `notCompared`.
 *
 * @param {object} config - loaded sfdt config
 * @param {{ source?: string, target: string }} options - org aliases; `local` for the project's source
 * @returns {Promise<{ date: string, source: string, target: string, contentCompared: boolean,
 *   items: Array<{ type: string, member: string, status: 'source-only'|'target-only'|'both', origin?: 'managed'|'standard' }>,
 *   notCompared: Array<{ type: string, reason: string }> }>} `origin` is set on a
 *   member that only one side has and that its org marks as standard or as part
 *   of a managed package.
 */
export async function runCompare(config, { source = LOCAL, target }) {
  const [from, to] = await Promise.all([readSide(source, config), readSide(target, config)]);

  const skipped = new Map([...from.uncovered, ...to.uncovered]);
  if (source === LOCAL || target === LOCAL) {
    const org = source === LOCAL ? to : from;
    for (const type of org.inventory.keys()) {
      if (listedOnlyByAnOrg(type)) skipped.set(type, 'a local source keeps it in the file of its parent and does not list it');
    }
  }

  const items = diffInventories(without(from.inventory, skipped), without(to.inventory, skipped));
  for (const item of items) {
    const origins = item.status === 'source-only' ? from.origins : item.status === 'target-only' ? to.origins : null;
    const origin = origins?.get(`${item.type}:${item.member}`);
    if (origin) item.origin = origin;
  }

  return {
    date: new Date().toISOString(),
    source,
    target,
    contentCompared: false,
    items,
    notCompared: [...skipped].map(([type, reason]) => ({ type, reason })).sort((a, b) => a.type.localeCompare(b.type)),
  };
}

/** The counts a comparison is summed up with. */
export function compareCounts(items) {
  const count = (status) => items.filter((item) => item.status === status).length;
  return {
    sourceOnly: count('source-only'),
    targetOnly: count('target-only'),
    both: count('both'),
    fromTheOrgItself: items.filter((item) => item.origin).length,
  };
}
