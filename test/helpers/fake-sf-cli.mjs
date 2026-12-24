#!/usr/bin/env node
/**
 * A stand-in for the Salesforce CLI, for tests that must show WHICH org a
 * command acts on. test/helpers/fake-sf.js puts it on PATH as `sf`.
 *
 * It records every call (argv, cwd, the SF_ and SFDT_ environment) as one JSON
 * line in $FAKE_SF_LOG, then behaves like the installed CLI in the respects
 * these tests depend on:
 *
 * - Flags are parsed against test/fixtures/sf-2.161.16/command-flags-typed.json,
 *   which is captured from `sf commands --json` of Salesforce CLI 2.161.16. A
 *   flag the real command does not have fails the call, so a test cannot pass
 *   on an invented flag.
 * - The target org is the --target-org flag, else $SF_TARGET_ORG, else the
 *   `target-org` of the nearest .sf/config.json. That is the fallback the flag's
 *   own help text describes ("Not required if the `target-org` configuration
 *   variable is already set"). With none of them the call fails with the
 *   NoDefaultEnvError captured in test/fixtures/sf-2.161.16/errors.json.
 * - An org is named by alias or by username, alias first, as the flag's
 *   summary in the fixture says ("Username or alias of the target org.").
 *   `orgs` of the state file is keyed by alias; `aliases` may map further
 *   names onto those entries. `afterOrgDisplay: { alias, pointTo }` re-points
 *   an alias right after one `org display` of it, the way a user running
 *   `sf alias set` in another terminal would: what the alias named when it was
 *   looked up is then no longer what it names.
 * - `project retrieve start` writes where the bundled plugin-deploy-retrieve
 *   4.4.7 writes (lib/commands/project/retrieve/start.js): into the project's
 *   default package directory, or under --output-dir when that is given. It
 *   needs an enclosing project, and refuses an --output-dir outside the project
 *   or inside a package directory, with the plugin's own messages.
 * - `project retrieve start` does NOT write a file that `.forceignore` excludes,
 *   and still reports success. The bundled source-deploy-retrieve 13.14.5
 *   (lib/src/convert/streams.js, lib/src/resolve/forceIgnore.js) looks for the
 *   nearest `.forceignore` above the output directory. When there is one, a
 *   file is written only if it already exists or if its path relative to that
 *   `.forceignore` is not excluded by the built-in rules followed by the file's
 *   own, read as one list: a later rule can undo an earlier one. The built-in
 *   rule modelled here is "any path segment that starts with a dot".
 *   Without a `.forceignore` nothing is excluded. A retrieve into a hidden
 *   directory therefore ends with exit code 0, `success: true`, `files: []` and
 *   an empty directory: the answer captured from a real org in
 *   project-retrieve-start-hidden-output-dir-real.json, which is what this
 *   stand-in returns.
 * - `project retrieve start` does NOT write through a symbolic link below the
 *   project directory. The writer of the bundled source-deploy-retrieve 13.14.5
 *   (StandardWriter in lib/src/convert/streams.js, findSymlinkOnPath in
 *   lib/src/utils/fileSystemHandler.js) looks at every path part between the
 *   project directory and the file, and throws when one is a link, wherever the
 *   link leads. The retrieve then fails with the envelope a retrieve from a
 *   real org printed (errors.json, `retrieveStart.retrieveSymlink`): the CLI
 *   reports the writer's error as a failed Metadata API request, under the name
 *   `MetadataTransferError`. The two other refusals of an --output-dir (inside a
 *   package directory, outside the project) print their captured envelopes too.
 * - An org the CLI does not know is answered with the captured
 *   NamedOrgNotFoundError. Its `actions` suggest an alias; the real CLI picks
 *   the nearest signed-in name, the stand-in the first alias of its state file.
 * - `data update record --values` is read the way the bundled plugin-data
 *   5.1.32 reads it (lib/dataUtils.js): quote characters that come in pairs
 *   delimit a value and are dropped, so `Metadata={"a":1}` arrives as the text
 *   `{a:1}` and only `Metadata='{"a":1}'` arrives as an object. The org refuses
 *   text for the complex `Metadata` field of FlowDefinition with the error
 *   captured in data-update-record-metadata-string-real.json.
 *
 * - `retrieveReport` of the state file takes the report of `project retrieve
 *   start` away after the files are written: `"none"` prints nothing, `"garbage"`
 *   prints text that is not JSON, `"no-files"` prints the result without its
 *   `files`. The exit code stays 0. The real CLI was NOT seen doing any of this;
 *   the switch is here so a test can show what sfdt reports when it cannot read
 *   which files were written.
 *
 * - `failRetrieve` of the state file makes chosen `project retrieve start` calls
 *   fail as a whole: `[{ "member": "ApexClass:Alpha", "times": 1 }]` fails the
 *   first call that names that member and lets the later ones through. The call
 *   fails the way one of twelve parallel backup batches failed against a
 *   source-tracked scratch org, on the CLI's local source-tracking store shared
 *   by the parallel processes: exit code 1 and the error captured in
 *   project-retrieve-start-tracking-store-error-real.json. Whether the real CLI
 *   had written files by then was not recorded; the stand-in fails after it has
 *   written them, the harder case for the caller. Which calls have failed
 *   already is kept in a folder next to the state file, one empty file per
 *   failure, so calls that run at the same time cannot miscount.
 * - `retrieveDelayMs` of the state file makes every `project retrieve start` wait
 *   that long after it has written its files, so a test can stop sfdt meanwhile.
 * - `unknownTypes` of the state file lists metadata types the CLI's registry
 *   does not have. A `project retrieve start` that names a member of one fails
 *   as a whole before it retrieves anything, with exit code 1 and the
 *   RegistryError captured from a real org in
 *   project-retrieve-start-registry-error-real.json (there for
 *   ContentWorkspacePermission, which the org lists and the registry of
 *   source-deploy-retrieve 13.14.5 lacks).
 * - Source tracking. Both orgs stand for source-tracked ones. The bundled
 *   source-tracking 8.1.16 keeps its store in the project the call runs in
 *   (`<project>/.sf/orgs/<org id>/`: lib/shared/local/localShadowRepo.js,
 *   `getGitDir`, and lib/shared/remote/remoteSourceTrackingService.js), and
 *   after a retrieve it records the org's version of every component as
 *   retrieved, wherever the files went: a retrieve into an --output-dir made a
 *   scratch org's change disappear from `retrieve preview`. The stand-in keeps
 *   one empty file per component there, so calls that run side by side cannot
 *   spoil each other's record.
 * - `sourceConflicts` of the state file lists members that changed in the org.
 *   Such a member is in conflict when the project the call runs in has a local
 *   file for it in a package directory, and its store does not record the org's
 *   version as retrieved. A `project retrieve start` that names one without
 *   `--ignore-conflicts` fails as a whole before it retrieves anything, with
 *   exit code 1 and the SourceConflictError captured from a real org in
 *   project-retrieve-start-source-conflict-error-real.json: its message counts
 *   the conflicts, and `data` lists each. That holds with `--output-dir` and
 *   with `--manifest` too: source-tracking checks the components of the request
 *   (lib/sourceTracking.js, `scopedPreRetrieve`), not where their files go. In
 *   a project without local changes there is no conflict (`getConflicts` there
 *   returns before it asks the org). With the flag it does not check.
 * - `project retrieve start --manifest <package.xml>` retrieves the members the
 *   manifest names (plain `<types>` with `<members>` and `<name>`; no
 *   wildcards). The recorded call carries them as `manifestMembers`.
 *   `unknownTypes` fails it like a `--metadata` call: the manifest resolver of
 *   source-deploy-retrieve 13.14.5 looks every type up in the same registry.
 *   A `failRetrieve` rule `{ "manifest": true, "times": 1 }` fails manifest
 *   calls instead of calls that name a member.
 * - A file of a type that describes access to other components (Profile,
 *   PermissionSet, MutingPermissionSet, PermissionSetGroup) lists, as `access`,
 *   the other components of the SAME request that the org has, and nothing
 *   else. That is how the Metadata API fills such a file: a Profile retrieved
 *   from a real org in a batch of 100 components held 397 lines, the same
 *   Profile retrieved with the whole inventory in one request 7487.
 * - `notInOrg` of the state file lists members the org does not have. Nothing
 *   is written for them, and the report names each as a `Failed` entry of
 *   `files` with the reason captured from a real org in
 *   project-retrieve-start-one-missing-member-real.json; the retrieve still
 *   exits 0 with `success: true`.
 * - `unnamedFailures` of the state file lists members the org lists and does
 *   not return, and gives its reason for without naming them. Nothing is
 *   written for them, and the report has, for each, the `Failed` entry with an
 *   empty type and an empty name captured from a real org in
 *   project-retrieve-start-failed-entries-without-names-real.json, its reason
 *   naming the member the way the captured one names an object; the retrieve
 *   still exits 0 with `success: true`.
 * - Components without a file of their own. The members of `SHARED_FILES` below
 *   are written the way source-deploy-retrieve 13.14.5 writes them (checked by
 *   running its MetadataApiRetrieve on zips made for it, without an org): all of
 *   one request into the ONE file of their parent, and the report names the
 *   parent and that file, not the components. In a project, the labels already
 *   in the file are kept (lib/src/convert/convertContext/
 *   nonDecompositionFinalizer.js reads the file, adds the retrieved labels and
 *   writes it again), while a workflow file is replaced by what the request
 *   returned. `sharedFileDelayMs` of the state file is the time between that
 *   reading and writing, so a test can show what two retrieves that run side by
 *   side do to the file. `missingFromSharedFile` lists members that are left
 *   out of the file without a word in the report (NOT seen from the real CLI).
 *
 * What an org answers (the JSON bodies) is otherwise NOT captured. The retrieve
 * result has the keys of the captured result with placeholder values; the other
 * bodies are the minimum the code under test reads. Each retrieved file names
 * the org it "came from", so a test can read the outcome as well as the
 * arguments.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ignore from 'ignore';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, '..', 'fixtures', 'sf-2.161.16');
const COMMANDS = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'command-flags-typed.json'), 'utf8'));
const ERRORS = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'errors.json'), 'utf8'));
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));

const argv = process.argv.slice(2);
const cwd = process.cwd();
const state = process.env.FAKE_SF_STATE ? JSON.parse(fs.readFileSync(process.env.FAKE_SF_STATE, 'utf8')) : {};
const orgs = state.orgs ?? {};
const usernameOf = (key) => orgs[key]?.username ?? `${key}@example.invalid`;

/** The entry of `orgs` a --target-org value names: an alias first, then a username. */
function resolveOrgKey(name) {
  const viaAlias = state.aliases?.[name];
  if (viaAlias !== undefined) return orgs[viaAlias] ? viaAlias : null;
  if (orgs[name]) return name;
  return Object.keys(orgs).find((key) => usernameOf(key) === name) ?? null;
}

function record(extra = {}) {
  if (!process.env.FAKE_SF_LOG) return;
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if ((k.startsWith('SF_') || k.startsWith('SFDT_')) && !/AUTH|TOKEN|SECRET|PASSWORD/i.test(k)) env[k] = v;
  }
  fs.appendFileSync(process.env.FAKE_SF_LOG, JSON.stringify({ argv, cwd, env, ...extra }) + '\n');
}

function fail(exitCode, envelope, human) {
  if (argv.includes('--json')) process.stdout.write(JSON.stringify(envelope, null, 2) + '\n');
  else process.stderr.write(`${human ?? `Error (${envelope.name}): ${envelope.message}`}\n`);
  process.exit(exitCode);
}

function ok(result) {
  process.stdout.write(JSON.stringify({ status: 0, result, warnings: [] }, null, 2) + '\n');
  process.exit(0);
}

// ── Which command? The longest run of leading words that names one. ─────────
let command = null;
let rest = argv;
for (let n = Math.min(4, argv.length); n > 0 && !command; n--) {
  const id = argv.slice(0, n).join(':');
  command = COMMANDS.find((c) => c.id === id) ?? null;
  if (command) rest = argv.slice(n);
}
if (!command) {
  record({ command: null });
  process.stderr.write(`fake sf: no fixture for "${argv.join(' ')}"\n`);
  process.exit(127);
}

// ── Parse the flags the way oclif would, from the captured flag table. ──────
const byName = new Map(Object.entries(command.flags));
const byChar = new Map(Object.entries(command.flags).filter(([, f]) => f.char).map(([name, f]) => [f.char, name]));
for (const [name, f] of Object.entries(command.flags)) {
  for (const alias of f.aliases ?? []) {
    if (alias.length === 1) byChar.set(alias, name);
    else byName.set(alias, { ...f, canonical: name });
  }
}
const flags = {};
for (let i = 0; i < rest.length; i++) {
  const token = rest[i];
  let name;
  let inline;
  if (token.startsWith('--')) {
    [name, inline] = token.slice(2).split(/=(.*)/s);
    if (!byName.has(name)) name = undefined;
    else name = byName.get(name).canonical ?? name;
  } else if (token.startsWith('-') && token.length === 2) {
    name = byChar.get(token[1]);
  }
  if (!name) {
    record({ command: command.id, rejected: token });
    process.stderr.write(`Error: Nonexistent flag: ${token}\nSee more help with --help\n`);
    process.exit(2);
  }
  const spec = command.flags[name];
  if (spec.type === 'boolean') {
    flags[name] = true;
    continue;
  }
  const value = inline ?? rest[++i];
  if (spec.multiple) (flags[name] ??= []).push(value);
  else flags[name] = value;
}
for (const [name, spec] of Object.entries(command.flags)) {
  if (flags[name] === undefined) continue;
  const clash = (spec.exclusive ?? []).find((other) => flags[other] !== undefined);
  if (clash) {
    record({ command: command.id, rejected: `--${name} with --${clash}` });
    process.stderr.write(`Error: --${clash} cannot also be provided when using --${name}\n`);
    process.exit(2);
  }
}

// ── Which org? Flag, then $SF_TARGET_ORG, then the project's sf config. ─────
function findUp(start, relative) {
  for (let dir = start; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, relative);
    if (fs.existsSync(candidate)) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}
function configuredTargetOrg() {
  if (process.env.SF_TARGET_ORG) return process.env.SF_TARGET_ORG;
  const dir = findUp(cwd, path.join('.sf', 'config.json'));
  if (!dir) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, '.sf', 'config.json'), 'utf8'))['target-org'] ?? null;
  } catch {
    return null;
  }
}
let org = null;
let orgSource = null;
if (command.flags['target-org']) {
  if (flags['target-org'] !== undefined) {
    org = flags['target-org'];
    orgSource = 'flag';
  } else {
    org = configuredTargetOrg();
    orgSource = org ? 'default' : null;
  }
}
const orgKey = org ? resolveOrgKey(org) : null;
const orgState = orgKey ? orgs[orgKey] : null;

/** The `Type:Name` members a package.xml names; null when the file cannot be read. */
function membersOfManifest(file) {
  let xml;
  try {
    xml = fs.readFileSync(path.resolve(cwd, file), 'utf8');
  } catch {
    return null;
  }
  const text = (value) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const members = [];
  for (const [, block] of xml.matchAll(/<types>([\s\S]*?)<\/types>/g)) {
    const type = text(/<name>([\s\S]*?)<\/name>/.exec(block)?.[1] ?? '');
    for (const [, name] of block.matchAll(/<members>([\s\S]*?)<\/members>/g)) members.push(`${type}:${text(name)}`);
  }
  return members;
}
const manifestMembers =
  command.id === 'project:retrieve:start' && flags.manifest !== undefined ? membersOfManifest(flags.manifest) : undefined;

/** The project a retrieve runs in, as it is now: a throwaway one is gone when a test looks. */
function describeProject() {
  const root = findUp(cwd, 'sfdx-project.json');
  if (!root) return { projectRoot: null };
  const localConfig = path.join(root, '.sf', 'config.json');
  return {
    projectRoot: root,
    projectFile: JSON.parse(fs.readFileSync(path.join(root, 'sfdx-project.json'), 'utf8')),
    localConfig: fs.existsSync(localConfig) ? JSON.parse(fs.readFileSync(localConfig, 'utf8')) : null,
    mode: fs.statSync(root).mode & 0o777,
  };
}

// `org` is what the caller named; `orgId` is the org that name stands for now.
record({
  command: command.id,
  flags,
  org,
  orgSource,
  orgId: orgState?.id ?? null,
  ...(manifestMembers !== undefined ? { manifestMembers } : {}),
  ...(command.id === 'project:retrieve:start' ? describeProject() : {}),
});

if (command.flags['target-org']) {
  if (!org) fail(1, ERRORS.noDefaultEnv);
  if (!orgState) {
    const e = ERRORS.namedOrgNotFound;
    const [suggested] = Object.keys(orgs);
    fail(2, {
      ...e,
      actions: suggested ? e.actions.map((action) => action.replace('<alias>', suggested)) : [],
      message: e.message.replace('no-such-alias', org),
    });
  }
}

// ── Behave. ────────────────────────────────────────────────────────────────
const projectRoot = findUp(cwd, 'sfdx-project.json');
const packageDirs = () =>
  JSON.parse(fs.readFileSync(path.join(projectRoot, 'sfdx-project.json'), 'utf8')).packageDirectories ?? [];
const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** Whether the Salesforce CLI would leave `file` unwritten because of `.forceignore`. */
function forceIgnored(file) {
  const dir = findUp(path.dirname(file), '.forceignore');
  if (!dir) return false;
  return ignore()
    .add(`**/.*\n${fs.readFileSync(path.join(dir, '.forceignore'), 'utf8')}`)
    .ignores(path.relative(dir, file).split(path.sep).join('/'));
}

/** The first symbolic link among the path parts between `root` (not checked) and `file`. */
function symlinkOnPath(root, file) {
  const parts = path.relative(root, file).split(path.sep).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const candidate = path.join(root, ...parts.slice(0, i + 1));
    try {
      if (fs.lstatSync(candidate).isSymbolicLink()) return candidate;
    } catch {
      /* nothing there yet: not a link */
    }
  }
  return null;
}

/**
 * `--values` of `sf data update record`, as an object. Pairs are separated by
 * whitespace outside quotes. A quote character opens or closes a quoted stretch
 * and is dropped, unless it is the only one of its kind in the text or sits
 * inside a stretch quoted with the other kind. A value that has both braces is
 * JSON when it parses and plain text when it does not.
 */
function parseValues(text) {
  const trimmed = text.trim();
  const paired = { "'": trimmed.split("'").length > 2, '"': trimmed.split('"').length > 2 };
  const pairs = [];
  let open = null;
  let current = '';
  for (const char of trimmed) {
    if ((char === "'" || char === '"') && paired[char] && (open === null || open === char)) {
      open = open === null ? char : null;
    } else if (open === null && /\s/.test(char)) {
      if (current) pairs.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  if (current) pairs.push(current);

  const values = {};
  for (const pair of pairs) {
    const at = pair.indexOf('=');
    if (at === -1) fail(1, { name: 'Error', message: `fake sf: malformed --values pair "${pair}"`, exitCode: 1, status: 1 });
    const raw = pair.slice(at + 1);
    let value = raw;
    if (raw.includes('{') && raw.includes('}')) {
      try {
        value = JSON.parse(raw);
      } catch {
        /* not JSON: the text goes to the org as it is */
      }
    } else if (/^\s*(true|false)\s*$/i.test(raw)) {
      value = raw.trim().toLowerCase() === 'true';
    }
    values[pair.slice(0, at)] = value;
  }
  return values;
}

/**
 * Whether this call is one of the first `rule.times` that `rule` fails. Each
 * failure is claimed by creating a file that must not exist yet, so two calls
 * that run at the same time never claim the same one.
 */
function claimFailure(rule) {
  if (!process.env.FAKE_SF_STATE) return false;
  const dir = `${process.env.FAKE_SF_STATE}.failures`;
  fs.mkdirSync(dir, { recursive: true });
  for (let n = 1; n <= (rule.times ?? 1); n++) {
    try {
      const name = rule.manifest ? 'manifest' : rule.member.replace(/[^A-Za-z0-9]/g, '_');
      fs.writeFileSync(path.join(dir, `${name}-${n}`), '', { flag: 'wx' });
      return true;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
    }
  }
  return false;
}

// Metadata types whose components are written into the file of their parent.
const SHARED_FILES = {
  CustomLabel: { parent: 'CustomLabels', element: 'labels', fileOf: () => ['labels', 'CustomLabels.labels-meta.xml'] },
  WorkflowAlert: { parent: 'Workflow', element: 'alerts', fileOf: (object) => ['workflows', `${object}.workflow-meta.xml`] },
  WorkflowRule: { parent: 'Workflow', element: 'rules', fileOf: (object) => ['workflows', `${object}.workflow-meta.xml`] },
};

/** Write the members of one request that have no file of their own; the report's entries for the files. */
async function writeSharedFiles(dest, members) {
  const parents = new Map();
  for (const member of members) {
    const [type, name] = member.split(':');
    const { parent, element, fileOf } = SHARED_FILES[type];
    const [parentName, child] = type === 'CustomLabel' ? [parent, name] : name.split('.');
    const file = path.join(dest, ...fileOf(parentName));
    if (!parents.has(file)) parents.set(file, { type: parent, fullName: parentName, blocks: new Map() });
    if ((state.missingFromSharedFile ?? []).includes(member)) continue;
    parents
      .get(file)
      .blocks.set(`${element}:${child}`, `    <${element}>\n        <fullName>${child}</fullName>\n        <org>${org}</org>\n    </${element}>`);
  }
  const entries = [];
  for (const [file, { type, fullName, blocks }] of parents) {
    const all = new Map();
    if (type === 'CustomLabels' && flags['output-dir'] === undefined && fs.existsSync(file)) {
      for (const [block, name] of fs.readFileSync(file, 'utf8').matchAll(/ {4}<labels>\s*<fullName>([^<]*)<[\s\S]*?<\/labels>/g)) {
        all.set(`labels:${name}`, block);
      }
    }
    if (state.sharedFileDelayMs) await new Promise((resolve) => setTimeout(resolve, state.sharedFileDelayMs));
    for (const [key, block] of blocks) all.set(key, block);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `<?xml version="1.0" encoding="UTF-8"?>\n<${type} xmlns="http://soap.sforce.com/2006/04/metadata">\n${[...all.values()].join('\n')}\n</${type}>\n`,
    );
    entries.push({ fullName, type, state: 'Created', filePath: file });
  }
  return entries;
}

switch (command.id) {
  case 'org:display': {
    const move = state.afterOrgDisplay;
    if (move && move.alias === org && process.env.FAKE_SF_STATE) {
      // Answer for the org the alias names now; from the next call on it names another.
      const { afterOrgDisplay: _done, ...rest } = state;
      fs.writeFileSync(
        process.env.FAKE_SF_STATE,
        JSON.stringify({ ...rest, aliases: { ...state.aliases, [move.alias]: move.pointTo } }),
      );
    }
    // No isSandbox key: the real command does not return one.
    ok({
      id: orgState.id,
      username: usernameOf(orgKey),
      instanceUrl: 'https://example.invalid',
      accessToken: '<redacted>',
      alias: orgKey,
      apiVersion: '68.0',
      connectedStatus: 'Connected',
    });
    break;
  }

  case 'org:list': {
    const entry = (alias, o) => ({
      alias,
      username: usernameOf(alias),
      orgId: o.id,
      instanceUrl: 'https://example.invalid',
      isSandbox: o.isSandbox === true,
    });
    const all = Object.entries(orgs).map(([alias, o]) => entry(alias, o));
    ok({
      other: all.filter((o) => !o.isSandbox),
      sandboxes: all.filter((o) => o.isSandbox),
      nonScratchOrgs: all,
      devHubs: [],
      scratchOrgs: [],
    });
    break;
  }

  case 'org:list:metadata-types':
    ok({ metadataObjects: Object.keys(orgState.members ?? {}).map((xmlName) => ({ xmlName })) });
    break;

  case 'org:list:metadata':
    ok(
      (orgState.members?.[flags['metadata-type']] ?? []).map((fullName) => ({
        fullName,
        type: flags['metadata-type'],
        lastModifiedDate: '2026-01-01T00:00:00.000Z',
      })),
    );
    break;

  case 'project:retrieve:start': {
    if (!projectRoot) {
      fail(1, {
        name: 'InvalidProjectWorkspaceError',
        message: `${cwd} does not contain a valid Salesforce DX project.`,
        exitCode: 1,
        status: 1,
      });
    }
    let dest;
    let staged;
    if (flags['output-dir'] !== undefined) {
      const resolved = path.resolve(cwd, flags['output-dir']);
      if (packageDirs().some((d) => inside(path.join(projectRoot, d.path), resolved))) {
        const e = ERRORS.retrieveStart.retrieveTargetDirOverlapsPackage;
        fail(1, { ...e, message: e.message.replace('%s', flags['output-dir']) });
      }
      if (!inside(projectRoot, resolved)) {
        const e = ERRORS.retrieveStart.outputDirOutsideProject;
        fail(1, { ...e, message: e.message.replace('%s', flags['output-dir']) });
      }
      dest = resolved;
      // An --output-dir is filled through <output-dir>/main/default, which is
      // moved up afterwards: that is the path `.forceignore` is asked about.
      staged = path.join(resolved, 'main', 'default');
    } else {
      const dirs = packageDirs();
      const def = dirs.find((d) => d.default) ?? dirs[0];
      dest = path.join(projectRoot, def.path, 'main', 'default');
      staged = dest;
    }
    const files = [];
    if (manifestMembers === null) {
      fail(1, { name: 'Error', message: `fake sf: cannot read the manifest ${flags.manifest}`, exitCode: 1, status: 1 });
    }
    const members = manifestMembers ?? flags.metadata ?? [];
    const ACCESS_TYPES = ['Profile', 'PermissionSet', 'MutingPermissionSet', 'PermissionSetGroup'];
    const inOrg = (member) => ![...(state.notInOrg ?? []), ...(state.unnamedFailures ?? [])].includes(member);
    // What a file that describes access can say: the other components of this request.
    const describable = members.filter((member) => inOrg(member) && !ACCESS_TYPES.includes(member.split(':')[0])).sort();
    const unknownType = members.map((member) => member.split(':')[0]).find((type) => (state.unknownTypes ?? []).includes(type));
    if (unknownType) {
      const e = fixture('project-retrieve-start-registry-error-real.json');
      fail(1, {
        ...e,
        message: e.message.replace('ContentWorkspacePermission', unknownType),
        ...(flags['output-dir'] !== undefined ? { outputDir: dest } : {}),
      });
    }
    const trackingStore = path.join(projectRoot, '.sf', 'orgs', orgState.id, 'localSourceTracking');
    const recordOf = (member) => path.join(trackingStore, encodeURIComponent(member));
    fs.mkdirSync(trackingStore, { recursive: true });
    const localFileOf = (member) => {
      const [type, ...nameParts] = member.split(':');
      return packageDirs()
        .map((d) => path.join(projectRoot, d.path, 'main', 'default', type, `${nameParts.join(':')}.retrieved.json`))
        .find((file) => fs.existsSync(file));
    };
    const conflicts = flags['ignore-conflicts']
      ? []
      : members.filter(
          (member) => (state.sourceConflicts ?? []).includes(member) && localFileOf(member) && !fs.existsSync(recordOf(member)),
        );
    if (conflicts.length > 0) {
      const e = fixture('project-retrieve-start-source-conflict-error-real.json');
      const [conflict] = e.data;
      fail(1, {
        ...e,
        message: e.message.replace(/^\d+/, conflicts.length),
        data: conflicts.map((member) => {
          const [type, ...nameParts] = member.split(':');
          return { ...conflict, fullName: nameParts.join(':'), type, filePath: localFileOf(member) };
        }),
      });
    }
    const [missingEntry] = fixture('project-retrieve-start-one-missing-member-real.json').result.files;
    const namelessEntry = fixture('project-retrieve-start-failed-entries-without-names-real.json').result.files.find(
      (file) => file.state === 'Failed',
    );
    for (const member of members) {
      const [type, ...nameParts] = member.split(':');
      if ((state.unnamedFailures ?? []).includes(member)) {
        files.push({ ...namelessEntry, error: namelessEntry.error.replace('ConversationEntryCopy', nameParts.join(':')) });
        continue;
      }
      if ((state.notInOrg ?? []).includes(member)) {
        const fullName = nameParts.join(':');
        files.push({ ...missingEntry, fullName, type, error: `Entity of type '${type}' named '${fullName}' cannot be found` });
        continue;
      }
      if (SHARED_FILES[type]) continue; // written together, below
      const relative = path.join(type, `${nameParts.join(':')}.retrieved.json`);
      const file = path.join(dest, relative);
      if (!fs.existsSync(file) && forceIgnored(path.join(staged, relative))) continue;
      const link = symlinkOnPath(projectRoot, path.join(staged, relative));
      if (link) {
        const e = ERRORS.retrieveStart.retrieveSymlink;
        const values = [path.join(staged, relative), path.relative(projectRoot, link), projectRoot];
        fail(1, { ...e, message: e.message.replace(/%s/g, () => values.shift()) });
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const access = ACCESS_TYPES.includes(type) ? { access: describable } : {};
      fs.writeFileSync(file, JSON.stringify({ member, org, orgId: orgState.id, ...access }) + '\n');
      files.push({ fullName: nameParts.join(':'), type, state: 'Created', filePath: file });
    }
    files.push(...(await writeSharedFiles(dest, members.filter((member) => SHARED_FILES[member.split(':')[0]] && inOrg(member)))));
    if (state.retrieveDelayMs) await new Promise((resolve) => setTimeout(resolve, state.retrieveDelayMs));
    const failing = (state.failRetrieve ?? []).find(
      (rule) => (rule.manifest ? manifestMembers !== undefined : members.includes(rule.member)) && claimFailure(rule),
    );
    if (failing) {
      const e = fixture('project-retrieve-start-tracking-store-error-real.json');
      fail(1, { ...e, ...(flags['output-dir'] !== undefined ? { outputDir: dest } : {}) });
    }
    for (const file of files) {
      if (file.state !== 'Failed') fs.writeFileSync(recordOf(`${file.type}:${file.fullName}`), '');
    }
    if (state.retrieveReport === 'none') process.exit(0);
    if (state.retrieveReport === 'garbage') {
      process.stdout.write('Warning: something went wrong\nnot json at all\n');
      process.exit(0);
    }
    if (argv.includes('--json')) {
      // The keys of the captured result. What the org returned (fileProperties)
      // is the same whether or not a file was written.
      const captured = fixture(
        files.length === 0
          ? 'project-retrieve-start-hidden-output-dir-real.json'
          : 'project-retrieve-start-output-dir-real.json',
      ).result;
      const [property] = captured.fileProperties;
      if (state.retrieveReport === 'no-files') {
        const { files: _lost, ...withoutFiles } = captured;
        ok(withoutFiles);
      }
      ok({
        ...captured,
        fileProperties: members.map((member) => {
          const [type, ...nameParts] = member.split(':');
          const fullName = nameParts.join(':');
          return { ...property, fileName: `unpackaged/${type}/${fullName}`, fullName, type };
        }),
        files,
      });
    }
    process.stdout.write(
      files.length === 0 ? 'Warning: Nothing retrieved\n' : `Retrieved ${files.length} component(s) from ${org}\n`,
    );
    process.exit(0);
    break;
  }

  case 'project:generate:manifest': {
    const dir = path.resolve(cwd, flags['output-dir'] ?? '.');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${flags.name ?? 'package'}.xml`), '<Package/>\n');
    process.exit(0);
    break;
  }

  case 'project:deploy:start':
  case 'project:deploy:validate':
  case 'project:deploy:quick':
  case 'project:deploy:report': {
    const result = {
      id: '0Af000000000000AAA',
      status: 'Succeeded',
      success: true,
      numberComponentsTotal: 1,
      numberComponentErrors: 0,
      numberTestsCompleted: 0,
      details: { componentFailures: [] },
    };
    if (argv.includes('--json')) ok(result);
    process.stdout.write(`Deploy ID: ${result.id}\nStatus: Succeeded\nTarget Org: ${org}\n`);
    process.exit(0);
    break;
  }

  case 'data:query':
    ok({ records: orgState.records ?? [], totalSize: (orgState.records ?? []).length, done: true });
    break;

  case 'data:update:record': {
    const values = parseValues(flags.values ?? '');
    if (flags.sobject === 'FlowDefinition' && typeof values.Metadata === 'string') {
      const e = fixture('data-update-record-metadata-string-real.json');
      const message = e.message.replace('{activeVersionNumber:0}', values.Metadata);
      fail(1, { ...e, message, data: { ...e.data, message } });
    }
    ok({ id: flags['record-id'], success: true, errors: [] });
    break;
  }

  default:
    process.stderr.write(`fake sf: no behaviour for ${command.id}\n`);
    process.exit(127);
}
