import { fetchLocalInventory, readOrgInventory } from './org-inventory.js';
import { diffInventories } from './org-diff.js';
import { hasNoFileOfItsOwn } from './shared-metadata-files.js';
import { compareContent } from './retrieve-diff.js';

const LOCAL = 'local';

/**
 * A child type whose members a local source keeps inside the file of their
 * parent and does not list one by one. Labels are listed.
 */
const listedOnlyByAnOrg = (type) => hasNoFileOfItsOwn(type) && type !== 'CustomLabel';

/**
 * One side of a comparison: its inventory, the types it does not cover (type →
 * why), and where the org says a member comes from. With `types`, an org is
 * asked for these types only, without their child types.
 */
export async function readSide(side, config, types = null) {
  if (side === LOCAL) return { inventory: await fetchLocalInventory(config), uncovered: new Map(), origins: new Map() };

  const read = await readOrgInventory(side, types ? { metadataTypes: types } : { withChildren: true });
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
 * With `content`, the members both sides hold are retrieved and their files
 * compared (src/lib/retrieve-diff.js): `both` then means the same content,
 * `different` that the files differ, and `not-compared`, with a `reason`, that
 * the member could not be compared. Without it `both` says only that both
 * sides have a member of that name, and `contentCompared` is false.
 *
 * @param {object} config - loaded sfdt config
 * @param {{ source?: string, target: string, content?: boolean }} options - org aliases; `local` for the project's source
 * @returns {Promise<{ date: string, source: string, target: string, contentCompared: boolean,
 *   items: Array<{ type: string, member: string, status: 'source-only'|'target-only'|'both'|'different'|'not-compared', origin?: 'managed'|'standard', reason?: string }>,
 *   notCompared: Array<{ type: string, reason: string }>,
 *   retrieveErrors?: Array<{ org: string, batch: string[], error: string }> }>} `origin` is set on a
 *   member that only one side has and that its org marks as standard or as part
 *   of a managed package.
 */
export async function runCompare(config, { source = LOCAL, target, content = false }) {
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

  let retrieveErrors = [];
  if (content) {
    const members = new Map();
    for (const item of items.filter((i) => i.status === 'both')) {
      if (!members.has(item.type)) members.set(item.type, new Set());
      members.get(item.type).add(item.member);
    }
    const compared = await compareContent(config, { left: source, right: target, members });
    retrieveErrors = compared.errors;
    for (const item of items.filter((i) => i.status === 'both')) {
      const answer = compared.results.get(`${item.type}:${item.member}`) ?? { status: 'not-compared', reason: 'the comparison gave no answer for it' };
      if (answer.status === 'same') continue;
      item.status = answer.status;
      if (answer.reason) item.reason = answer.reason;
    }
  }

  return {
    date: new Date().toISOString(),
    source,
    target,
    contentCompared: content,
    ...(retrieveErrors.length > 0 ? { retrieveErrors } : {}),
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
    different: count('different'),
    notCompared: count('not-compared'),
    fromTheOrgItself: items.filter((item) => item.origin).length,
  };
}
