import { isUnitTestPath, readSourceComponents } from './metadata-registry.js';
import { showControlChars } from './control-chars.js';

/**
 * The last step before a member is listed as deleted.
 *
 * A destructive manifest deletes from an org, so a member is listed only when
 * nothing at the head ref can be that component. Three questions are asked of
 * every candidate, and one "yes" keeps it out of the manifest:
 *
 * 1. Does the Salesforce library still find a component of that type and name?
 *    The source at the head ref is read three ways: file by file, as whole
 *    directories the way `sf project deploy` reads them, and as whole
 *    directories without the files .forceignore names. A parent is found when
 *    one of its children is (an object by its field), a folder when it still
 *    holds a member. Where the library cannot tell which children a parent
 *    has (an object kept outside `objects/`), no child of that parent is
 *    decided.
 * 2. Does a file at the head ref end with the path of a file the candidate
 *    lost (`card/card.js`, `Account/fields/Tier__c.field-meta.xml`)? Then the
 *    component may only have moved, to a place where the library names it
 *    differently or cannot place it: its name cannot be decided. A file the
 *    library reads as a component of another type does not count.
 * 3. Could the library not read the head ref at all? Then nothing is decided.
 * 4. Is there a package directory git could not list at the head ref
 *    (`unlisted`)? Then nothing is decided either: it may hold any of them.
 *
 * Names are compared the way an org compares them: without regard to case,
 * URL-encoding or Unicode form, and without the project's namespace prefix.
 *
 * One exception, on purpose: files left in a bundle folder this change removed
 * every deployable file from (a Jest test, a file .forceignore names) are no
 * proof that the bundle of that folder still exists, and do not hold it back.
 * For every other candidate they are read like any other file.
 *
 * Every candidate that is kept comes back in `notDeleted` with its reason, so
 * a real deletion is never held back in silence.
 */

const RANK = { found: 1, inFile: 2, child: 3, folder: 4, doubt: 5 };

const NAMESPACE = /^[A-Za-z][A-Za-z0-9_]{0,14}$/;

/**
 * The keys two names are compared by. Metadata API names do not depend on
 * case, and a name may be written URL-encoded (`%28` for a bracket) or in
 * either Unicode form. In a project with a namespace, `ns__Name` and `Name`
 * are one component of the org, wherever the prefix stands in the name
 * (`ns__Obj__c.ns__Field__c`, `Obj__c-ns__Layout`, `Folder/ns__Report`).
 *
 * @param {string} [namespace] - The `namespace` of sfdx-project.json
 */
export function createNameKeys(namespace) {
  const prefix =
    typeof namespace === 'string' && NAMESPACE.test(namespace)
      ? new RegExp(`(^|[./-])${namespace.toLowerCase()}__`, 'g')
      : null;
  const nameKey = (name) => {
    let plain = name;
    try {
      plain = decodeURIComponent(name);
    } catch {
      // GUARD(test: test/lib/deletion-safeguard.test.js::U011: compares names without case, URL-encoding or Unicode form): a literal percent sign is not URL-encoding and must not throw
    }
    plain = plain.normalize('NFC').toLowerCase();
    return prefix ? plain.replace(prefix, '$1') : plain;
  };
  return { nameKey, memberKey: (type, member) => `${type}\n${nameKey(member)}` };
}

/**
 * @param {Array<{ type: string, member: string, folder?: boolean, bundleFolder?: string|null, file?: string, tail?: string, nameInDoubt?: string|null, parent?: {type: string, member: string}|null }>} candidates -
 *   Members whose files this change removed, with the removed file each was read from
 * @param {object} context
 * @param {{ resolve: Function, problem: Function }} context.head - Resolver over `headFiles`
 * @param {string[]} context.headFiles - Every source file at the head ref
 * @param {Array<{ type: string, member: string, file?: string }>} [context.headMembers] -
 *   Members the head ref holds inside files (the labels of every CustomLabels file)
 * @param {{ denies: (filePath: string) => boolean }} context.forceIgnore
 * @param {{ nameKey: Function, memberKey: Function }} context.keys - See createNameKeys
 * @param {string[]} [context.unlisted] - One sentence part for each package directory whose
 *   files at the head ref are not in `headFiles` because git could not list them
 * @param {Function} [context.read] - Reads a file list as source directories (readSourceComponents)
 * @returns {{
 *   deleted: Array<{ type: string, member: string }>,
 *   notDeleted: Array<{ type: string, member: string, code: string, reason: string, path: string|null }>,
 * }}
 */
export function decideDeletions(
  candidates,
  { head, headFiles, headMembers = [], forceIgnore, keys, read = readSourceComponents, unlisted = [] },
) {
  const { nameKey, memberKey } = keys;
  const deleted = [];
  const notDeleted = [];
  if (candidates.length === 0) return { deleted, notDeleted };

  const groups = new Map();
  for (const candidate of candidates) {
    const key = memberKey(candidate.type, candidate.member);
    if (!groups.has(key)) groups.set(key, { type: candidate.type, members: new Set(), folder: false, entries: [] });
    const group = groups.get(key);
    group.members.add(candidate.member);
    group.folder ||= Boolean(candidate.folder);
    group.entries.push(candidate);
  }
  const folderKey = (group) => `${memberKey(group.type, [...group.members][0].replace(/\/+$/, ''))}/`;
  const wanted = new Set(groups.keys());
  for (const group of groups.values()) if (group.folder) wanted.add(folderKey(group));

  const keepAll = (code, reason) => {
    for (const group of groups.values()) {
      for (const member of group.members) notDeleted.push({ type: group.type, member, code, reason, path: null });
    }
    return { deleted, notDeleted: sorted(notDeleted) };
  };

  // GUARD(test: test/lib/deletion-safeguard.test.js::I153: when a package directory could not be listed, nothing is listed as deleted): a directory git could not list may still hold any removed component
  if (unlisted.length > 0) {
    return keepAll('source-unlisted', `${unlisted.join(', and ')}, so whether it still holds this component is not known`);
  }

  // GUARD(test: test/lib/deletion-safeguard.test.js::U011: files in a bundle folder the change emptied hold back every candidate but): a bundle left without deployable files must hold back other candidates
  const emptied = new Map();
  const notDeployed = (filePath) => isUnitTestPath(filePath) || forceIgnore.denies(filePath);
  const present = new Set(headFiles);
  const removedOf = new Map();
  for (const c of candidates) {
    if (!c.bundleFolder || !c.file?.startsWith(`${c.bundleFolder}/`)) continue;
    if (!removedOf.has(c.bundleFolder)) removedOf.set(c.bundleFolder, []);
    removedOf.get(c.bundleFolder).push(c);
  }
  // GUARD(test: test/lib/metadata-delta.test.js::holds back a %s taken out of git and still on disk): a bundle whose own files are still on disk is no leftover
  const keepsItsFiles = (bundle) => {
    const removed = bundle.map((c) => c.file);
    const metadata = removed.filter((file) => file.endsWith('-meta.xml'));
    return (metadata.length ? metadata : removed).some((file) => present.has(file) && !notDeployed(file));
  };
  for (const [folder, bundle] of removedOf) {
    if (keepsItsFiles(bundle)) continue;
    for (const c of bundle) {
      const key = memberKey(c.type, c.member);
      if (!emptied.has(key)) emptied.set(key, new Set());
      emptied.get(key).add(folder);
    }
  }
  const inOwnEmptied = (key, at) => {
    const own = emptied.get(key);
    if (!own || !at) return false;
    if (own.has(at)) return true;
    for (let i = at.indexOf('/'); i !== -1; i = at.indexOf('/', i + 1)) {
      if (own.has(at.slice(0, i))) return true;
    }
    return false;
  };

  const held = new Map();
  const hold = (key, info) => {
    if (!wanted.has(key) || inOwnEmptied(key, info.path)) return;
    const previous = held.get(key);
    if (!previous || info.rank < previous.rank) held.set(key, info);
  };
  const holdMember = (type, member, info) => {
    hold(memberKey(type, member), { ...info, type, member });
    // GUARD(test: test/lib/deletion-safeguard.test.js::U011: a parent is kept by a child the library still finds, and a folder by a): a member in a folder keeps that folder in use
    const parts = member.split('/').filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      hold(`${memberKey(type, parts.slice(0, i).join('/'))}/`, { ...info, rank: RANK.folder, type, member });
    }
  };
  const holdComponent = ({ type, member, parent, path: at }) => {
    holdMember(type, member, { rank: RANK.found, path: at });
    if (parent) holdMember(parent.type, parent.member, { rank: RANK.child, path: at, child: { type, member } });
  };

  // GUARD(test: test/lib/metadata-delta.test.js::U011: a plain deletion is listed): files named by .forceignore still hold their component
  try {
    const deployable = headFiles.filter((f) => !forceIgnore.denies(f));
    const asDeployed = read(deployable);
    const whole = deployable.length === headFiles.length ? asDeployed : read(headFiles);
    for (const component of asDeployed.found) holdComponent(component);
    for (const component of whole.found) holdComponent(component);
    // GUARD(test: test/lib/metadata-delta.test.js::U011: a field of an object now kept outside): children the library cannot tell must not be deleted
    const undecided = new Map();
    for (const parent of [...asDeployed.undecided, ...whole.undecided]) {
      const key = memberKey(parent.type, parent.member);
      if (!undecided.has(key)) undecided.set(key, parent);
    }
    if (undecided.size > 0) {
      for (const [key, group] of groups) {
        const owner = group.entries.find((c) => c.parent)?.parent;
        const parent = owner && undecided.get(memberKey(owner.type, owner.member));
        if (parent) hold(key, { rank: RANK.doubt, path: parent.path, parentInDoubt: parent });
      }
    }
  } catch (err) {
    return keepAll(
      'head-unreadable',
      `the Salesforce library could not read the source at the head ref: ${String(err?.message ?? err).split('\n')[0]}`,
    );
  }
  for (const filePath of headFiles) {
    const resolved = head.resolve(filePath);
    if (resolved) holdComponent({ ...resolved, path: filePath });
  }
  for (const { type, member, file } of headMembers) holdMember(type, member, { rank: RANK.inFile, path: file ?? null });

  const tails = new Map();
  for (const [key, group] of groups) {
    for (const { tail, file } of group.entries) {
      if (!tail) continue;
      const wantedTail = nameKey(tail);
      const name = wantedTail.slice(wantedTail.lastIndexOf('/') + 1);
      if (!tails.has(name)) tails.set(name, []);
      tails.get(name).push({ key, type: group.type, tail: wantedTail, removed: file });
    }
  }
  if (tails.size > 0) {
    for (const filePath of headFiles) {
      const plain = nameKey(filePath);
      const sameName = tails.get(plain.slice(plain.lastIndexOf('/') + 1));
      if (!sameName) continue;
      for (const { key, type, tail, removed } of sameName) {
        if (plain !== tail && !plain.endsWith(`/${tail}`)) continue;
        // GUARD(test: test/lib/deletion-safeguard.test.js::U011: a file the library reads as a component of another type holds nothing back): the file belongs to a component of another type
        const readAs = head.resolve(filePath);
        if (readAs && readAs.type !== type) continue;
        hold(key, { rank: RANK.doubt, path: filePath, removed });
      }
    }
  }

  const deployedAt = (at) => headFiles.some((f) => (f === at || f.startsWith(`${at}/`)) && !notDeployed(f));
  const whereNotDeployed = (at) => (deployedAt(at) ? '' : ', which is not deployed (.forceignore or __tests__)');

  const describe = (info, member) => {
    const at = info.path;
    if (info.rank === RANK.found) {
      const suffix = whereNotDeployed(at);
      const what = info.member === member ? 'still in the source' : `the source holds it as ${info.type}:${info.member}`;
      return { code: suffix ? 'in-source-not-deployed' : 'in-source', reason: `${what} at ${at}${suffix}` };
    }
    if (info.rank === RANK.inFile) {
      return { code: 'in-source', reason: at ? `still in ${at}` : 'still in a file of the source' };
    }
    if (info.rank === RANK.child) {
      return {
        code: 'child-in-source',
        reason: `its ${info.child.type} ${info.child.member} is still in the source at ${at}${whereNotDeployed(at)}`,
      };
    }
    if (info.rank === RANK.folder) {
      return { code: 'folder-in-use', reason: `the folder still holds ${info.type}:${info.member} at ${at}${whereNotDeployed(at)}` };
    }
    if (info.parentInDoubt) {
      const { type, member: name, message } = info.parentInDoubt;
      return {
        code: 'name-undecided',
        reason: `its name cannot be decided: the Salesforce library cannot tell which components belong to ${type} ${name} at ${at} (${message})`,
      };
    }
    const resolved = head.resolve(at);
    let how;
    if (resolved) how = `the Salesforce library reads it as ${resolved.type}:${resolved.member}`;
    else {
      const why = head.problem(at);
      how = `the Salesforce library cannot place it${why ? ` (${why})` : ''}`;
    }
    return {
      code: 'name-undecided',
      reason: `its name cannot be decided: ${at} has the path of the removed ${info.removed}, and ${how}`,
    };
  };

  for (const [key, group] of groups) {
    const info = held.get(key) ?? (group.folder ? held.get(folderKey(group)) : undefined);
    const doubt = group.entries.find((c) => c.nameInDoubt);
    for (const member of group.members) {
      if (info) notDeleted.push({ type: group.type, member, ...describe(info, member), path: info.path ?? null });
      else if (doubt) {
        notDeleted.push({
          type: group.type,
          member,
          code: 'name-undecided',
          reason: `its name cannot be decided: ${doubt.nameInDoubt}`,
          path: null,
        });
      } else deleted.push({ type: group.type, member });
    }
  }
  return { deleted, notDeleted: sorted(notDeleted) };
}

function sorted(list) {
  const key = (d) => `${d.type}\n${d.member}`;
  return list.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/**
 * One line for a member the safeguard kept out of the destructive manifest. A
 * line break or a tab in a name is shown, not printed, so it stays one line.
 */
export function formatNotDeleted({ type, member, reason }) {
  return showControlChars(`${type}:${member}: ${reason}`);
}

/**
 * What a person is told about the members that were kept out of the
 * destructive manifest: a heading and one line each. Empty when there is none.
 *
 * @param {Array<{ type: string, member: string, reason: string }>} [notDeleted]
 * @returns {string[]}
 */
export function notDeletedReport(notDeleted = []) {
  if (notDeleted.length === 0) return [];
  return [
    `${notDeleted.length} removed component(s) not listed as deleted, because the source may still hold them:`,
    ...notDeleted.map((d) => `  - ${formatNotDeleted(d)}`),
  ];
}
