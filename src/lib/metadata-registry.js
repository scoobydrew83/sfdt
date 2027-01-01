import path from 'path';
import { createRequire } from 'module';
import { readFileSync } from 'node:fs';

/**
 * The one place sfdt asks "which metadata type and member is this source
 * file?". The answer comes from the Salesforce metadata registry shipped in
 * `@salesforce/source-deploy-retrieve` (the library behind `sf project deploy`
 * and `sf project generate manifest`), never from a table kept by hand here.
 *
 * The library is large (it pulls in `@salesforce/core`), so it is loaded on
 * first use and not when the CLI starts.
 *
 * manifestEntry() below follows the naming rules of the library's own manifest
 * writer (ComponentSet.getObject and constructFullName in
 * @salesforce/source-deploy-retrieve, Copyright 2026 Salesforce, Inc.,
 * Apache-2.0). See THIRD_PARTY_NOTICES.md.
 */

const require = createRequire(import.meta.url);

let sdr = null;
let registryAccess = null;
let inFileSuffixes = null;

/**
 * Load the deploy library once. `@salesforce/core` opens a log file under
 * `~/.sf` when its root logger is created, which happens while the library
 * loads. sfdt only reads the registry, so the log file is switched off for
 * the duration of the load and the caller's environment is put back after.
 */
function loadSdr() {
  if (sdr) return sdr;
  const key = 'SF_DISABLE_LOG_FILE';
  const previous = process.env[key];
  process.env[key] = 'true';
  try {
    sdr = require('@salesforce/source-deploy-retrieve');
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
  registryAccess = new sdr.RegistryAccess();
  return sdr;
}

// GUARD(test: test/lib/deletion-safeguard.test.js::U011: a parent is kept by a child the library still finds, and a folder by a): without the slash the API reads a report or dashboard of that name
const TRAILING_SLASH_FOLDERS = new Set(['DashboardFolder', 'ReportFolder', 'EmailTemplateFolder']);

/**
 * The type and member a package.xml uses for a resolved component. Mostly the
 * component's own type and full name, with the exceptions the Salesforce CLI
 * applies when it writes a manifest:
 * - a child that cannot be named on its own (a CustomFieldTranslation) is
 *   deployed through its parent;
 * - a folder's own metadata file is a member of the type the folder holds
 *   (a ReportFolder is listed under Report);
 * - a type the registry keeps out of manifests yields no entry.
 *
 * `folder` is true for a folder's own metadata file. The name alone does not
 * tell: a document folder is written without a trailing slash.
 *
 * @returns {{ type: string, member: string, folder: boolean }|null}
 */
function manifestEntry(component) {
  let type = component.type;
  let member = component.fullName;

  if ((type.isAddressable === false || type.unaddressableWithoutParent === true) && component.parent) {
    type = component.parent.type;
    member = component.parent.fullName;
  }
  if (type.isAddressable === false || type.excludeFromManifest) return null;

  const folder = Boolean(type.folderContentType);
  if (folder) {
    if (TRAILING_SLASH_FOLDERS.has(type.name) && !member.endsWith('/')) member = `${member}/`;
    type = registryAccess.getTypeByName(type.folderContentType);
  }
  return { type: type.name, member, folder };
}

const SIDECAR_SUFFIX = '.meta.json';

/** git prints forward slashes on every platform; the library wants native ones. */
function toNative(p) {
  return path.sep === '/' ? p : p.split('/').join(path.sep);
}

function toPosix(p) {
  return path.sep === '/' ? p : p.split(path.sep).join('/');
}

const firstLine = (err) => String(err?.message ?? err).split('\n')[0];

/**
 * The folder that holds a child's parent: two levels up when each child type
 * has a folder of its own (`Account/fields/Tier__c.field-meta.xml`), else the
 * folder of the file (`Astro/v1.botVersion-meta.xml`).
 */
function ownerFolder(posix, parentType) {
  const dir = path.posix.dirname(posix);
  return parentType.strategies?.decomposition === 'folderPerType' ? path.posix.dirname(dir) : dir;
}

/**
 * True for a parent the library can list the children of from the paths: one
 * kept as a folder, whose content is the folder of its own file. For a parent
 * outside its type folder the library takes a folder far above as the content
 * and walks every file below it; that is not asked for here.
 */
function holdsItsChildren(component) {
  if (!component.type.children || !component.content || !component.xml) return false;
  return toPosix(component.content) === path.posix.dirname(toPosix(component.xml));
}

/**
 * True when the content the library gives a parent lies in the parent's type
 * folder (`objects/billing` for an object kept one folder deeper): everything
 * below is then of that type, and its children can be asked for.
 */
function contentInTypeFolder(component) {
  const directory = component.type.directoryName;
  return Boolean(directory) && toPosix(component.content).split('/').includes(directory);
}

let parentTypes = null;

/** The type a child type belongs to (CustomObject for CustomField), or null for a type of its own. */
function parentTypeOf(type) {
  if (!parentTypes) {
    parentTypes = new Map();
    for (const parent of Object.values(loadSdr().registry.types)) {
      for (const child of Object.values(parent.children?.types ?? {})) parentTypes.set(child.name, parent);
    }
  }
  return parentTypes.get(type.name) ?? null;
}

/** True for a type whose members belong to a member of another type (CustomField, ListView, WorkflowAlert). */
export function isChildType(typeName) {
  return parentTypeOf({ name: typeName }) !== null;
}

/**
 * See ResolvedComponent.tail. Always the shortest end of the path that can
 * name the component: a tail that is too short only adds doubt, one that is
 * too long would miss a copy.
 */
function identityTail(posix, component, entry) {
  const parts = posix.split('/');
  const last = (n) => parts.slice(-Math.min(Math.max(n, 1), parts.length)).join('/');
  const parentType = component.parent?.type ?? parentTypeOf(component.type);
  if (parentType) return last(parentType.strategies?.decomposition === 'folderPerType' ? 3 : 2);
  const { type } = component;
  // GUARD(test: test/lib/metadata-registry.test.js::U011: keeps the folder of a report): without the folders, a file of that name elsewhere holds the deletion back
  if (type.inFolder || type.folderContentType) return last(entry.member.split('/').filter(Boolean).length);
  if (type.strategies?.adapter === 'decomposed') return last(2);
  const content = component.content ? toPosix(component.content) : null;
  if (content && posix.startsWith(`${content}/`)) return `${path.posix.basename(content)}${posix.slice(content.length)}`;
  return last(1);
}

/**
 * Every component the Salesforce library finds when it reads the listed files
 * the way `sf project deploy` reads a package directory: directory by
 * directory, not file by file. Children of a component (the fields of an
 * object) are listed too, under the names the library gives them.
 *
 * Nothing is read from disk, and the library's own .forceignore lookup is off:
 * pass the list without the ignored files to read it as a deploy would.
 *
 * A directory the library fails on is reported in `unreadable` with the
 * library's message, and each of its subdirectories is then read on its own,
 * so one broken component hides no other.
 *
 * The library takes as children of a parent every file below the parent's
 * content. For a parent in its type folder that is asked of the library, also
 * when the content is a folder shared with other parents (two objects in
 * `objects/billing`: the fields of each are read as fields of both). For a
 * parent outside its type folder the content is a folder far above, and the
 * library fails on the first file there that is no child: such a parent, and
 * one the library fails on, is reported in `undecided`, since which children
 * are its own cannot be told.
 *
 * @param {Iterable<string>} filePaths - Paths relative to the project root
 * @returns {{
 *   found: Array<{ type: string, member: string, folder: boolean, path: string, parent: {type: string, member: string}|null }>,
 *   unreadable: Array<{ path: string, message: string }>,
 *   undecided: Array<{ type: string, member: string, path: string, message: string }>,
 * }} `path`: the component's metadata file, or its content when it has none.
 */
export function readSourceComponents(filePaths) {
  const lib = loadSdr();
  const files = new Set();
  for (const p of filePaths) if (p) files.add(toPosix(p));
  const found = [];
  const unreadable = [];
  const undecided = [];
  if (files.size === 0) return { found, unreadable, undecided };

  const tree = lib.VirtualTreeContainer.fromFilePaths([...files].map(toNative));
  const resolver = new lib.MetadataResolver(registryAccess, tree, false);

  const take = (component) => {
    const entry = manifestEntry(component);
    const at = toPosix(component.xml ?? component.content ?? '');
    if (entry) {
      found.push({
        ...entry,
        path: at,
        parent: component.parent
          ? { type: component.parent.type.name, member: component.parent.fullName }
          : null,
      });
    }
    if (component.parent || !component.type.children || !component.content || !component.xml) return;
    const parent = { type: component.type.name, member: component.fullName, path: at };
    if (!holdsItsChildren(component) && !contentInTypeFolder(component)) {
      undecided.push({ ...parent, message: `it reads everything under ${toPosix(component.content)} as part of it` });
      return;
    }
    try {
      for (const child of component.getChildren()) take(child);
    } catch (err) {
      undecided.push({ ...parent, message: firstLine(err) });
    }
  };

  const read = (dir) => {
    let components;
    try {
      components = resolver.getComponentsFromPath(toNative(dir));
    } catch (err) {
      unreadable.push({ path: dir, message: firstLine(err) });
      for (const name of tree.readDirectory(toNative(dir))) {
        const child = `${dir}/${name}`;
        if (tree.isDirectory(toNative(child))) read(child);
      }
      return;
    }
    for (const component of components) take(component);
  };

  const roots = new Set();
  for (const p of files) {
    const cut = p.indexOf('/');
    if (cut > 0) roots.add(p.slice(0, cut));
  }
  for (const root of roots) read(root);
  return { found, unreadable, undecided };
}

/**
 * A resolver over a fixed list of file paths. Nothing is read from disk: the
 * list stands in for the file system, so it can describe any git ref.
 *
 * Resolution needs the neighbours of a file, not only the file: `Foo.cls-meta.xml`
 * is an ApexClass only next to `Foo.cls`, and a BotVersion takes its bot's name
 * from the bot's own file. Pass every file of the source tree, not only the
 * ones that changed.
 *
 * @param {Iterable<string>} filePaths - Paths relative to the project root
 * @param {object} [options]
 * @param {Record<string, string>} [options.contents] - File contents by path,
 *   for the few types whose members live inside one file (CustomLabels)
 * @returns {{ resolve: (filePath: string) => ResolvedComponent|null, unlistable: (filePath: string) => {type: string, member: string}|null, problem: (filePath: string) => string|null, has: (filePath: string) => boolean, hasUnder: (dir: string, skip?: (filePath: string) => boolean) => boolean }}
 *
 * @typedef {object} ResolvedComponent
 * @property {string} type - Metadata type name, as package.xml spells it
 *   (a folder's own file is a member of the type the folder holds)
 * @property {string} member - Member name, as package.xml spells it
 * @property {boolean} folder - True for a folder's own metadata file
 * @property {string} tail - The end of the file's path that carries the
 *   component's name (`Account/fields/Tier__c.field-meta.xml`, `card/card.js`,
 *   `Billing.cls`). A file elsewhere whose path ends the same way may be the
 *   same component, whatever folder it lies in
 * @property {string|null} nameInDoubt - For a child whose parent the library
 *   names differently from the folder that holds the child, and whose parent
 *   has no file of its own to settle it: the two names, in a sentence
 * @property {{type: string, member: string}|null} parent - The parent, for a child type
 * @property {string|null} xml - Path of the component's metadata file, if it has one
 * @property {string|null} content - Path of the component's content file or folder
 * @property {string|null} bundleFolder - The content folder of a bundle (an LWC,
 *   an Aura component, a static resource folder): every file under it is part
 *   of this one component. Null when the content is a file, and for a folder
 *   that holds components of their own (a custom object with its fields)
 * @property {string[]} children - Names of the members kept inside the file, when
 *   `contents` was given for it (`CustomLabel` names for a CustomLabels file)
 * @property {string|null} childType - Type name of those children
 */
export function createSourceResolver(filePaths, { contents = {} } = {}) {
  const lib = loadSdr();
  const files = new Set();
  for (const p of filePaths) if (p) files.add(toPosix(p));

  const withContents = Object.keys(contents);
  let tree;
  if (withContents.length === 0) {
    tree = lib.VirtualTreeContainer.fromFilePaths([...files].map(toNative));
  } else {
    const byDir = new Map();
    for (const p of files) {
      const dir = path.posix.dirname(p);
      if (!byDir.has(dir)) byDir.set(dir, []);
      const entry = { name: path.posix.basename(p) };
      if (contents[p] !== undefined) entry.data = Buffer.from(contents[p]);
      byDir.get(dir).push(entry);
    }
    // GUARD(test: test/lib/metadata-registry.test.js::still resolves a file deep inside a folder component): the library finds no folder component without its parent folders
    for (const dir of [...byDir.keys()]) {
      let current = dir;
      while (current && current !== '.' && current !== '/') {
        const parent = path.posix.dirname(current);
        if (!byDir.has(parent)) byDir.set(parent, []);
        const siblings = byDir.get(parent);
        const name = path.posix.basename(current);
        if (!siblings.includes(name)) siblings.push(name);
        if (parent === current) break;
        current = parent;
      }
    }
    tree = new lib.VirtualTreeContainer(
      [...byDir].map(([dirPath, children]) => ({ dirPath: toNative(dirPath), children })),
    );
  }

  // GUARD(test: test/lib/metadata-registry.test.js::leaves the .forceignore of the current folder to its caller): the library would apply the .forceignore of the current folder
  const resolver = new lib.MetadataResolver(registryAccess, tree, false);

  /**
   * The library's component for a path of the list, or null.
   *
   * Read file by file, the library names the parent of a child (the object of
   * a field) after the folder below the type folder, or leaves the parent out
   * when the child is in no type folder at all. For an object kept one folder
   * deeper (`objects/billing/Parcel__c/fields/…`) that names the field
   * `billing.P__c`. The parent's own file says better: when
   * `<owner>/<owner>.<suffix>-meta.xml` exists, the parent is named after the
   * folder that holds the child, which is also the name the library gives
   * when it reads the whole directory. A child whose name stays in doubt is
   * marked by resolve (`nameInDoubt`).
   */
  function componentAt(posix) {
    if (!files.has(posix)) return null;
    let found;
    try {
      found = resolver.getComponentsFromPath(toNative(posix))[0] ?? null;
    } catch {
      // GUARD(test: test/metadata-mapper.test.js::returns UNKNOWN for unrecognised files): the library throws for files it cannot name; they are unmapped, not fatal
      return null;
    }
    if (!found || found.parent?.xml) return found;
    const parentType = found.parent?.type ?? parentTypeOf(found.type);
    if (!parentType?.suffix) return found;
    const owner = ownerFolder(posix, parentType);
    const name = path.posix.basename(owner);
    const ownFile = `${owner}/${name}.${parentType.suffix}-meta.xml`;
    if (found.parent?.name === name) return found;
    try {
      if (files.has(ownFile)) {
        if (found.parent) found.parent.name = name;
        return found;
      }
      // GUARD(test: test/lib/metadata-registry.test.js::U011: is named after the folder of its bot, not after the whole path): the library names the parent after the whole path
      if (path.posix.basename(path.posix.dirname(owner)) !== parentType.directoryName) return found;
      const withParent = new lib.MetadataResolver(
        registryAccess,
        lib.VirtualTreeContainer.fromFilePaths([posix, ownFile].map(toNative)),
        false,
      ).getComponentsFromPath(toNative(posix))[0];
      return withParent?.parent?.name === name ? withParent : found;
    } catch {
      return found;
    }
  }

  /** Why the library does not place a path of the list: its own message, or null. */
  function problem(filePath) {
    const posix = toPosix(filePath);
    if (!files.has(posix)) return null;
    try {
      resolver.getComponentsFromPath(toNative(posix));
      return null;
    } catch (err) {
      return firstLine(err);
    }
  }

  function resolve(filePath) {
    if (!filePath || typeof filePath !== 'string') return null;
    const posix = toPosix(filePath);
    const component = componentAt(posix);
    if (!component) return null;

    let children = [];
    let childType = null;
    if (contents[posix] !== undefined && component.type.strategies?.transformer === 'nonDecomposed') {
      try {
        const kids = component.getChildren();
        children = kids.map((k) => k.fullName);
        childType = kids[0]?.type.name ?? null;
      } catch {
        children = [];
      }
    }

    const entry = manifestEntry(component);
    if (!entry) return null;

    const content = component.content ? toPosix(component.content) : null;
    const isBundle = content !== null && !files.has(content) && component.type.strategies?.adapter !== 'decomposed';

    let nameInDoubt = null;
    const parentType = component.parent?.type ?? parentTypeOf(component.type);
    if (parentType) {
      const owner = path.posix.basename(ownerFolder(posix, parentType));
      if (!component.parent) {
        nameInDoubt = `the Salesforce library reads ${posix} without its ${parentType.name}`;
      } else if (owner !== component.parent.name) {
        nameInDoubt =
          `the Salesforce library names its ${parentType.name} '${component.parent.name}', ` +
          `the folder that holds ${posix} is '${owner}'`;
      }
    }

    return {
      type: entry.type,
      member: entry.member,
      folder: entry.folder,
      tail: identityTail(posix, component, entry),
      nameInDoubt,
      parent: component.parent
        ? { type: component.parent.type.name, member: component.parent.fullName }
        : null,
      xml: component.xml ? toPosix(component.xml) : null,
      content,
      bundleFolder: isBundle ? content : null,
      children,
      childType,
    };
  }

  /**
   * For a file `resolve` answers null for: is it a component the registry
   * knows but keeps out of every manifest (`excludeFromManifest`, today the
   * Data Cloud types read from a `d360` folder)? The Salesforce CLI sends such
   * a file only in a source deploy; no package.xml can name it.
   *
   * A Data Cloud component is a `<name>.json` file and a `<name>.meta.json`
   * file beside it; the second one has no component of its own and is judged
   * by the first.
   */
  function unlistable(filePath) {
    if (!filePath || typeof filePath !== 'string') return null;
    const posix = toPosix(filePath);
    if (!files.has(posix)) return null;
    let component = componentAt(posix);
    if (!component && posix.endsWith(SIDECAR_SUFFIX)) {
      component = componentAt(`${posix.slice(0, -SIDECAR_SUFFIX.length)}.json`);
    }
    if (!component || manifestEntry(component)) return null;
    return { type: component.type.name, member: component.fullName };
  }

  return {
    resolve,
    unlistable,
    problem,
    has: (filePath) => files.has(toPosix(filePath)),
    hasUnder: (dir, skip = () => false) => {
      const prefix = toPosix(dir).replace(/\/+$/, '') + '/';
      for (const f of files) if (f.startsWith(prefix) && !skip(f)) return true;
      return false;
    },
  };
}

/**
 * Resolve one path with no knowledge of its neighbours. A metadata file is
 * resolved next to the content file its name implies (`Foo.cls-meta.xml` next
 * to `Foo.cls`), which is enough for most types. Prefer createSourceResolver
 * with the whole file list whenever the list is known.
 *
 * @param {string} filePath
 * @returns {ResolvedComponent|null}
 */
export function resolveSourcePath(filePath) {
  if (!filePath || typeof filePath !== 'string') return null;
  const posix = toPosix(filePath);
  const neighbours = [posix];
  if (posix.endsWith('-meta.xml')) neighbours.push(posix.slice(0, -'-meta.xml'.length));
  const resolved = createSourceResolver(neighbours).resolve(posix);

  // GUARD(test: test/lib/metadata-registry.test.js::U011: is named after its own folder when that folder is nested deeper): the library names the parent after the whole path
  if (resolved?.parent && resolved.parent.member.includes('/')) {
    const parentType = registryAccess.getTypeByName(resolved.parent.type);
    const parentDir = path.posix.dirname(posix);
    if (parentType?.suffix && parentDir !== '.') {
      const parentXml = `${parentDir}/${path.posix.basename(parentDir)}.${parentType.suffix}-meta.xml`;
      const again = createSourceResolver([...neighbours, parentXml]).resolve(posix);
      if (again && !again.parent?.member.includes('/')) return again;
    }
  }
  return resolved;
}

/**
 * The names of the members kept inside one metadata file, with the text of
 * each, for the types the registry stores that way (CustomLabels holds every
 * CustomLabel). Returns null when the type keeps one member per file, and
 * when the file cannot be read in full.
 *
 * @param {string} filePath - Path of the file, relative to the project root
 * @param {string} content - The file's text
 * @returns {{ childType: string, members: Map<string, string> }|null}
 */
export function readInFileMembers(filePath, content) {
  const lib = loadSdr();
  const posix = toPosix(filePath);
  const dir = path.posix.dirname(posix);
  const tree = new lib.VirtualTreeContainer([
    {
      dirPath: toNative(dir),
      children: [{ name: path.posix.basename(posix), data: Buffer.from(content) }],
    },
  ]);
  const resolver = new lib.MetadataResolver(registryAccess, tree, false);
  let component;
  try {
    [component] = resolver.getComponentsFromPath(toNative(posix));
  } catch {
    return null;
  }
  if (!component || component.type.strategies?.transformer !== 'nonDecomposed') return null;
  let kids;
  try {
    kids = component.getChildren();
  } catch {
    return null;
  }
  const members = new Map();
  const childDefinition = Object.values(component.type.children?.types ?? {})[0];
  let childType = childDefinition?.name ?? null;
  for (const kid of kids) {
    childType = kid.type.name;
    let text = '';
    try {
      text = JSON.stringify(kid.parseXmlSync());
    } catch {
      text = '';
    }
    members.set(kid.fullName, text);
  }
  if (!childType) return null;
  // GUARD(test: test/lib/metadata-delta.test.js::U011: a labels file committed with merge markers deletes no label: the whole): a member lost by the forgiving XML reader would count as deleted
  if (!readInFull(childDefinition, content, members.size)) return null;
  return { childType, members };
}

function readInFull(childDefinition, content, readCount) {
  const element = childDefinition?.xmlElementName;
  if (!element) return true;
  const written = content.replace(/<!--[\s\S]*?-->/g, '').match(new RegExp(`<${element}[\\s>/]`, 'g')) ?? [];
  return written.length === readCount;
}

function childrenInSource(component) {
  const children = component.getChildren();
  if (component.type.strategies?.transformer !== 'nonDecomposed' || !component.xml) return children;
  const childDefinition = Object.values(component.type.children?.types ?? {})[0];
  // GUARD(test: test/lib/overwrite-guard.test.js::G09: a labels file that cannot be read in full is unverified, not compared by the labels that could be read): the forgiving XML reader drops members without saying so
  if (!readInFull(childDefinition, readFileSync(component.xml, 'utf8'), children.length)) {
    throw new Error('the file cannot be read in full');
  }
  return children;
}

const isSentOnItsOwn = (type) => type.isAddressable !== false;

export function readDeploySource(projectRoot, sourceDirs, members) {
  const lib = loadSdr();
  const registry = new lib.RegistryAccess(undefined, projectRoot);
  const include = new lib.ComponentSet(members.map(({ type, name }) => ({ type, fullName: name })), registry);
  const set = lib.ComponentSet.fromSource({ fsPaths: sourceDirs, include, registry });
  const found = [];
  const unreadable = [];
  for (const component of set.getSourceComponents()) {
    const self = { type: component.type.name, name: component.fullName };
    const parent = component.parent ? { type: component.parent.type.name, name: component.parent.fullName } : null;
    found.push({ ...self, parent, sentOnItsOwn: isSentOnItsOwn(component.type) });
    if (parent || !component.type.children) continue;
    try {
      for (const child of childrenInSource(component)) {
        found.push({ type: child.type.name, name: child.fullName, parent: self, sentOnItsOwn: isSentOnItsOwn(child.type) });
      }
    } catch (err) {
      unreadable.push({ ...self, message: firstLine(err) });
    }
  }
  return { found, unreadable };
}

export function readDeployFiles(projectRoot, sourceDirs, members) {
  const lib = loadSdr();
  const registry = new lib.RegistryAccess(undefined, projectRoot);
  const include = new lib.ComponentSet(members.map(({ type, name }) => ({ type, fullName: name })), registry);
  const set = lib.ComponentSet.fromSource({ fsPaths: sourceDirs, include, registry });
  return set
    .getSourceComponents()
    .toArray()
    .map((component) => ({
      type: component.type.name,
      name: component.fullName,
      files: [component.xml, ...component.walkContent()].filter(Boolean),
    }));
}

export function deployReplacements() {
  loadSdr();
  return require('@salesforce/source-deploy-retrieve/lib/src/convert/replacements.js');
}

/**
 * True when the registry stores this file's members inside the file
 * (CustomLabels), judged from the path alone.
 *
 * The library decides, not the end of the name: it reads
 * `CustomLabels.labels-meta.xml.bak` and `CustomLabels.labels` as labels
 * files too, and deploys them as such unless .forceignore names them.
 */
export function holdsInFileMembers(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const lib = loadSdr();
  if (!inFileSuffixes) {
    inFileSuffixes = Object.values(lib.registry.types)
      .filter((type) => type.strategies?.transformer === 'nonDecomposed' && type.suffix)
      .map((type) => `.${type.suffix}`);
  }
  const name = path.posix.basename(toPosix(filePath));
  if (!inFileSuffixes.some((suffix) => name.includes(suffix))) return false;
  const resolved = resolveSourcePath(filePath);
  if (!resolved) return false;
  return isInFileContainer(resolved.type);
}

/**
 * True for a type whose one file holds the members of another type
 * (CustomLabels holds every CustomLabel). A member of such a type stands for
 * the whole file: deleting it deletes every member the org holds.
 *
 * @param {string} typeName - Metadata type name, as package.xml spells it
 */
export function isInFileContainer(typeName) {
  if (!typeName || typeof typeName !== 'string') return false;
  loadSdr();
  try {
    return registryAccess.getTypeByName(typeName)?.strategies?.transformer === 'nonDecomposed';
  } catch {
    return false;
  }
}

/** True for a file under a `__tests__` folder: a Jest test, never deployed. */
export function isUnitTestPath(filePath) {
  return filePath.includes('/__tests__/');
}

/**
 * A `.forceignore` reader for a project: the file Salesforce's own deploy
 * honours. A path it denies is not metadata to deploy, so it is neither a
 * manifest member nor an unmapped file.
 *
 * @param {string} [projectRoot] - Absolute path of the project root. Without
 *   it only the library's built-in rules apply.
 * @returns {{ denies: (filePath: string) => boolean }}
 */
export function createForceIgnore(projectRoot) {
  const lib = loadSdr();
  if (!projectRoot) {
    return { denies: (filePath) => path.posix.basename(toPosix(filePath)).startsWith('.') };
  }
  const forceIgnore = lib.ForceIgnore.findAndCreate(projectRoot);
  return {
    denies: (filePath) => {
      const absolute = path.isAbsolute(filePath) ? filePath : path.join(projectRoot, toNative(filePath));
      if (path.basename(absolute).startsWith('.')) return true;
      try {
        return forceIgnore.denies(absolute);
      } catch {
        return false;
      }
    },
  };
}

/**
 * The metadata folders, in lower case: `all`, and `strict`, whose files the library resolves by the
 * folder name wherever it is, also inside a static resource.
 */
export function metadataFolders() {
  const types = Object.values(loadSdr().registry.types).filter((type) => type.directoryName);
  const names = (list) => new Set(list.map((type) => type.directoryName.split('/')[0].toLowerCase()));
  return { all: names(types), strict: names(types.filter((type) => type.strictDirectoryName)) };
}

/**
 * Every metadata type the registry knows that a package.xml can name:
 * top-level types and the child types that are members in their own right
 * (CustomField, ValidationRule, CustomLabel, …).
 *
 * @returns {Array<{ name: string, directoryName: string|null, suffix: string|null, inFolder: boolean, parent: string|null }>}
 */
export function listRegistryTypes() {
  const lib = loadSdr();
  const out = new Map();
  for (const type of Object.values(lib.registry.types)) {
    if (type.isAddressable !== false) {
      out.set(type.name, {
        name: type.name,
        directoryName: type.directoryName ?? null,
        suffix: type.suffix ?? null,
        inFolder: Boolean(type.inFolder),
        parent: null,
      });
    }
    for (const child of Object.values(type.children?.types ?? {})) {
      if (child.isAddressable === false || out.has(child.name)) continue;
      out.set(child.name, {
        name: child.name,
        directoryName: child.directoryName ?? null,
        suffix: child.suffix ?? null,
        inFolder: false,
        parent: type.name,
      });
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The version of the deploy library whose registry is in use. */
export function registryVersion() {
  return require('@salesforce/source-deploy-retrieve/package.json').version;
}
