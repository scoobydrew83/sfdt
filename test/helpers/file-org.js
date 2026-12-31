import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { SFDT_BIN } from './fake-sf.js';

const FAKE_SF = path.join(import.meta.dirname, 'file-org-sf.mjs');

const classFiles = (name, body = '') => ({
  [`classes/${name}.cls`]: `public class ${name} {${body}}\n`,
  [`classes/${name}.cls-meta.xml`]: '<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"/>\n',
});
const objectFiles = (name, fields) => ({
  [`objects/${name}/${name}.object-meta.xml`]: `<CustomObject><label>${name}</label></CustomObject>\n`,
  ...Object.fromEntries(
    fields.map((field) => [`objects/${name}/fields/${field}.field-meta.xml`, `<CustomField><fullName>${field}</fullName></CustomField>\n`]),
  ),
});

export const startingOrg = () => ({
  types: {
    ApexClass: { Alpha: classFiles('Alpha'), Beta: classFiles('Beta'), Gamma: classFiles('Gamma') },
    CustomObject: { Invoice__c: objectFiles('Invoice__c', ['Amount__c', 'Due__c']) },
    Profile: { Admin: { 'profiles/Admin.profile-meta.xml': 'ACCESS' } },
    Layout: { 'Invoice__c-Main': { 'layouts/Invoice__c-Main.layout-meta.xml': '<Layout/>\n' } },
  },
});
export { classFiles, objectFiles };

export function createBackupProject({ config = {}, git: useGit = true } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-org-backup-')));
  const dir = path.join(root, 'project');
  const bin = path.join(root, 'bin');
  const tmp = path.join(root, 'tmp');
  const orgFile = path.join(root, 'org.json');
  const log = path.join(root, 'sf.log');
  const remote = path.join(root, 'remote.git');
  for (const folder of [path.join(dir, '.sfdt'), path.join(dir, 'force-app'), bin, tmp]) fs.mkdirSync(folder, { recursive: true });
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  write('sfdx-project.json', JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '68.0' }));
  write('.gitignore', 'logs/\nmonitoring-backup/\n');
  const configure = (extra) =>
    write('.sfdt/config.json', JSON.stringify({ projectName: 'Backup', defaultOrg: 'prod', features: {}, pullCache: { batchSize: 2, parallelism: 2 }, ...extra }));
  configure(config);
  fs.writeFileSync(path.join(bin, 'sf'), `#!/usr/bin/env bash\nexec "${process.execPath}" "${FAKE_SF}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(log, '');

  const env = (extra = {}) => ({
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(SFDT_|SF_|SFDX_|GIT_)/.test(name))),
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    HOME: root,
    TMPDIR: tmp,
    FILE_ORG: orgFile,
    FILE_ORG_LOG: log,
    NO_COLOR: '1',
    GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'),
    GIT_CONFIG_SYSTEM: os.devNull,
    ...extra,
  });
  const gitIn = (cwd) => (...args) => {
    const done = spawnSync('git', args, { cwd, encoding: 'utf8', env: env() });
    if (done.status !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr}`);
    return done.stdout.trimEnd();
  };
  const git = gitIn(dir);
  fs.writeFileSync(path.join(root, 'gitconfig'), '[user]\n\tname = Tester\n\temail = tester@example.invalid\n');

  const setOrg = (org) => {
    fs.writeFileSync(orgFile, JSON.stringify(org));
    fs.rmSync(`${orgFile}.done`, { force: true });
  };
  setOrg(startingOrg());

  if (useGit) {
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
    gitIn(root)('init', '-q', '--bare', '-b', 'main', remote);
    git('remote', 'add', 'origin', remote);
    git('push', '-q', 'origin', 'main');
  }

  const run = (args, { env: extra, cwd = dir } = {}) => {
    const done = spawnSync(process.execPath, [SFDT_BIN, ...args], { cwd, encoding: 'utf8', env: env(extra), input: '', timeout: 60_000 });
    return { code: done.status, out: done.stdout, err: done.stderr };
  };
  const runAsync = (args, { env: extra, cwd = dir } = {}) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [SFDT_BIN, ...args], { cwd, env: env(extra), stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (chunk) => (out += chunk));
      child.stderr.on('data', (chunk) => (err += chunk));
      child.on('close', (code) => resolve({ code, out, err }));
    });
  const parsed = ({ code, out, err }) => {
    let envelope;
    try {
      envelope = JSON.parse(out);
    } catch {
      throw new Error(`no JSON (exit ${code}): ${out}${err}`);
    }
    return { code, err, envelope, result: envelope.result, commit: envelope.result?.commit };
  };
  const backup = (args = [], options) => parsed(run(['monitor', 'backup', '--commit', '--json', ...args], options));
  const backupAsync = async (args = [], options) => parsed(await runAsync(['monitor', 'backup', '--commit', '--json', ...args], options));

  return {
    root, dir, remote, tmp, write, configure, env, git, gitIn, setOrg, run, runAsync, backup, backupAsync,
    remoteGit: gitIn(useGit ? remote : root),
    sfCalls: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}
