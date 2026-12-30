import { loadConfig } from './config.js';
import { fetchLocalInventory } from './org-inventory.js';
import { readSide } from './compare-run.js';
import { compareContent } from './retrieve-diff.js';
import { hasNoFileOfItsOwn, sharedFileOf } from './shared-metadata-files.js';
import { FOLDER_TYPES, listingGap } from './overwrite-guard.js';
import { orgTracksSource } from './source-tracking.js';
import { NOT_COMPARED } from './drift-status.js';

const COMPARED = ['same', 'different'];

/**
 * Whether a component that only the org has is reported. The org's listing
 * must hold nothing but components made by its users (`listingGap`): standard
 * list views, layouts and the like carry no mark and would be reported on
 * every org. A report, dashboard, document or email template must also be
 * inside a folder the local source holds, because an org brings reports and
 * folders of its own.
 */
function isReportedWhenOnlyInOrg(type, name, localNames) {
  if (listingGap(type, name)) return false;
  if (!FOLDER_TYPES.has(type)) return true;
  const inner = name.replace(/\/$/, '');
  const cut = inner.lastIndexOf('/');
  if (cut < 0) return false;
  const folder = inner.slice(0, cut);
  return [...localNames].some((held) => held === folder || held.startsWith(`${folder}/`));
}

/**
 * Drift between the local source and an org that has no source tracking.
 *
 * Everything the local source holds is retrieved from the org into a throwaway
 * project and compared file by file (src/lib/retrieve-diff.js), and the org is
 * asked to list the metadata types the local source uses. Nothing is written
 * into the project.
 *
 * `drift` of a component, in the direction `pull` (`deploy` swaps Added and
 * Deleted):
 * - `Modified`: both sides hold it and the files differ.
 * - `Added`: only the org has it. Standard components and those of a managed
 *   package are left out, and so is what `isReportedWhenOnlyInOrg` refuses.
 * - `Deleted`: only the local source has it. That is said only where a
 *   listing of the org proves it (`listingGap` in src/lib/overwrite-guard.js).
 * - `Not compared`, with a `reason`: a Profile or permission set, a folder, a
 *   component the retrieve did not return, and, under the name `*`, a type the
 *   org could not list, so that what only the org has of it is not known.
 *
 * A component kept inside the file of a parent (a label) is covered by the
 * comparison of that file and is not reported by itself.
 *
 * @param {object} config - loaded sfdt config
 * @param {string} org - org alias
 * @param {{ direction?: 'pull'|'deploy' }} [options]
 * @returns {Promise<{ components: Array<{ name: string, type: string, drift: string, reason?: string }> }>}
 */
export async function driftByContent(config, org, { direction = 'pull' } = {}) {
  const local = await fetchLocalInventory(config);
  if (local.size === 0) throw new Error('The local source holds no metadata, so there is nothing to compare.');
  const [onlyLocal, onlyOrg] = direction === 'deploy' ? ['Added', 'Deleted'] : ['Deleted', 'Added'];

  const inOrg = await readSide(org, config, [...local.keys()]);
  const { results } = await compareContent(config, { left: 'local', right: org, members: local });

  const components = [];
  const put = (type, name, drift, reason) => components.push({ name, type, drift, ...(reason ? { reason } : {}) });

  for (const [type, names] of local) {
    const listed = inOrg.uncovered.has(type) ? null : (inOrg.inventory.get(type) ?? new Set());
    for (const name of names) {
      const answer = results.get(`${type}:${name}`) ?? { status: 'not-compared', reason: 'the comparison gave no answer for it' };
      if (answer.status === 'same') continue;
      if (answer.status === 'different') put(type, name, 'Modified');
      else if (hasNoFileOfItsOwn(type) && COMPARED.includes(results.get(sharedFileOf(type, name))?.status)) continue;
      else if (listed && !listed.has(name) && !listingGap(type, name)) put(type, name, onlyLocal);
      else put(type, name, NOT_COMPARED, answer.reason);
    }
  }
  for (const [type, names] of inOrg.inventory) {
    if (!local.has(type)) continue;
    for (const name of names) {
      if (local.get(type).has(name) || inOrg.origins.has(`${type}:${name}`)) continue;
      if (isReportedWhenOnlyInOrg(type, name, local.get(type))) put(type, name, onlyOrg);
    }
  }
  for (const [type, reason] of inOrg.uncovered) put(type, '*', NOT_COMPARED, `${reason}, so what only the org has is not known`);

  components.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  return { components };
}

const oneLine = (text) => String(text ?? '').replace(/[\t\r\n]+/g, ' ');

/** For scripts/ops/drift.sh: prints `tracked`, `untracked` or `unknown` for an org. */
export async function printTracking(org) {
  const tracks = await orgTracksSource(org);
  console.log(tracks === null ? 'unknown' : tracks ? 'tracked' : 'untracked');
}

/**
 * For scripts/ops/drift.sh: prints one line per component of `driftByContent`,
 * as `drift<TAB>type<TAB>name<TAB>reason`, for the project the script runs in.
 */
export async function printContentDrift(org, direction) {
  const config = await loadConfig(process.env.SFDT_PROJECT_ROOT || undefined);
  const { components } = await driftByContent(config, org, { direction });
  for (const c of components) console.log([c.drift, c.type, c.name, c.reason ?? ''].map(oneLine).join('\t'));
}
