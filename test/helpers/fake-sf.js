/**
 * Test helper: a throwaway Salesforce DX project with a fake `sf` on PATH.
 *
 * The fake (test/helpers/fake-sf-cli.mjs) records the exact arguments, working
 * directory and environment of every call, and "retrieves" files that name the
 * org they came from. A project made here always has TWO orgs that differ:
 *
 *   - `named-org`   the org the user names (flag, argument or sfdt config)
 *   - `default-org` the org the Salesforce CLI would fall back to: it is the
 *                   `target-org` of the project's .sf/config.json AND of
 *                   $SF_TARGET_ORG
 *
 * so a command that forgets to pass the org lands, visibly, on `default-org`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');
export const SFDT_BIN = path.join(REPO_ROOT, 'bin', 'sfdt.js');
const FAKE_CLI = path.join(HERE, 'fake-sf-cli.mjs');

export const NAMED_ORG = 'named-org';
export const DEFAULT_ORG = 'default-org';
// Placeholders in the shape of an org id (00D + 15 characters), not real orgs.
export const NAMED_ORG_ID = '00D000000000001AAA';
export const DEFAULT_ORG_ID = '00D000000000002AAA';
// The username each alias is signed in as (what `sf org display` reports).
export const NAMED_ORG_USERNAME = 'named-user@example.invalid';
export const DEFAULT_ORG_USERNAME = 'default-user@example.invalid';

const DEFAULT_MEMBERS = { ApexClass: ['Alpha', 'Beta', 'Gamma'] };

/**
 * @param {object} [options]
 * @param {string} [options.sfdtDefaultOrg] `defaultOrg` of .sfdt/config.json.
 * @param {object} [options.config] extra keys merged into .sfdt/config.json.
 * @param {object} [options.orgs] per-alias overrides ({ id, isSandbox, members, records }).
 */
export function createFakeSfProject({ sfdtDefaultOrg = DEFAULT_ORG, config = {}, orgs = {} } = {}) {
  // realpath: macOS tmp is a symlink, and the fake compares resolved paths.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-named-org-')));
  const dir = path.join(root, 'project');
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'sf-calls.jsonl');
  const stateFile = path.join(root, 'sf-state.json');

  fs.mkdirSync(path.join(dir, '.sfdt'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.sf'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'force-app', 'main', 'default'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'sfdx-project.json'),
    JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '68.0' }),
  );
  fs.writeFileSync(
    path.join(dir, '.sfdt', 'config.json'),
    JSON.stringify({
      defaultOrg: sfdtDefaultOrg,
      projectName: 'Named Org Test',
      features: { ai: false },
      logDir: 'logs',
      pullCache: { batchSize: 2, parallelism: 2 },
      ...config,
    }),
  );
  // Every project `sf project generate` makes has a .forceignore, and the Salesforce
  // CLI only applies its built-in exclusions (hidden paths among them) when it finds one.
  fs.writeFileSync(path.join(dir, '.forceignore'), 'package.xml\nnode_modules/\n');
  // The Salesforce CLI's own default target org, local to this throwaway project.
  fs.writeFileSync(path.join(dir, '.sf', 'config.json'), JSON.stringify({ 'target-org': DEFAULT_ORG }));

  const initialState = {
    orgs: {
      [NAMED_ORG]: {
        id: NAMED_ORG_ID,
        username: NAMED_ORG_USERNAME,
        isSandbox: true,
        members: DEFAULT_MEMBERS,
        ...orgs[NAMED_ORG],
      },
      [DEFAULT_ORG]: {
        id: DEFAULT_ORG_ID,
        username: DEFAULT_ORG_USERNAME,
        isSandbox: true,
        members: DEFAULT_MEMBERS,
        ...orgs[DEFAULT_ORG],
      },
    },
  };
  /** Replace the fake's state: the initial orgs plus `extra` (e.g. `afterOrgDisplay`, `aliases`). */
  const setState = (extra = {}) => fs.writeFileSync(stateFile, JSON.stringify({ ...initialState, ...extra }));
  setState();

  fs.mkdirSync(bin, { recursive: true });
  const sf = path.join(bin, 'sf');
  fs.writeFileSync(sf, `#!/usr/bin/env bash\nexec "${process.execPath}" "${FAKE_CLI}" "$@"\n`);
  fs.chmodSync(sf, 0o755);

  /** Environment for a child process: fake sf first on PATH, no ambient SFDT_/SF_ settings. */
  const env = (extra = {}) => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k.startsWith('SFDT_') || k.startsWith('SF_') || k === 'SFDX_AUTH_URL') continue;
      clean[k] = v;
    }
    return {
      ...clean,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      FAKE_SF_LOG: log,
      FAKE_SF_STATE: stateFile,
      SF_TARGET_ORG: DEFAULT_ORG,
      NO_COLOR: '1',
      // git inside the throwaway project never reads or needs the machine's git config.
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_SYSTEM: os.devNull,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
      ...extra,
    };
  };

  const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: env() });

  /** Make the project a git repository with one commit (preflight and retrofit need one). */
  const initGit = () => {
    fs.writeFileSync(path.join(dir, '.gitignore'), '.sf/\nlogs/\n.sfdt/cache/\nmonitoring-backup/\n');
    for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'init']]) {
      const res = git(...args);
      if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
    }
  };

  /** Every recorded sf call, oldest first. */
  const calls = () =>
    fs.existsSync(log)
      ? fs
          .readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];

  /** Run the real sfdt CLI inside the project (stdin is not a TTY, so it is non-interactive). */
  const sfdt = (args, { env: extraEnv = {}, input } = {}) =>
    spawnSync(process.execPath, [SFDT_BIN, ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: env(extraEnv),
      input: input ?? '',
      timeout: 60_000,
    });

  /** Run one of the package's shell scripts directly. */
  const script = (relPath, { env: extraEnv = {}, input } = {}) =>
    spawnSync('bash', [path.join(REPO_ROOT, 'scripts', relPath)], {
      cwd: dir,
      encoding: 'utf8',
      env: env({ SFDT_PROJECT_ROOT: dir, SFDT_LOG_DIR: path.join(dir, 'logs'), ...extraEnv }),
      input: input ?? '',
      timeout: 60_000,
    });

  /** Relative paths of every file under a directory of the project. */
  const filesUnder = (rel) => {
    const base = path.isAbsolute(rel) ? rel : path.join(dir, rel);
    if (!fs.existsSync(base)) return [];
    const out = [];
    const walk = (d) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, entry.name);
        if (entry.isDirectory()) walk(p);
        else out.push(path.relative(base, p));
      }
    };
    walk(base);
    return out.sort();
  };

  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });

  return { root, dir, bin, log, env, calls, sfdt, script, git, initGit, filesUnder, setState, cleanup };
}

/** The value that follows a flag in a recorded argv, or undefined. */
export function flagValue(argv, flag) {
  const i = argv.indexOf(flag);
  return i === -1 ? undefined : argv[i + 1];
}
