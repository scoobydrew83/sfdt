import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execa } from './exec.js';
import { oneLine } from './check-result.js';
import { showControlChars } from './control-chars.js';

const GIT_OUTPUT = 512 * 1024 * 1024;

const NO_HOOKS_AND_NO_HELPERS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.splitIndex=false'];

const withoutCredentials = (text) => String(text).replace(/:\/\/[^/\s@]+@/g, '://');

export function reasonOf(done) {
  const lines = String(done.stderr || done.stdout || done.shortMessage || 'git gave no reason').split('\n');
  const said = lines.map((line) => line.trim()).filter((line) => line && !/^(hint:|To \S+$|warning: push negotiation)/.test(line));
  return showControlChars(oneLine(withoutCredentials(said.join(' ')), 600));
}

export function gitIn(cwd) {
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

export async function remoteOf(git) {
  const remotes = (await git.must('The remotes could not be read', ['remote'])).split('\n').filter(Boolean);
  return remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : null;
}

export async function readRemote(git, remote, ref) {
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

export async function withOwnIndex(use) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-index-'));
  try {
    return await use({ GIT_INDEX_FILE: path.join(folder, 'index') });
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
}

export async function identity(git, fallbackName) {
  for (const who of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    if ((await git.run(['-c', 'user.useConfigOnly=true', 'var', who])).failed) {
      const email = `${fallbackName.replaceAll(' ', '-')}@localhost`;
      return { GIT_AUTHOR_NAME: fallbackName, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: fallbackName, GIT_COMMITTER_EMAIL: email };
    }
  }
  return {};
}
