// U011 by search, not by cases. A small project of many metadata types is
// changed at random (moves, renames, deletions, copies, .forceignore rules),
// with fixed seeds. After every step the delta is checked against what the
// Salesforce library itself reads from the files on disk:
//
// - nothing the library still finds at the head is listed as deleted;
// - no file at the head carries the path of a file of a member listed as deleted;
// - a component the library found before and finds no more is listed as
//   deleted, redeployed, or held back with a reason. It is never dropped in
//   silence, and a plain deletion (no copy, no child left) is always listed.
//
// The library is asked here directly, on real files, with and without
// .forceignore. The engine asks it through a file list (see
// src/lib/deletion-safeguard.js), so the two readings are independent.
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { parseDiffToMetadata } from '../../src/lib/metadata-mapper.js';
import { computeMetadataDelta } from '../../src/lib/metadata-delta.js';
import { createGitRepo } from '../helpers/git-repo.js';

const require = createRequire(import.meta.url);
process.env.SF_DISABLE_LOG_FILE ??= 'true';
const sdr = require('@salesforce/source-deploy-retrieve');
const registry = new sdr.RegistryAccess();

const MAIN = 'force-app/main/default';
const OTHER = 'pkg2/main/default';
const NAMES = ['Account', 'card', 'Sales', 'Order'];

// How each kind of component lies below its type folder.
const KINDS = {
  class: { type: 'ApexClass', dir: 'classes', files: (n) => [`${n}.cls`, `${n}.cls-meta.xml`], member: (n) => n },
  trigger: { type: 'ApexTrigger', dir: 'triggers', files: (n) => [`${n}.trigger`, `${n}.trigger-meta.xml`], member: (n) => n },
  page: { type: 'ApexPage', dir: 'pages', files: (n) => [`${n}.page`, `${n}.page-meta.xml`], member: (n) => n },
  layout: { type: 'Layout', dir: 'layouts', files: (n) => [`${n}-Main.layout-meta.xml`], member: (n) => `${n}-Main` },
  flow: { type: 'Flow', dir: 'flows', files: (n) => [`${n}.flow-meta.xml`], member: (n) => n },
  permissionSet: { type: 'PermissionSet', dir: 'permissionsets', files: (n) => [`${n}.permissionset-meta.xml`], member: (n) => n },
  object: { type: 'CustomObject', dir: 'objects', files: (n) => [`${n}/${n}.object-meta.xml`], member: (n) => n },
  field: { type: 'CustomField', dir: 'objects', files: (n, f) => [`${n}/fields/${f}.field-meta.xml`], member: (n, f) => `${n}.${f}` },
  listView: { type: 'ListView', dir: 'objects', files: (n, v) => [`${n}/listViews/${v}.listView-meta.xml`], member: (n, v) => `${n}.${v}` },
  rule: { type: 'ValidationRule', dir: 'objects', files: (n, r) => [`${n}/validationRules/${r}.validationRule-meta.xml`], member: (n, r) => `${n}.${r}` },
  lwc: {
    type: 'LightningComponentBundle',
    dir: 'lwc',
    files: (n) => [`${n}/${n}.js`, `${n}/${n}.html`, `${n}/${n}.js-meta.xml`, `${n}/README.md`, `${n}/__tests__/${n}.test.js`],
    member: (n) => n,
  },
  aura: {
    type: 'AuraDefinitionBundle',
    dir: 'aura',
    files: (n) => [`${n}/${n}.cmp`, `${n}/${n}.cmp-meta.xml`, `${n}/${n}Controller.js`, `${n}/README.md`],
    member: (n) => n,
  },
  resource: { type: 'StaticResource', dir: 'staticresources', files: (n) => [`${n}.resource-meta.xml`, `${n}/${n}.js`, `${n}/README.md`], member: (n) => n },
  reportFolder: { type: 'Report', dir: 'reports', files: (n) => [`${n}.reportFolder-meta.xml`], member: (n) => `${n}/` },
  report: { type: 'Report', dir: 'reports', files: (n, r) => [`${n}/${r}.report-meta.xml`], member: (n, r) => `${n}/${r}` },
  document: { type: 'Document', dir: 'documents', files: (n, d) => [`${n}/${d}.png`, `${n}/${d}.png-meta.xml`], member: (n, d) => `${n}/${d}` },
  email: { type: 'EmailTemplate', dir: 'email', files: (n, t) => [`${n}/${t}.email`, `${n}/${t}.email-meta.xml`], member: (n, t) => `${n}/${t}` },
  bot: { type: 'Bot', dir: 'bots', files: (n) => [`${n}/${n}.bot-meta.xml`], member: (n) => n },
  botVersion: { type: 'BotVersion', dir: 'bots', files: (n, v) => [`${n}/${v}.botVersion-meta.xml`], member: (n, v) => `${n}.${v}` },
  uiBundle: {
    type: 'UIBundle',
    dir: 'uiBundles',
    files: (n) => [`${n}/${n}.uibundle-meta.xml`, `${n}/ui-bundle.json`, `${n}/src/index.html`],
    member: (n) => n,
  },
  genAiFunction: { type: 'GenAiFunction', dir: 'genAiFunctions', files: (n) => [`${n}/${n}.genAiFunction-meta.xml`, `${n}/input/schema.json`], member: (n) => n },
};

const PROJECT = [];
for (const n of NAMES) {
  for (const kind of ['class', 'trigger', 'page', 'layout', 'flow', 'permissionSet', 'object', 'lwc', 'aura', 'resource', 'reportFolder', 'bot', 'uiBundle', 'genAiFunction']) {
    PROJECT.push({ kind, args: [n] });
  }
  for (const f of ['Status__c', 'card']) PROJECT.push({ kind: 'field', args: [n, f] });
  PROJECT.push({ kind: 'listView', args: [n, 'All'] }, { kind: 'rule', args: [n, 'Check'] });
  for (const r of ['Pipe', 'card']) PROJECT.push({ kind: 'report', args: [n, r] });
  PROJECT.push({ kind: 'document', args: [n, 'logo'] }, { kind: 'email', args: [n, 'W'] }, { kind: 'botVersion', args: [n, 'v1'] });
}

const STRAYS = [
  `${MAIN}/classes/README.md`,
  `${MAIN}/lwc/jsconfig.json`,
  `${MAIN}/lwc/README.md`,
  `${MAIN}/objects/README.md`,
  'force-app/test/jest-mocks/c/card.js',
  'force-app/test/jest-mocks/c/card/card.js',
  'force-app/test/README.md',
];
const RULES = ['**/README.md', '**/jsconfig.json', 'force-app/parked/**', 'pkg2/**', '**/archive/**', '**/*.html', 'force-app/test/**', '**/__tests__/**'];
// Where a component can lie: its type folder in either package directory, a
// type folder in a parked directory, a folder below its type folder, and a
// folder that is no type folder at all.
const PLACES = [
  (dir) => `${MAIN}/${dir}`,
  (dir) => `${OTHER}/${dir}`,
  (dir) => `force-app/parked/${dir}`,
  (dir) => `${MAIN}/${dir}/archive`,
  () => 'force-app/parked/loose',
];

const isLeftoverName = (rel) => /README|__tests__/.test(rel);
const TYPE_DIRS = [...new Set(Object.values(KINDS).map((kind) => kind.dir))];
/** The type of the bundle a folder directly below one of these type folders is. */
const BUNDLE_TYPES = Object.fromEntries(['lwc', 'aura', 'resource', 'uiBundle', 'genAiFunction'].map((kind) => [KINDS[kind].dir, KINDS[kind].type]));
/** A file below the type folder of another type is read as a component of that type. */
const inFolderOfAnotherType = (p, ownDir) => TYPE_DIRS.some((dir) => dir !== ownDir && p.includes(`/${dir}/`)) && !p.includes(`/${ownDir}/`);
const norm = (name) => name.toLowerCase().replace(/\/+$/, '');

function random(seed) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, pick: (list) => list[Math.floor(next() * list.length) % list.length], chance: (p) => next() < p };
}

/** Does the path end with the path of a file of the component, outside the folders of other types? */
const carries = (p, { dir, rels }) => !inFolderOfAnotherType(p, dir) && rels.some((rel) => p.toLowerCase().endsWith(`/${rel.toLowerCase()}`));

/** What the Salesforce library reads from the files on disk. */
/** The objects and bots (the parents of this project) whose own file lies outside `objects/` and `bots/`, by name. */
function looseParents(headFiles) {
  const names = new Set();
  for (const p of headFiles) {
    const own = /^(.+)\.(object|bot)-meta\.xml$/.exec(path.posix.basename(p));
    if (!own || p.split('/').some((segment) => segment === 'objects' || segment === 'bots')) continue;
    if (norm(path.posix.basename(path.posix.dirname(p))) === norm(own[1])) names.add(norm(own[1]));
  }
  return names;
}

function libraryRead(root, useForceIgnore) {
  const found = new Map(); // normalized name → paths of the components
  const add = (name, at) => {
    const key = norm(name);
    if (!found.has(key)) found.set(key, []);
    found.get(key).push(path.relative(root, at).split(path.sep).join('/'));
  };
  const take = (component) => {
    const at = component.xml ?? component.content;
    add(`${component.type.name}:${component.fullName}`, at);
    // A folder's own file is listed under the type the folder holds.
    if (component.type.folderContentType) {
      add(`${registry.getTypeByName(component.type.folderContentType).name}:${component.fullName}`, at);
    }
    // Children are asked for wherever the parent is. For a parent outside its
    // type folder the library walks every file of the package and warns about
    // each that is no child, or fails: the warnings are not printed here.
    if (component.parent || !component.type.children || !component.xml || !component.content) return;
    const emitWarning = process.emitWarning;
    process.emitWarning = () => {};
    try {
      for (const child of component.getChildren()) take(child);
    } catch {
      // The library cannot list the children here: nothing more is found.
    } finally {
      process.emitWarning = emitWarning;
    }
  };
  const read = (dir) => {
    let components;
    try {
      components = new sdr.MetadataResolver(undefined, undefined, useForceIgnore).getComponentsFromPath(dir);
    } catch {
      // One file the library cannot read fails the whole directory: read what
      // lies in it piece by piece, so that the rest is still found.
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) read(path.join(dir, entry.name));
        else {
          try {
            for (const component of new sdr.MetadataResolver(undefined, undefined, useForceIgnore).getComponentsFromPath(path.join(dir, entry.name))) take(component);
          } catch {
            // Not a file the library can place.
          }
        }
      }
      return;
    }
    for (const component of components) take(component);
  };
  for (const top of ['force-app', 'pkg2']) if (fs.existsSync(path.join(root, top))) read(path.join(root, top));
  return found;
}

/**
 * One random walk. `git`: every step is a commit and the delta is read from
 * git; otherwise the diff is written by hand from the two file lists.
 */
async function walk({ seed, steps, git = false, shelving = 0 }) {
  const { next, pick, chance } = random(seed);
  const repo = git ? await createGitRepo('sfdt-search-') : null;
  const root = repo ? repo.root : fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-search-')));
  const stats = { steps: 0, deltas: 0, listed: 0, shelvedOverRemoved: 0, wrong: [], silent: [], plainMissed: [], listedOverLeftovers: 0, real: 0, plainListed: 0, heldBack: {}, redeployed: 0, ignoredNow: 0 };

  let counter = 0;
  const files = new Map(); // path → content
  const write = (rel, content = `// ${rel} ${counter++}: enough text for git to follow this file when it moves\n`) => {
    files.set(rel, content);
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  };
  const remove = (rel) => {
    files.delete(rel);
    fs.rmSync(path.join(root, rel));
    // git keeps no empty folder, and the library reads one as a component.
    for (let dir = path.dirname(path.join(root, rel)); dir !== root && fs.readdirSync(dir).length === 0; dir = path.dirname(dir)) fs.rmdirSync(dir);
  };
  let rules = chance(0.5) ? ['**/README.md'] : [];
  const writeRules = () => fs.writeFileSync(path.join(root, '.forceignore'), `# step ${stats.steps} ${'#'.repeat(stats.steps % 7)}\n${rules.join('\n')}\n`);

  // The component a name of the delta stands for, whatever place it lies in.
  const known = new Map();
  const instances = [];
  const place = (component, at) => {
    const kind = KINDS[component.kind];
    known.set(norm(`${kind.type}:${kind.member(...component.args)}`), { dir: kind.dir, rels: kind.files(...component.args).filter((rel) => !isLeftoverName(rel)) });
    const instance = { ...component, at, rels: kind.files(...component.args) };
    instances.push(instance);
    return instance;
  };
  const pathsOf = (instance) => instance.rels.map((rel) => `${instance.at}/${rel}`);

  fs.writeFileSync(path.join(root, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true},{"path":"pkg2"}]}\n');
  writeRules();
  for (const component of PROJECT) {
    if (!chance(0.8)) continue;
    for (const p of pathsOf(place(component, PLACES[0](KINDS[component.kind].dir)))) write(p);
  }
  for (const stray of STRAYS) if (chance(0.5)) write(stray);

  const snapshot = () => ({ files: new Map(files), deployable: libraryRead(root, true), commit: repo ? repo.commit(`step ${stats.steps}`) : null });
  const initial = snapshot();
  let previous = initial;

  for (let step = 1; step <= steps; step++) {
    stats.steps = step;
    const moved = [];
    const present = instances.filter((i) => pathsOf(i).some((p) => files.has(p)));
    const op = next();
    // Source deleted, leftovers kept: mostly asked of the bundles that have leftovers.
    const withLeftovers = present.filter((i) => ['lwc', 'aura', 'resource'].includes(i.kind));
    const instance = pick(op >= 0.16 && op < 0.28 && withLeftovers.length > 0 && chance(0.8) ? withLeftovers : present);
    const kind = KINDS[instance.kind];
    const here = pathsOf(instance).filter((p) => files.has(p));
    // Only with `shelving`: a bundle goes to the archive folder below its type
    // folder, which the library reads as one bundle `archive`. When that
    // folder holds files .forceignore does not name there, the same step
    // removes all it holds and names the bundle in .forceignore where it now
    // lies: `archive` is emptied but for the bundle that was only moved.
    const inTypeFolder = shelving ? present.filter((i) => ['lwc', 'aura'].includes(i.kind) && i.at === PLACES[0](KINDS[i.kind].dir)) : [];
    const shelved = inTypeFolder.length > 0 && chance(shelving) ? pick(inTypeFolder) : null;
    if (shelved) {
      const archive = PLACES[3](KINDS[shelved.kind].dir);
      const rest = [...files.keys()].filter((p) => p.startsWith(`${archive}/`));
      const ruleFor = (name) => `**/archive/${name}/**`;
      if (rest.some((p) => !rules.includes(ruleFor(p.slice(archive.length + 1).split('/')[0])))) {
        for (const p of rest) remove(p);
        rules = [...new Set([...rules, ruleFor(shelved.args[0])])];
        writeRules();
        stats.shelvedOverRemoved++;
      }
      const target = place(shelved, archive);
      for (const [i, rel] of shelved.rels.entries()) {
        const [from, dest] = [`${shelved.at}/${rel}`, `${target.at}/${rel}`];
        if (!files.has(from)) continue;
        write(dest, files.get(from));
        remove(from);
        moved.push([from, dest, i]);
      }
    } else if (op < 0.16) {
      for (const p of here) remove(p);
    } else if (op < 0.28) {
      for (const p of here) if (!isLeftoverName(p)) remove(p);
    } else if (op < 0.36) {
      remove(pick(here));
    } else if (op < 0.58) {
      const to = pick(PLACES)(kind.dir);
      const target = place(instance, to);
      for (const [i, rel] of instance.rels.entries()) {
        const [from, dest] = [`${instance.at}/${rel}`, `${target.at}/${rel}`];
        if (!files.has(from) || files.has(dest) || (isLeftoverName(rel) && chance(0.3))) continue;
        write(dest, files.get(from));
        remove(from);
        moved.push([from, dest, i]);
      }
    } else if (op < 0.7) {
      const target = place(instance, pick(PLACES)(kind.dir));
      const share = chance(0.5) ? 1 : 0.6;
      for (const rel of instance.rels) if (files.has(`${instance.at}/${rel}`) && !files.has(`${target.at}/${rel}`) && chance(share)) write(`${target.at}/${rel}`);
    } else if (op < 0.8) {
      // A new name, or the same name in another case.
      const args = [...instance.args];
      const last = args.length - 1;
      args[last] = chance(0.4) ? (args[last] === args[last].toUpperCase() ? args[last].toLowerCase() : args[last].toUpperCase()) : `${args[last]}${pick(['2', 'New', 'X'])}`;
      const target = place({ kind: instance.kind, args }, instance.at);
      for (const [i, rel] of instance.rels.entries()) {
        const [from, dest] = [`${instance.at}/${rel}`, `${target.at}/${target.rels[i]}`];
        if (!files.has(from) || files.has(dest)) continue;
        // On a file system that ignores case the two names are one file.
        const content = files.get(from);
        remove(from);
        write(dest, content);
        moved.push([from, dest, i]);
      }
    } else if (op < 0.9) {
      const rule = pick(RULES);
      rules = rules.includes(rule) ? rules.filter((r) => r !== rule) : [...rules, rule];
      writeRules();
    } else if (op < 0.94) {
      write(pick(STRAYS));
    } else {
      const component = pick(PROJECT);
      for (const p of pathsOf(place(component, PLACES[0](KINDS[component.kind].dir)))) if (!files.has(p)) write(p);
    }

    const head = snapshot();
    const found = { deployable: head.deployable, all: libraryRead(root, false) };
    const headFiles = [...head.files.keys()];

    for (const [label, base] of [['step', previous], ['whole', initial]]) {
      const removed = [...base.files.keys()].filter((p) => !head.files.has(p));
      const added = headFiles.filter((p) => !base.files.has(p));
      if (removed.length === 0 && added.length === 0) continue;

      let result;
      if (repo) {
        result = await computeMetadataDelta({ baseRef: base.commit, head: head.commit, paths: ['force-app/', 'pkg2/'], cwd: root });
      } else {
        // git reports a moved file as a rename or as a delete and an add.
        const renames = label === 'step' ? moved.filter(() => chance(0.7)) : [];
        const lines = [
          ...renames.map(([from, to]) => `R100\t${from}\t${to}`),
          ...removed.filter((p) => !renames.some(([from]) => from === p)).map((p) => `D\t${p}`),
          ...added.filter((p) => !renames.some(([, to]) => to === p)).map((p) => `A\t${p}`),
        ];
        result = parseDiffToMetadata(`${lines.join('\n')}\n`, { projectRoot: root, headFiles, baseFiles: [...base.files.keys()] });
      }
      stats.deltas++;
      const context = () => `seed ${seed} step ${step} (${label}) rules [${rules.join(' ')}]\n  removed: ${removed.join(' ')}\n  added: ${added.join(' ')}`;
      const flat = (map) => Object.entries(map).flatMap(([type, members]) => members.map((m) => norm(`${type}:${m}`)));
      const destructive = new Set(flat(result.destructive));
      const additive = new Set(flat(result.additive));
      const heldBack = new Map(result.notDeleted.map((d) => [norm(`${d.type}:${d.member}`), d]));

      // The bundle folders this change took every deployable file out of:
      // what is left in them is no component (see src/lib/deletion-safeguard.js).
      const ignore = sdr.ForceIgnore.findAndCreate(root);
      const neverDeployed = (p) => p.includes('/__tests__/') || ignore.denies(path.join(root, p));
      const emptied = [...new Set(removed.map((p) => path.posix.dirname(p)))]
        .flatMap((dir) => {
          const out = [];
          for (let d = dir; d.includes('/'); d = path.posix.dirname(d)) out.push(d);
          return out;
        })
        .filter((dir) => /\/(lwc|aura|staticresources|uiBundles|genAiFunctions)\/[^/]+$/.test(dir))
        .filter((dir) => headFiles.filter((p) => p.startsWith(`${dir}/`)).every(neverDeployed));
      // They excuse the bundle of that folder only: a file there still counts for every other member.
      const ownerOf = (dir) => norm(`${BUNDLE_TYPES[path.posix.basename(path.posix.dirname(dir))]}:${path.posix.basename(dir)}`);
      const inOwnEmptied = (name, p) => emptied.some((dir) => ownerOf(dir) === name && (p === dir || p.startsWith(`${dir}/`)));

      for (const name of destructive) {
        stats.listed++;
        // 1. Nothing the library still finds is listed as deleted.
        const still = [...(found.deployable.get(name) ?? []), ...(found.all.get(name) ?? [])];
        if (still.length > 0) {
          if (still.every((p) => inOwnEmptied(name, p))) stats.listedOverLeftovers++;
          else stats.wrong.push(`${name} is listed as deleted and the library finds it at ${still.join(', ')}\n  ${context()}`);
        }
        // 2. No file at the head carries the path of one of its files.
        const copies = known.has(name) ? headFiles.filter((p) => !inOwnEmptied(name, p) && carries(p, known.get(name))) : [];
        if (copies.length > 0) stats.wrong.push(`${name} is listed as deleted and ${copies.join(', ')} has the path of its files\n  ${context()}`);
      }

      // 3. What the library found before and finds no more.
      for (const name of base.deployable.keys()) {
        if (found.deployable.has(name) || found.all.has(name) || !known.has(name)) continue;
        stats.real++;
        // Plain: no file with the path of one of its files, no child or member left.
        const copy = headFiles.some((p) => carries(p, known.get(name)));
        const member = name.slice(name.indexOf(':') + 1);
        const inUse = [...found.all.keys()].some((other) => {
          const otherMember = other.slice(other.indexOf(':') + 1);
          return other !== name && (otherMember.startsWith(`${member}.`) || otherMember.startsWith(`${member}/`));
        });
        // A child whose parent lies outside its type folder is in doubt: the
        // library takes every file of the package for a child of that parent.
        const parentInDoubt = member.includes('.') && looseParents(headFiles).has(member.slice(0, member.indexOf('.')));
        const plain = !copy && !inUse && !parentInDoubt;
        const held = heldBack.get(name);
        if (destructive.has(name)) {
          if (plain) stats.plainListed++;
        } else if (removed.filter((p) => carries(p, known.get(name))).every((p) => result.ignored.includes(p))) {
          // .forceignore names its files now: reported as ignored, not as deleted.
          stats.ignoredNow++;
        } else if (plain) {
          stats.plainMissed.push(`${name} is gone with no copy and no child left, and is not listed as deleted (${held?.reason ?? 'no reason given'})\n  ${context()}`);
        } else if (held) {
          stats.heldBack[held.code] = (stats.heldBack[held.code] ?? 0) + 1;
        } else if (additive.has(name)) {
          stats.redeployed++;
        } else {
          stats.silent.push(`${name} is gone for the library and is neither deleted, redeployed nor reported\n  ${context()}`);
        }
      }
    }
    previous = head;
  }

  if (repo) await repo.cleanup();
  else fs.rmSync(root, { recursive: true, force: true });
  return stats;
}

const totals = { steps: 0, deltas: 0, listed: 0, listedOverLeftovers: 0, real: 0, plainListed: 0, heldBack: {}, redeployed: 0, ignoredNow: 0 };

/** Several walks, each from a fresh project, so that no walk drowns in its own leftovers. */
async function search({ seed, walks, steps, git, shelving }) {
  const failures = { wrong: [], silent: [], plainMissed: [] };
  let listed = 0;
  let shelvedOverRemoved = 0;
  for (let i = 0; i < walks; i++) {
    const stats = await walk({ seed: seed * 100 + i, steps, git, shelving });
    for (const key of ['steps', 'deltas', 'listed', 'listedOverLeftovers', 'real', 'plainListed', 'redeployed', 'ignoredNow']) totals[key] += stats[key];
    for (const [code, count] of Object.entries(stats.heldBack)) totals.heldBack[code] = (totals.heldBack[code] ?? 0) + count;
    for (const key of Object.keys(failures)) failures[key].push(...stats[key]);
    listed += stats.listed;
    shelvedOverRemoved += stats.shelvedOverRemoved;
  }
  expect(failures.wrong.slice(0, 3)).toEqual([]);
  expect(failures.silent.slice(0, 3)).toEqual([]);
  expect(failures.plainMissed.slice(0, 3)).toEqual([]);
  // The walks did delete: a safeguard that lists nothing would pass the rest.
  expect(listed).toBeGreaterThan((walks * steps) / 4);
  return { shelvedOverRemoved };
}

describe('the deletion safeguard under random changes', () => {
  // SFDT_SEARCH_STATS=<file> writes the counts of the run to that file.
  afterAll(() => {
    if (process.env.SFDT_SEARCH_STATS) fs.writeFileSync(process.env.SFDT_SEARCH_STATS, `${JSON.stringify(totals)}\n`);
  });

  for (const seed of [11, 12, 13]) {
    it(`U011: seed ${seed}: 100 random changes list no member the library still finds, and drop no deletion in silence`, async () => {
      await search({ seed, walks: 4, steps: 25 });
    }, 60_000);
  }

  it('U011: seed 21: 30 random changes read from git commits list no member the library still finds', async () => {
    await search({ seed: 21, walks: 2, steps: 15, git: true });
  }, 60_000);

  it('U011: seed 31: 100 random changes, with bundles moved into an ignored folder whose other files the same change removes, list no member whose files are still at the head', async () => {
    const { shelvedOverRemoved } = await search({ seed: 31, walks: 4, steps: 25, shelving: 0.3 });
    // The walks did make that change.
    expect(shelvedOverRemoved).toBeGreaterThan(4);
  }, 60_000);

  it('U011: the walks held many plain deletions, all listed, and doubt held back a minority of the rest', () => {
    // A plain deletion that is not listed fails the walk it happens in (see search).
    expect(totals.plainListed).toBeGreaterThan(300);
    expect((totals.heldBack['name-undecided'] ?? 0) / totals.real).toBeLessThan(0.25);
  });
});
