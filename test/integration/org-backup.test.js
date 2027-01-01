import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createBackupProject, startingOrg, classFiles, objectFiles } from '../helpers/file-org.js';

vi.setConfig({ testTimeout: 60_000 });

const BRANCH = 'sfdt-backup/prod';
const SOURCE = 'force-app/main/default';

let project;
let org;
beforeEach(() => {
  project = createBackupProject();
  org = startingOrg();
});
afterEach(() => project.cleanup());

const change = (edit) => {
  edit(org);
  project.setOrg(org);
};
const filesOn = (ref = BRANCH) => project.git('ls-tree', '-r', '--name-only', ref).split('\n');
const textOf = (file, ref = BRANCH) => project.git('show', `${ref}:${SOURCE}/${file}`);
const commitsOn = (ref = BRANCH) => Number(project.git('rev-list', '--count', ref));

describe('sfdt monitor backup --commit', () => {
  it('G10: the first run records the whole backup on a branch of its own and says it is the first', () => {
    const { code, commit } = project.backup();
    expect(code).toBe(0);
    expect(commit).toMatchObject({ branch: BRANCH, first: true, changed: [], deleted: [], kept: [], pushed: false });
    expect(commit.added).toContain('ApexClass:Alpha');
    expect(commit.added).toContain('CustomField:Invoice__c.Amount__c');
    expect(project.git('rev-parse', BRANCH)).toBe(commit.sha);
    expect(filesOn()).toContain(`${SOURCE}/classes/Alpha.cls`);
    expect(filesOn()).toContain(`${SOURCE}/objects/Invoice__c/fields/Due__c.field-meta.xml`);
    expect(filesOn().filter((file) => !file.startsWith(`${SOURCE}/`))).toEqual(['sfdt-backup.json']);
    expect(project.git('log', '-1', '--format=%s', BRANCH)).toMatch(/first backup/);
    expect(project.git('rev-list', '--parents', '-1', BRANCH).split(' ')).toHaveLength(1);
  });

  it('G10: a run without changes makes no commit', () => {
    const first = project.backup();
    const second = project.backup();
    expect(second.commit).toMatchObject({ first: false, sha: first.commit.sha, added: [], changed: [], deleted: [] });
    expect(commitsOn()).toBe(1);
  });

  it('G10: reports added, changed and deleted components in the text, the JSON and the commit message', () => {
    project.backup();
    change(({ types }) => {
      types.ApexClass.Delta = classFiles('Delta');
      types.ApexClass.Beta = classFiles('Beta', ' // new ');
      delete types.ApexClass.Gamma;
      types.CustomObject.Invoice__c = objectFiles('Invoice__c', ['Amount__c']);
    });
    const text = project.run(['monitor', 'backup', '--commit']);
    const message = project.git('log', '-1', '--format=%B', BRANCH);
    for (const shown of [text.out + text.err, message]) {
      expect(shown).toContain('1 added, 1 changed, 2 deleted');
      expect(shown).toContain('+ ApexClass:Delta');
      expect(shown).toContain('~ ApexClass:Beta');
      expect(shown).toContain('- ApexClass:Gamma');
      expect(shown).toContain('- CustomField:Invoice__c.Due__c');
    }
    expect(filesOn().filter((file) => /Gamma|Due__c/.test(file))).toEqual([]);
    change(({ types }) => delete types.ApexClass.Delta);
    expect(project.backup().commit).toMatchObject({ added: [], changed: [], deleted: ['ApexClass:Delta'] });
  });

  it('G10: leaves the checkout, the index, the current branch and uncommitted work alone, and runs no hook', () => {
    project.write('force-app/staged.txt', 'staged');
    project.git('add', 'force-app/staged.txt');
    project.write('force-app/staged.txt', 'changed after');
    project.write('untracked.txt', 'mine');
    for (const hook of ['pre-commit', 'commit-msg', 'post-commit', 'reference-transaction', 'pre-push']) {
      fs.writeFileSync(path.join(project.dir, '.git/hooks', hook), `#!/bin/sh\necho ${hook} >> "${project.root}/hooks.txt"\nexit 1\n`, { mode: 0o755 });
    }
    project.git('config', 'commit.gpgsign', 'true');
    project.git('config', 'user.signingkey', 'none');
    const index = fs.readFileSync(path.join(project.dir, '.git/index'));
    const status = project.git('status', '--porcelain');
    const head = project.git('rev-parse', 'HEAD');
    expect(project.backup(['--push']).code).toBe(0);
    expect(fs.existsSync(path.join(project.root, 'hooks.txt'))).toBe(false);
    expect(project.git('status', '--porcelain')).toBe(status);
    expect(fs.readFileSync(path.join(project.dir, '.git/index')).equals(index)).toBe(true);
    expect(project.git('rev-parse', 'HEAD')).toBe(head);
    expect(project.git('symbolic-ref', 'HEAD')).toBe('refs/heads/main');
    expect(fs.readdirSync(project.tmp)).toEqual([]);
  });

  it('G10: works with a detached HEAD, without a git identity, and in a project below the root of the repository', () => {
    fs.writeFileSync(path.join(project.root, 'gitconfig'), '');
    const nested = path.join(project.dir, 'sub');
    fs.mkdirSync(nested);
    for (const name of ['sfdx-project.json', '.sfdt', 'force-app']) fs.cpSync(path.join(project.dir, name), path.join(nested, name), { recursive: true });
    project.git('checkout', '-q', '--detach');
    expect(project.backup([], { cwd: nested }).code).toBe(0);
    expect(filesOn()).toContain(`${SOURCE}/classes/Alpha.cls`);
    expect(project.git('log', '-1', '--format=%an', BRANCH)).not.toBe('');
    change(({ types }) => delete types.ApexClass.Alpha);
    expect(project.backup([], { cwd: nested }).commit.deleted).toEqual(['ApexClass:Alpha']);
  });

  it('G10: records files that a .gitignore names and does not change their line ends', () => {
    project.write('.gitignore', '*.cls\nmonitoring-backup/\n');
    project.write('.gitattributes', '* text eol=lf\n');
    change(({ types }) => { types.ApexClass.Alpha = { ...classFiles('Alpha'), 'classes/Alpha.cls': 'class Alpha {}\r\n' }; });
    project.backup();
    expect(project.git('cat-file', '-s', `${BRANCH}:${SOURCE}/classes/Alpha.cls`)).toBe('16');
  });

  it('G10: control characters in a component name do not reach the commit message', () => {
    change(({ types }) => { types.Layout['Invoice__c-Bad\u001b[31m\nSigned-off-by: x'] = { 'layouts/Invoice__c-Bad.layout-meta.xml': '<Layout/>\n' }; });
    project.backup();
    change(({ types }) => { types.ApexClass['Evil\u202e'] = { 'classes/Evil\u202e.cls': 'x\n', 'classes/Evil\u202e.cls-meta.xml': 'x\n' }; });
    project.backup();
    expect(project.git('log', '--format=%B', BRANCH)).not.toMatch(/[\u001b\u202e]|^Signed-off-by/m);
  });

  it('G10: the commit message lists a bounded number of components', () => {
    project.backup();
    change(({ types }) => { for (let i = 0; i < 80; i++) types.ApexClass[`Many${i}`] = classFiles(`Many${i}`); });
    expect(project.backup().commit.added).toHaveLength(80);
    const lines = project.git('log', '-1', '--format=%B', BRANCH).split('\n');
    expect(lines.filter((line) => line.startsWith('+ '))).toHaveLength(50);
    expect(lines.join('\n')).toContain('30 more');
  });

  it('G10: a file that the org returns with its parts in another order is not a change', () => {
    const file = 'cleanDataServices/Geo.cleanDataService-meta.xml';
    const rule = (name) => `    <cleanRules>\n        <developerName>${name}</developerName>\n        <status>Active</status>\n    </cleanRules>\n`;
    const service = (...names) => ({ Geo: { [file]: `<CleanDataService>\n${names.map(rule).join('')}</CleanDataService>\n` } });
    change(({ types }) => { types.CleanDataService = service('A', 'B'); });
    project.backup();
    change(({ types }) => { types.CleanDataService = service('B', 'A'); });
    expect(project.backup().commit.changed).toEqual([]);
    change(({ types }) => { types.CleanDataService = service('B', 'C'); });
    expect(project.backup().commit.changed).toEqual(['CleanDataService:Geo']);
  });
});

describe('a component that is not confirmed', () => {
  it('G10: keeps its last version when it was listed and not retrieved, and the run says so', () => {
    project.backup();
    change((o) => { o.lost = ['ApexClass:Beta', 'CustomObject:Invoice__c']; });
    const { code, result, commit } = project.backup();
    expect(code).toBe(0);
    expect(result.status).toBe('warn');
    expect(commit.deleted).toEqual([]);
    expect(commit.kept).toEqual(expect.arrayContaining(['ApexClass:Beta', 'CustomObject:Invoice__c', 'CustomField:Invoice__c.Amount__c']));
    expect(textOf('classes/Beta.cls')).toContain('Beta');
    expect(project.run(['monitor', 'backup', '--commit']).out).toMatch(/kept as last recorded.*ApexClass:Beta/);
  });

  it('G10: a field that .forceignore started to exclude is not recorded as deleted', () => {
    project.backup();
    project.write('.forceignore', '**/fields/Amount__c.field-meta.xml\n');
    const { result, commit } = project.backup();
    expect(commit).toMatchObject({ deleted: [], kept: ['CustomField:Invoice__c.Amount__c'] });
    expect(result.status).toBe('warn');
    change((o) => { delete o.types.CustomObject.Invoice__c['objects/Invoice__c/fields/Due__c.field-meta.xml']; });
    expect(project.backup().commit).toMatchObject({ deleted: ['CustomField:Invoice__c.Due__c'], kept: ['CustomField:Invoice__c.Amount__c'] });
    change((o) => { delete o.types.CustomObject.Invoice__c; });
    expect(project.backup().commit.deleted).toEqual(['CustomField:Invoice__c.Amount__c', 'CustomObject:Invoice__c']);
  });

  it('G10: a file removed from an unzipped static resource is recorded, also when .forceignore names it', () => {
    const lib = (files) => ({ 'staticresources/lib.resource-meta.xml': '<StaticResource/>\n', ...Object.fromEntries(files.map((name) => [`staticresources/lib/${name}`, 'x\n'])) });
    change(({ types }) => { types.StaticResource = { lib: lib(['app.js', 'types.d.ts']) }; });
    project.write('.forceignore', '**/*.ts\n');
    project.backup();
    expect(textOf('staticresources/lib/types.d.ts')).toBe('x');
    change(({ types }) => { types.StaticResource.lib = lib(['app.js']); });
    expect(project.backup().commit.changed).toEqual(['StaticResource:lib']);
    expect(() => textOf('staticresources/lib/types.d.ts')).toThrow();
  });

  it('G10: a file of a component that .forceignore started to exclude stays as last recorded', () => {
    const card = (body) => ({ 'lwc/card/card.js': `${body}\n`, 'lwc/card/card.css': 'p {}\n', 'lwc/card/card.js-meta.xml': '<LightningComponentBundle/>\n' });
    change(({ types }) => { types.LightningComponentBundle = { card: card('one') }; });
    project.backup();
    project.write('.forceignore', '**/*.css\n');
    expect(project.backup().commit.changed).toEqual([]);
    change(({ types }) => { types.LightningComponentBundle.card = card('two'); });
    expect(project.backup().commit.changed).toEqual(['LightningComponentBundle:card']);
    expect(textOf('lwc/card/card.css')).toBe('p {}');
  });

  it('G10: keeps its last version when its type could not be listed', () => {
    project.backup();
    change((o) => { o.unlistable = ['ApexClass']; delete o.types.Layout['Invoice__c-Main']; });
    const { result, commit } = project.backup();
    expect(commit.deleted).toEqual(['Layout:Invoice__c-Main']);
    expect(commit.kept).toEqual(['ApexClass:Alpha', 'ApexClass:Beta', 'ApexClass:Gamma', 'Profile:Admin']);
    expect(commit.unlistedTypes).toEqual(['ApexClass']);
    expect(result.status).toBe('warn');
  });

  it('G10: records what lives in folders, and keeps all of a type when one of its folders could not be listed', () => {
    const mail = (name) => ({ [`email/${name}.email`]: `${name}\n`, [`email/${name}.email-meta.xml`]: '<EmailTemplate/>\n' });
    change(({ types }) => { types.EmailTemplate = { 'Sales/Hi': mail('Sales/Hi'), 'Sales/Bye': mail('Sales/Bye'), 'Help/Yes': mail('Help/Yes') }; });
    expect(project.backup().commit.added).toEqual(expect.arrayContaining(['EmailTemplate:Help/Yes', 'EmailTemplate:Sales/Bye', 'EmailTemplate:Sales/Hi']));
    change((o) => { o.unlistable = ['Help']; delete o.types.EmailTemplate['Sales/Bye']; });
    const { result, commit } = project.backup();
    expect(commit).toMatchObject({ deleted: [], kept: ['EmailTemplate:Help/Yes', 'EmailTemplate:Sales/Bye'], unlistedTypes: ['EmailTemplate'] });
    expect(result.status).toBe('warn');
    change((o) => { delete o.unlistable; });
    expect(project.backup().commit).toMatchObject({ deleted: ['EmailTemplate:Sales/Bye'], kept: [], unlistedTypes: [] });
  });

  it('G10: a type that the org refuses to list is no reason to warn, unless the branch holds a component of it', () => {
    change((o) => { o.types.StaticResource = {}; o.refused = ['StaticResource']; });
    const first = project.backup();
    expect(first.result.status).toBe('ok');
    expect(first.commit).toMatchObject({ unlistedTypes: [], partial: [] });
    change((o) => { o.refused = ['Layout']; });
    const { result, commit } = project.backup();
    expect(commit).toMatchObject({ deleted: [], kept: ['Layout:Invoice__c-Main', 'Profile:Admin'] });
    expect(result.status).toBe('warn');
  });

  it('G10: keeps its last version when the org no longer names its type', () => {
    project.backup();
    change(({ types }) => delete types.Layout);
    const { commit } = project.backup();
    expect(commit.deleted).toEqual([]);
    expect(commit.kept).toEqual(['Layout:Invoice__c-Main']);
  });

  it('G10: a Profile file that holds only part of its access does not replace a recorded one', () => {
    project.backup();
    expect(textOf('profiles/Admin.profile-meta.xml')).toContain('all of it');
    change((o) => { o.manifestFails = 'too large'; o.access = 'v2'; });
    const { commit } = project.backup();
    expect(commit).toMatchObject({ changed: [], kept: ['Profile:Admin'] });
    expect(textOf('profiles/Admin.profile-meta.xml')).toContain('all of it');
    change((o) => { delete o.manifestFails; });
    expect(project.backup().commit.changed).toEqual(['Profile:Admin']);
  });

  it('G10: a Profile file does not lose the access to a type that could not be listed', () => {
    change(({ types }) => { types.StaticResource = {}; });
    project.backup();
    change((o) => { o.unlistable = ['ApexClass']; o.access = 'v2'; });
    expect(project.backup().commit).toMatchObject({ changed: [], unlistedTypes: ['ApexClass'], kept: expect.arrayContaining(['Profile:Admin']) });
    change((o) => { o.unlistable = ['StaticResource']; });
    expect(project.backup().commit).toMatchObject({ changed: ['Profile:Admin'], kept: [] });
  });

  it('G10: a Profile file does not lose the access to a type that the org refuses to list, when the branch holds a component of it', () => {
    project.backup();
    change((o) => { o.refused = ['ApexClass']; o.access = 'v2'; });
    const { result, commit } = project.backup();
    expect(commit).toMatchObject({ changed: [], deleted: [], kept: expect.arrayContaining(['ApexClass:Alpha', 'Profile:Admin']) });
    expect(result.status).toBe('warn');
    change((o) => { delete o.refused; });
    expect(project.backup().commit).toMatchObject({ changed: ['Profile:Admin'], kept: [] });
  });

  it.each([
    ['that the branch does not hold is no reason to keep a Profile file', 'Flow', { changed: ['Profile:Admin'], kept: [] }],
    ['that the branch holds only as a child of an object keeps the Profile file', 'RecordType', { changed: [], kept: ['Profile:Admin'] }],
  ])('G10: a refused type %s', (_name, type, expected) => {
    change((o) => {
      o.types[type] = {};
      if (type === 'RecordType') o.types.CustomObject.Invoice__c['objects/Invoice__c/recordTypes/Big.recordType-meta.xml'] = '<RecordType><fullName>Big</fullName></RecordType>\n';
    });
    project.backup();
    change((o) => { o.refused = [type]; o.access = 'v2'; });
    expect(project.backup().commit).toMatchObject(expected);
  });

  it('G10: a Profile file recorded for the first time with only part of its access is named', () => {
    change((o) => { o.manifestFails = 'too large'; });
    expect(project.backup().commit).toMatchObject({ first: true, partial: ['Profile:Admin'] });
    expect(project.git('log', '-1', '--format=%B', BRANCH)).toMatch(/part of their access.*Profile:Admin/);
  });

  it('G10: a workflow file that lacks a listed alert keeps the version that has it', () => {
    const workflow = (...alerts) => ({
      'workflows/Case.workflow-meta.xml': `<Workflow xmlns="x">\n${alerts.map((a) => `    <alerts>\n        <fullName>${a}</fullName>\n    </alerts>\n`).join('')}</Workflow>\n`,
    });
    change(({ types }) => {
      types.Workflow = { Case: workflow('One', 'Two') };
      types.WorkflowAlert = { 'Case.One': {}, 'Case.Two': {} };
    });
    project.backup();
    change(({ types }) => { types.Workflow.Case = workflow('One'); });
    expect(project.backup().commit).toMatchObject({ changed: [], kept: ['Workflow:Case'] });
    change(({ types }) => { delete types.WorkflowAlert['Case.Two']; });
    expect(project.backup().commit).toMatchObject({ changed: ['Workflow:Case'], kept: [] });
  });

  it('G10: two batches that write one file with different content do not replace the recorded one in silence', () => {
    project.configure({ pullCache: { batchSize: 1, parallelism: 1 } });
    project.backup();
    change(({ types }) => {
      types.CustomField = { 'Invoice__c.Amount__c': { 'objects/Invoice__c/fields/Amount__c.field-meta.xml': '<CustomField>other</CustomField>\n' } };
    });
    const { result, commit } = project.backup();
    expect(commit).toMatchObject({ changed: [], kept: ['CustomField:Invoice__c.Amount__c'] });
    expect(result.status).toBe('warn');
    expect(result.findings.map((f) => f.error).join()).toMatch(/two batches.*Amount__c/);
  });

  it('G10: a backup that failed records nothing', () => {
    project.backup();
    change((o) => { o.down = true; });
    const { code, result } = project.backup();
    expect(code).toBe(1);
    expect(result.status).toBe('error');
    expect(commitsOn()).toBe(1);
  });
});

describe('sfdt monitor backup --commit --branch', () => {
  it('G10: records on the branch that is named', () => {
    expect(project.backup(['--branch', 'org/history']).commit.branch).toBe('org/history');
    expect(commitsOn('org/history')).toBe(1);
  });

  it('G10: refuses the current branch, the default branch, a branch it did not create and a name git does not allow, before it reads the org', () => {
    project.git('branch', 'feature');
    project.git('checkout', '-q', '-b', 'work');
    project.git('push', '-q', 'origin', 'work:theirs');
    project.git('fetch', '-q');
    project.git('remote', 'set-head', 'origin', 'main');
    for (const [branch, why] of [
      ['work', /checked out/], ['main', /default branch/], ['feature', /not created by sfdt/], ['theirs', /not created by sfdt/],
      ['a..b', /not a valid/], ['-x', /not a valid/], ['refs/heads/x', /not a valid/], ['HEAD', /not a valid/],
    ]) {
      const { code, result } = project.backup([`--branch=${branch}`]);
      expect(code, branch).toBe(1);
      expect(result.summary, branch).toMatch(why);
    }
    expect(project.sfCalls()).toEqual([]);
  });

  it('G10: refuses to record a second org on the same branch, and a branch made from a backup branch', () => {
    project.backup();
    expect(project.backup(['--org', 'other', '--branch', BRANCH]).result.summary).toMatch(/holds the backup of "prod"/);
    project.git('branch', 'fix-from-backup', BRANCH);
    expect(project.backup(['--branch', 'fix-from-backup']).result.summary).toMatch(/not created by sfdt/);
    expect(commitsOn()).toBe(1);
  });

  it('G10: --branch, --push and --notify without --commit are refused', () => {
    for (const args of [['--branch', 'x'], ['--push'], ['--notify']]) {
      const { code, out } = project.run(['monitor', 'backup', '--json', ...args]);
      expect(code).toBe(1);
      expect(JSON.parse(out).message).toMatch(/--commit/);
    }
  });

  it('G10: outside a git repository it says so', () => {
    project.cleanup();
    project = createBackupProject({ git: false });
    expect(project.backup().result.summary).toMatch(/git repository/);
  });
});

describe('sfdt monitor backup --commit --push', () => {
  const remoteTip = () => project.remoteGit('rev-parse', BRANCH);
  const clone = (name, ...args) => {
    const dir = path.join(project.root, name);
    project.gitIn(project.root)('clone', '-q', ...args, `file://${project.remote}`, dir);
    return dir;
  };

  it('G10: pushes the branch, and a shallow checkout that lacks it builds on it', () => {
    const { commit } = project.backup(['--push']);
    expect(commit.pushed).toBe(true);
    expect(remoteTip()).toBe(commit.sha);
    change(({ types }) => delete types.ApexClass.Alpha);
    const runner = clone('runner', '--depth', '1', '--single-branch');
    const second = project.backup(['--push'], { cwd: runner });
    expect(second.commit).toMatchObject({ first: false, deleted: ['ApexClass:Alpha'], pushed: true });
    expect(project.remoteGit('rev-list', '--count', BRANCH)).toBe('2');
    expect(project.remoteGit('rev-parse', `${BRANCH}~1`)).toBe(commit.sha);
  });

  it('G10: a push that fails is a failed run, and the next run delivers the commit', () => {
    const hook = path.join(project.remote, 'hooks/pre-receive');
    fs.writeFileSync(hook, '#!/bin/sh\necho "quota used up" >&2\nexit 1\n', { mode: 0o755 });
    const { code, result, commit } = project.backup(['--push']);
    expect(code).toBe(1);
    expect(result.status).toBe('error');
    expect(result.summary).toMatch(/quota used up/);
    expect(commit.pushed).toBe(false);
    fs.rmSync(hook);
    const next = project.backup(['--push']);
    expect(next.commit).toMatchObject({ sha: commit.sha, pushed: true, added: [] });
    expect(remoteTip()).toBe(commit.sha);
  });

  it('G10: a commit that reached the remote during the run is built upon, not replaced', () => {
    project.backup(['--push']);
    const other = clone('other');
    const push = `cd "${other}" && git checkout -q ${BRANCH} && echo hello > note.txt && git add note.txt && git commit -q -m theirs && git push -q origin ${BRANCH}`;
    change((o) => { delete o.types.ApexClass.Alpha; o.duringRetrieve = push; });
    const { commit } = project.backup(['--push']);
    expect(commit).toMatchObject({ deleted: ['ApexClass:Alpha'], pushed: true });
    expect(project.remoteGit('log', '--format=%s', BRANCH).split('\n')[1]).toBe('theirs');
    expect(project.remoteGit('show', `${BRANCH}:note.txt`)).toBe('hello');
  });

  it('G10: two runs at the same moment lose no commit', async () => {
    const [a, b] = [clone('a'), clone('b')];
    const runs = await Promise.all([a, b, a].map((cwd, i) => project.backupAsync(['--push'], { cwd, env: { RUN: String(i) } })));
    for (const { code, commit } of runs) {
      if (code !== 0) continue;
      expect(() => project.remoteGit('merge-base', '--is-ancestor', commit.sha, BRANCH)).not.toThrow();
    }
    expect(runs.some(({ code }) => code === 0)).toBe(true);
  });

  it('G10: a local branch and a remote branch that went apart are not joined or forced', () => {
    project.backup(['--push']);
    const other = clone('other');
    change(({ types }) => delete types.ApexClass.Alpha);
    project.backup(['--push'], { cwd: other });
    const tip = remoteTip();
    change(({ types }) => delete types.ApexClass.Beta);
    project.backup();
    expect(project.git('rev-parse', BRANCH).trim()).not.toBe(tip.trim());
    project.sfCalls();
    const { code, result } = project.backup(['--push']);
    expect(code).toBe(1);
    expect(result.summary).toMatch(/went apart/);
    expect(remoteTip()).toBe(tip);
  });

  it('G10: a password in the address of the remote does not reach the output', () => {
    project.git('remote', 'set-url', 'origin', 'https://bot:s3cretpassword@localhost:1/repo.git');
    const { code, result, err } = project.backup(['--push']);
    expect(code).toBe(1);
    expect(JSON.stringify(result) + err).not.toContain('s3cretpassword');
  });
});

describe('sfdt monitor backup --commit --notify', () => {
  let server;
  let posts;
  beforeEach(async () => {
    posts = [];
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        posts.push({ url: req.url, body: JSON.parse(body) });
        res.end('ok');
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  });
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  const hook = (name) => `http://127.0.0.1:${server.address().port}/${name}`;
  const notifying = (channels, extra = {}) => project.configure({ notifications: { enabled: true, channels, ...extra } });
  const slack = (extra) => ({ type: 'slack', name: 'team', webhookUrlEnv: 'TEAM_HOOK', ...extra });
  const run = (args = []) => project.backupAsync(['--notify', ...args], { env: { TEAM_HOOK: hook('team'), NO_PROXY: '*' } });
  const said = (post) => JSON.stringify(post.body);

  it('G10: sends the change list, and says so when nothing changed', async () => {
    notifying([slack({ severityThreshold: 'ok' })]);
    const first = await run();
    expect(first.result.notified).toMatchObject({ sent: ['team'], failed: [], skipped: [] });
    expect(said(posts[0])).toContain('first backup');
    change(({ types }) => { types.ApexClass.Delta = classFiles('Delta'); delete types.ApexClass.Beta; });
    await run();
    expect(said(posts[1])).toContain('1 added, 0 changed, 1 deleted');
    expect(said(posts[1])).toContain('+ ApexClass:Delta');
    expect(said(posts[1])).toContain('- ApexClass:Beta');
    await run();
    expect(posts).toHaveLength(3);
    expect(said(posts[2])).toContain('no change since the last backup');
    expect(said(posts[2])).toContain('Backup report');
  });

  it('G10: a channel whose threshold keeps the message out is named, with what it needs', async () => {
    notifying([slack(), slack({ name: 'deploys', severityThreshold: 'ok', events: ['deploy-success'] })]);
    const { result, envelope, code } = await run();
    expect(code).toBe(0);
    expect(posts).toEqual([]);
    expect(result.notified).toMatchObject({ sent: [], skipped: ['team', 'deploys'] });
    expect(envelope.warnings.join()).toMatch(/team, deploys.*severityThreshold.*"ok".*snapshot/);
    const text = await project.runAsync(['monitor', 'backup', '--commit', '--notify']);
    expect(text.err).toMatch(/severityThreshold/);
  });

  it('G10: without a channel it says that nobody was told', async () => {
    expect((await run()).envelope.warnings.join()).toMatch(/no notification channel/i);
  });

  it('G10: a run that failed is told too, also before the org was read', async () => {
    notifying([slack()]);
    change((o) => { o.down = true; });
    expect((await run()).code).toBe(1);
    expect(said(posts[0])).toContain('the org did not answer');
    expect((await run(['--branch', 'main'])).code).toBe(1);
    expect(said(posts[1])).toContain('was not recorded');
  });

  it('G10: a channel that cannot be reached is a warning', async () => {
    notifying([slack({ severityThreshold: 'ok', webhookUrlEnv: 'UNSET_HOOK' })]);
    const { code, result, envelope } = await run();
    expect(code).toBe(0);
    expect(result.notified.failed).toHaveLength(1);
    expect(envelope.warnings.join()).toMatch(/team.*no webhook URL/);
  });

  it('G10: a long change list and a name with markup stay within what a channel takes', async () => {
    notifying([slack({ severityThreshold: 'ok' })]);
    await run();
    change(({ types }) => {
      for (let i = 0; i < 60; i++) types.Layout[`Invoice__c-${'x'.repeat(150)}${i}`] = { [`layouts/Invoice__c-${'x'.repeat(150)}${i}.layout-meta.xml`]: '<Layout/>\n' };
      types.ApexClass['<!channel>'] = { 'classes/<!channel>.cls': 'x\n', 'classes/<!channel>.cls-meta.xml': 'x\n' };
    });
    await run();
    const text = posts[1].body.blocks.map((block) => block.text?.text ?? '');
    for (const part of text) expect(part.length).toBeLessThan(3000);
    expect(text.join()).toContain('more)');
    expect(text.join()).not.toContain('<!channel>');
  });
});
