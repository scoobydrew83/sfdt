import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execa } from './exec.js';
import { runBackup } from './monitor-runner.js';
import { oneLine, result, summarize } from './check-result.js';
import { describeChannels, dispatchSnapshot, summarizeDispatch } from './notifier.js';
import { meetsThreshold } from './check-status.js';
import { createSourceResolver } from './metadata-registry.js';
import { showControlChars } from './control-chars.js';
import { canBeFoundInSharedFile, componentsInSharedFile, decodedName, sharedFileOf } from './shared-metadata-files.js';

const SOURCE_DIR = 'force-app/main/default';
const MARKER = 'sfdt-backup.json';
const MAX_ATTEMPTS = 5;
const MAX_NAMES = 50;
const MAX_NAME_LENGTH = 200;
const MAX_NAMES_IN_CHANNEL = 20;
const MAX_CHANNEL_TEXT = 2800;
const GIT_OUTPUT = 512 * 1024 * 1024;

const NO_HOOKS_AND_NO_HELPERS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.splitIndex=false'];
const FALLBACK_IDENTITY = {
  GIT_AUTHOR_NAME: 'sfdt backup',
  GIT_AUTHOR_EMAIL: 'sfdt-backup@localhost',
  GIT_COMMITTER_NAME: 'sfdt backup',
  GIT_COMMITTER_EMAIL: 'sfdt-backup@localhost',
};
const FOLDER_CONTENT = {
  ReportFolder: 'Report',
  DashboardFolder: 'Dashboard',
  DocumentFolder: 'Document',
  EmailFolder: 'EmailTemplate',
  EmailTemplateFolder: 'EmailTemplate',
};
const ORDER_VARIES = new Set(['CleanDataService']);

export const defaultBackupBranch = (orgAlias) => `sfdt-backup/${String(orgAlias).replace(/[^a-z0-9_-]/gi, '_')}`;

const withoutCredentials = (text) => String(text).replace(/:\/\/[^/\s@]+@/g, '://');

function reasonOf(done) {
  const lines = String(done.stderr || done.stdout || done.shortMessage || 'git gave no reason').split('\n');
  const said = lines.map((line) => line.trim()).filter((line) => line && !/^(hint|To|warning: push negotiation)\b/.test(line));
  return showControlChars(oneLine(withoutCredentials(said.join(' ')), 600));
}

function gitIn(cwd) {
  const run = (args, { env = {}, ...options } = {}) =>
    execa('git', [...NO_HOOKS_AND_NO_HELPERS, ...args], {
      cwd,
      env: { LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', ...env },
      reject: false,
      maxBuffer: GIT_OUTPUT,
      ...options,
    });
  const must = async (what, args, options) => {
    const done = await run(args, options);
    if (done.failed) throw new Error(`${what}: ${reasonOf(done)}`);
    return done.stdout;
  };
  const commitAt = async (ref) => (await run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).stdout?.trim() || null;
  const isAncestor = async (older, newer) => !(await run(['merge-base', '--is-ancestor', older, newer])).failed;
  return { run, must, commitAt, isAncestor };
}

async function remoteOf(git) {
  const remotes = (await git.must('The remotes could not be read', ['remote'])).split('\n').filter(Boolean);
  return remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : null;
}

async function readRemote(git, remote, ref) {
  const listed = await git.must(`${remote} could not be read`, ['ls-remote', '--symref', remote, 'HEAD', ref]);
  let tip = null;
  let defaultBranch = null;
  for (const line of listed.split('\n')) {
    const [value, name] = line.split('\t');
    if (name === ref) tip = value;
    if (name === 'HEAD' && value.startsWith('ref: refs/heads/')) defaultBranch = value.slice('ref: refs/heads/'.length);
  }
  return { tip, defaultBranch };
}

async function openBranch(git, { branch, orgAlias, config, push }) {
  if ((await git.run(['rev-parse', '--git-dir'])).failed) {
    throw new Error('--commit needs a git repository, and the project is not in one.');
  }
  const ref = `refs/heads/${branch}`;
  if (/^(-|refs\/)|^HEAD$/.test(branch) || (await git.run(['check-ref-format', ref])).failed) {
    throw new Error(`"${showControlChars(branch)}" is not a valid name for a git branch.`);
  }
  const same = (other) => other?.toLowerCase() === branch.toLowerCase();
  const remote = await remoteOf(git);
  if (push && !remote) throw new Error('--push needs a remote: the repository has no "origin" and not exactly one other remote.');
  const tracking = `refs/remotes/${remote}/${branch}`;

  const refuseDefault = (name) => {
    if (same(name)) throw new Error(`"${branch}" is the default branch. A backup goes on a branch of its own.`);
  };
  const checkOwner = async (tip) => {
    let marker = null;
    try {
      marker = JSON.parse((await git.run(['cat-file', 'blob', `${tip}:${MARKER}`])).stdout);
    } catch {
    }
    if (marker?.branch !== branch) {
      throw new Error(`The branch "${branch}" exists and was not created by sfdt as a backup branch. Name another one with --branch.`);
    }
    if (marker.org !== orgAlias) {
      throw new Error(`The branch "${branch}" holds the backup of "${showControlChars(marker.org)}", not of "${orgAlias}". Name another one with --branch.`);
    }
  };

  const locate = async () => {
    const checkedOut = (await git.must('The worktrees could not be read', ['worktree', 'list', '--porcelain'])).split('\n');
    if (checkedOut.some((line) => line.startsWith('branch refs/heads/') && same(line.slice('branch refs/heads/'.length)))) {
      throw new Error(`"${branch}" is checked out. A backup goes on a branch of its own.`);
    }
    refuseDefault(config.defaultBranch);
    if (remote) {
      const head = (await git.run(['symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`])).stdout;
      refuseDefault(head?.slice(`refs/remotes/${remote}/`.length));
    }
    let there = null;
    if (push) {
      const state = await readRemote(git, remote, ref);
      refuseDefault(state.defaultBranch);
      if (state.tip) {
        await git.must(`"${branch}" could not be fetched from ${remote}`, [
          'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', remote, `+${ref}:${tracking}`,
        ]);
        there = await git.commitAt(tracking);
      }
    } else if (remote) {
      there = await git.commitAt(tracking);
    }
    const here = await git.commitAt(ref);
    for (const tip of new Set([here, there].filter(Boolean))) await checkOwner(tip);
    let base = here ?? there;
    if (here && there && here !== there) {
      if (await git.isAncestor(here, there)) base = there;
      else if (!(await git.isAncestor(there, here))) {
        throw new Error(
          `The branch "${branch}" here and the one on ${remote} went apart: each has a commit the other lacks. ` +
            `To go on from the one on ${remote}, delete the local one (git branch -D ${branch}).`,
        );
      }
    }
    return { here, there, base };
  };
  const remoteTip = async () => (await readRemote(git, remote, ref)).tip;
  return { ref, remote, locate, remoteTip };
}

const typeOf = (name) => FOLDER_CONTENT[name] ?? name;
const keyOf = (type, name) => `${typeOf(type)}:${decodedName(name).replace(/\/$/, '')}`;
const keyOfMember = (member) => {
  const cut = member.indexOf(':');
  return keyOf(member.slice(0, cut), member.slice(cut + 1));
};

function componentsOf(files) {
  const resolver = createSourceResolver(files);
  const components = new Map();
  for (const file of files) {
    const found = resolver.resolve(file) ?? resolver.unlistable(file);
    const key = found ? keyOf(found.type, found.member) : file;
    if (!components.has(key)) {
      components.set(key, {
        name: found ? `${found.type}:${found.member}` : file,
        type: found?.type ?? null,
        parent: found?.parent ? { type: found.parent.type, key: keyOf(found.parent.type, found.parent.member) } : null,
        files: [],
      });
    }
    components.get(key).files.push(file);
  }
  return components;
}

function inOneOrder(lines) {
  const depth = (line) => line.search(/\S/);
  const blocks = [];
  for (const line of lines) {
    if (blocks.length > 0 && (depth(line) !== depth(lines[0]) || line.trim().startsWith('</'))) blocks.at(-1).push(line);
    else blocks.push([line]);
  }
  return blocks
    .map(([first, ...rest]) => (rest.length > 1 ? [first, ...inOneOrder(rest.slice(0, -1)), rest.at(-1)].join('\n') : [first, ...rest].join('\n')))
    .sort();
}
const ordered = (text) => inOneOrder(text.trimEnd().split(/\r?\n/)).join('\n');

function readEvidence({ confirmed, unconfirmed, partial, askedTypes, unlistedTypes, overwritten }) {
  const partsOfFile = new Map();
  for (const member of unconfirmed) {
    const cut = member.indexOf(':');
    const [type, name] = [member.slice(0, cut), member.slice(cut + 1)];
    const file = sharedFileOf(type, name);
    if (file && file !== member) partsOfFile.set(keyOfMember(file), [...(partsOfFile.get(keyOfMember(file)) ?? []), { type, key: keyOf(type, name) }]);
  }
  return {
    confirmed: new Set(confirmed.map(keyOfMember)),
    unconfirmed: new Set(unconfirmed.map(keyOfMember)),
    partial: new Set(partial.map(keyOfMember)),
    asked: new Set(askedTypes.map(typeOf)),
    unlisted: new Set(unlistedTypes.map(typeOf)),
    overwritten: new Set(overwritten.map((file) => `${SOURCE_DIR}/${file.split(path.sep).join('/')}`)),
    partsOfFile,
  };
}

function isGone(component, key, seen) {
  const { type, parent } = component;
  if (!type || seen.unconfirmed.has(key) || seen.confirmed.has(key) || seen.partsOfFile.has(key)) return false;
  if (seen.unlisted.has(typeOf(type)) || (parent && seen.unlisted.has(typeOf(parent.type)))) return false;
  if (parent && seen.confirmed.has(parent.key)) return true;
  if (parent && seen.unconfirmed.has(parent.key)) return false;
  return seen.asked.has(typeOf(parent?.type ?? type));
}

async function compare(git, base, retrieved, seen) {
  const recorded = new Map();
  if (base) {
    const listed = await git.must('The last backup could not be read', ['ls-tree', '-r', '-z', '--full-tree', base, '--', SOURCE_DIR]);
    for (const entry of listed.split('\0').filter(Boolean)) {
      const tab = entry.indexOf('\t');
      recorded.set(entry.slice(tab + 1), entry.slice(0, tab).split(' ')[2]);
    }
  }
  const textOf = (blob) => git.must('A recorded file could not be read', ['cat-file', 'blob', blob], { stripFinalNewline: false });
  const before = componentsOf([...recorded.keys()]);
  const now = componentsOf([...retrieved.keys()]);
  const next = new Map(recorded);
  const report = { added: [], changed: [], deleted: [], kept: [], partial: [] };

  const lacksPart = async (key, old) => {
    for (const part of seen.partsOfFile.get(key) ?? []) {
      if (!canBeFoundInSharedFile(part.type)) return true;
      const held = componentsInSharedFile(key, await textOf(recorded.get(old.files[0])));
      if (!held || held.has(part.key)) return true;
    }
    return false;
  };
  const isUncertain = async (key, component, old) =>
    seen.unconfirmed.has(key) ||
    seen.partial.has(key) ||
    component.files.some((file) => seen.overwritten.has(file)) ||
    (component.parent && seen.unconfirmed.has(component.parent.key) && !seen.confirmed.has(key)) ||
    lacksPart(key, old);

  for (const [key, old] of before) {
    if (now.has(key)) continue;
    if (isGone(old, key, seen)) {
      report.deleted.push(old.name);
      for (const file of old.files) next.delete(file);
    } else {
      report.kept.push(old.name);
    }
  }
  for (const [key, component] of now) {
    const old = before.get(key);
    if (old && (await isUncertain(key, component, old))) {
      report.kept.push(old.name);
      continue;
    }
    if (seen.partial.has(key)) report.partial.push(component.name);
    let changed = false;
    for (const file of old?.files ?? []) {
      if (retrieved.has(file)) continue;
      next.delete(file);
      changed = true;
    }
    for (const file of component.files) {
      const [was, is] = [recorded.get(file), retrieved.get(file)];
      if (was === is) continue;
      if (was && ORDER_VARIES.has(component.type) && ordered(await textOf(was)) === ordered(await textOf(is))) continue;
      next.set(file, is);
      changed = true;
    }
    if (!old) report.added.push(component.name);
    else if (changed) report.changed.push(component.name);
  }
  for (const names of Object.values(report)) names.sort();
  return { recorded, next, report };
}

const shownName = (name) => showControlChars(name).slice(0, MAX_NAME_LENGTH);

function someOf(names, max) {
  const more = names.length > max ? ` (+${names.length - max} more)` : '';
  return `${names.slice(0, max).map(shownName).join(', ')}${more}`;
}

function headline({ first, added, changed, deleted }) {
  if (first) return `first backup, ${added.length} component(s)`;
  if (added.length + changed.length + deleted.length === 0) return 'no change since the last backup';
  return `${added.length} added, ${changed.length} changed, ${deleted.length} deleted`;
}

export function describeChanges(commit, { max = MAX_NAMES } = {}) {
  const { first, added, changed, deleted, kept, partial, unlistedTypes } = commit;
  const all = first
    ? []
    : [...added.map((name) => `+ ${shownName(name)}`), ...changed.map((name) => `~ ${shownName(name)}`), ...deleted.map((name) => `- ${shownName(name)}`)];
  const lines = all.slice(0, max);
  if (all.length > max) lines.push(`(${all.length - max} more)`);
  if (kept.length > 0) lines.push(`${kept.length} component(s) not confirmed in this run, kept as last recorded: ${someOf(kept, 10)}`);
  if (partial.length > 0) lines.push(`${partial.length} file(s) recorded with only part of their access: ${someOf(partial, 10)}`);
  if (unlistedTypes.length > 0) lines.push(`${unlistedTypes.length} metadata type(s) could not be listed: ${someOf(unlistedTypes, 10)}`);
  return lines;
}

async function hashFiles(git, outDir) {
  const entries = await fs.readdir(outDir, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  const odd = files.find((file) => file.includes('\n'));
  if (odd) throw new Error(`A file name with a line break cannot be recorded: ${showControlChars(odd)}`);
  const hashed = await git.must('The files could not be stored', ['hash-object', '-w', '--no-filters', '--stdin-paths'], { input: `${files.join('\n')}\n` });
  const blobs = hashed.trim().split('\n');
  return new Map(files.map((file, i) => [`${SOURCE_DIR}/${path.relative(outDir, file).split(path.sep).join('/')}`, blobs[i]]));
}

async function writeTree(git, { base, recorded, next, marker }) {
  const noBlob = '0'.repeat(marker.length);
  const gone = [...recorded.keys()].filter((file) => !next.has(file)).map((file) => `0 ${noBlob}\t${file}\0`);
  const put = [...next].filter(([file, blob]) => recorded.get(file) !== blob).map(([file, blob]) => `100644 ${blob}\t${file}\0`);
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-backup-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(folder, 'index') };
    const failed = 'The commit could not be prepared';
    await git.must(failed, ['read-tree', base ?? '--empty'], { env });
    await git.must(failed, ['update-index', '-z', '--index-info'], { env, input: `100644 ${marker}\t${MARKER}\0${gone.join('')}${put.join('')}` });
    return await git.must(failed, ['write-tree'], { env });
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
}

async function identity(git) {
  for (const who of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    if ((await git.run(['-c', 'user.useConfigOnly=true', 'var', who])).failed) return FALLBACK_IDENTITY;
  }
  return {};
}

async function record(git, place, { branch, orgAlias, push, outDir, evidence }) {
  const retrieved = await hashFiles(git, outDir);
  const seen = readEvidence(evidence);
  const about = 'Written by "sfdt monitor backup --commit". Each commit on this branch is one backup of the org.';
  const marker = await git.must('The commit could not be prepared', ['hash-object', '-w', '--stdin'], {
    input: `${JSON.stringify({ about, branch, org: orgAlias }, null, 2)}\n`,
  });
  let lastError;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const { here, there, base } = await place.locate();
    const { recorded, next, report } = await compare(git, base, retrieved, seen);
    const commit = { branch, first: !base, sha: base, pushed: false, ...report, unlistedTypes: evidence.unlistedTypes };
    if (!base || report.added.length + report.changed.length + report.deleted.length > 0) {
      const tree = await writeTree(git, { base, recorded, next, marker });
      const message = [`Org backup (${shownName(orgAlias)}): ${headline(commit)}`, '', ...describeChanges(commit)].join('\n');
      commit.sha = await git.must('The commit could not be made', ['commit-tree', tree, ...(base ? ['-p', base] : []), '-F', '-'], {
        env: await identity(git),
        input: `${message.trimEnd()}\n`,
      });
    }

    let pushError = null;
    if (push && commit.sha !== there) {
      const pushed = await git.run(['push', '--quiet', '--recurse-submodules=no', place.remote, `${commit.sha}:${place.ref}`]);
      if (pushed.failed) {
        pushError = reasonOf(pushed);
        const moved = await place.remoteTip().then((tip) => tip !== there, () => false);
        if (moved) {
          lastError = pushError;
          continue;
        }
      }
    }
    commit.pushed = push && !pushError;
    if (commit.sha !== here) {
      const updated = await git.run(['update-ref', '-m', 'sfdt monitor backup', place.ref, commit.sha, here ?? '']);
      if (updated.failed && !commit.pushed) {
        lastError = reasonOf(updated);
        if (pushError) throw new Error(`the push to ${place.remote} failed (${pushError}), and so did the local branch "${branch}" (${lastError})`);
        await new Promise((resolve) => setTimeout(resolve, 200));
        continue;
      }
    }
    return { commit, pushError };
  }
  throw new Error(`"${branch}" could not be moved to the new commit after ${MAX_ATTEMPTS} attempts: ${lastError}`);
}

export async function runRecordedBackup(orgAlias, config, { branch = defaultBackupBranch(orgAlias), push = false, onProgress } = {}) {
  const git = gitIn(config._projectRoot);
  let backup;
  try {
    const place = await openBranch(git, { branch, orgAlias, config, push });
    await place.locate();
    let evidence;
    backup = await runBackup(orgAlias, config, { onProgress, onEvidence: (e) => { evidence = e; } });
    if (backup.status === 'error') return backup;

    const { commit, pushError } = await record(git, place, { branch, orgAlias, push, outDir: backup.outDir, evidence });
    if (pushError) {
      const summary = `The backup is recorded on ${branch} here (${headline(commit)}), but the push to ${place.remote} failed: ${pushError}`;
      return { ...backup, status: 'error', summary, commit };
    }
    const uncertain = commit.kept.length + commit.partial.length + commit.unlistedTypes.length > 0;
    return {
      ...backup,
      status: uncertain ? 'warn' : backup.status,
      summary: `${backup.summary}. On ${branch}${commit.pushed ? ` (pushed to ${place.remote})` : ''}: ${headline(commit)}`,
      commit,
    };
  } catch (err) {
    const failed = result('backup', 'Metadata backup', 'error', `The backup was not recorded: ${err.message}`, backup?.findings ?? []);
    return { ...backup, ...failed };
  }
}

function textForChannel(res) {
  const compose = (max) =>
    (res.status === 'error' || !res.commit
      ? [res.summary]
      : [`${res.commit.branch}: ${headline(res.commit)}. ${res.retrieved} of ${res.total} component(s) retrieved.`, ...describeChanges(res.commit, { max })]
    ).join('\n');
  let max = MAX_NAMES_IN_CHANNEL;
  while (max > 0 && compose(max).length > MAX_CHANNEL_TEXT) max -= 1;
  return compose(max).slice(0, MAX_CHANNEL_TEXT).replaceAll('<', '‹').replaceAll('>', '›');
}

export async function notifyOfBackup(res, orgAlias, config) {
  const checks = [result('backup', 'Metadata backup', res.status, textForChannel(res), [])];
  const snapshot = { timestamp: new Date().toISOString(), org: orgAlias, checks, summary: summarize(checks) };
  const { severity, results } = await dispatchSnapshot(snapshot, config, { type: 'backup' });
  const { sent, failed } = summarizeDispatch(results, { type: 'backup' });
  const isTold = ({ events, severityThreshold }) => (!events || events.includes('snapshot')) && meetsThreshold(severity, severityThreshold);
  const skipped = describeChannels(config).filter((channel) => !isTold(channel)).map(({ name }) => name);
  const warnings = failed.map(({ channel, error }) => `The notification to ${channel} failed: ${error}`);
  if (sent.length + failed.length + skipped.length === 0) warnings.push('--notify was given, but no notification channel is configured, so nobody was told.');
  if (skipped.length > 0) {
    warnings.push(
      `Not notified: ${skipped.join(', ')}. This run is "${severity}". A channel is told about every run when its severityThreshold is "ok" ` +
        'and its events list, if it has one, holds "snapshot".',
    );
  }
  return { notified: { sent, failed, skipped }, warnings };
}
