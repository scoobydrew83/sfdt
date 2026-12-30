import { execFileSync } from 'node:child_process';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';
import fs from 'fs-extra';
import { createGitRepo, writeApexClass, customLabelsXml } from '../helpers/git-repo.js';
import { computeMetadataDelta, metadataDeltaFromDiff } from '../../src/lib/metadata-delta.js';

const SRC = 'force-app/main/default';
const LABELS = `${SRC}/labels/CustomLabels.labels-meta.xml`;

let repo;

beforeEach(async () => {
  repo = await createGitRepo('sfdt-delta-');
  await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true}]}\n');
});

afterEach(async () => {
  await repo?.cleanup();
});

const delta = (base, head = 'HEAD') =>
  computeMetadataDelta({ baseRef: base, head, paths: ['force-app/'], cwd: repo.root });

describe('computeMetadataDelta', () => {
  it('stops when git has a package directory under another name too', async ({ skip }) => {
    await writeApexClass(repo, SRC, 'Billing');
    const base = repo.commit('base');
    const blob = repo.git('rev-parse', `HEAD:${SRC}/classes/Billing.cls`);
    repo.git('update-index', '--add', '--cacheinfo', `100644,${blob},Force-App/main/default/classes/Bad.cls`);
    repo.git('commit', '-q', '-m', 'another name');
    if (!(await fs.pathExists(path.join(repo.root, 'Force-App')))) skip('this disk keeps the two names apart');
    await expect(delta(base)).rejects.toThrow('git has the folder force-app under another name, Force-App');
  });

  it('U009: a lone -meta.xml change resolves through its unchanged neighbour at the head ref', async () => {
    await writeApexClass(repo, SRC, 'Billing');
    await repo.write(`${SRC}/staticresources/charts.resource-meta.xml`, '<StaticResource/>\n');
    await repo.write(`${SRC}/staticresources/charts/js/chart.js`, '// v1\n');
    const base = repo.commit('base');
    await repo.write(
      `${SRC}/classes/Billing.cls-meta.xml`,
      '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>67.0</apiVersion><status>Active</status></ApexClass>\n',
    );
    await repo.write(`${SRC}/staticresources/charts/js/chart.js`, '// v2\n');
    repo.commit('head');

    const result = await delta(base);
    expect(result.additive).toEqual({ ApexClass: ['Billing'], StaticResource: ['charts'] });
    expect(result.destructive).toEqual({});
    expect(result.unknown).toEqual([]);
  });

  it('U011: a real git rename deletes the old member and adds the new one', async () => {
    await writeApexClass(repo, SRC, 'OldName', 'public class OldName { public void run() { System.debug(1); } }');
    const base = repo.commit('base');
    repo.git('mv', `${SRC}/classes/OldName.cls`, `${SRC}/classes/NewName.cls`);
    repo.git('mv', `${SRC}/classes/OldName.cls-meta.xml`, `${SRC}/classes/NewName.cls-meta.xml`);
    repo.commit('rename');

    expect(repo.git('diff', '--name-status', base, 'HEAD')).toMatch(/^R\d+\t/m);

    const result = await delta(base);
    expect(result.additive).toEqual({ ApexClass: ['NewName'] });
    expect(result.destructive).toEqual({ ApexClass: ['OldName'] });
  });

  it('U011: deleting one file of a bundle keeps the bundle out of destructive changes', async () => {
    await repo.write(`${SRC}/lwc/card/card.js`, 'export default class Card {}\n');
    await repo.write(`${SRC}/lwc/card/card.js-meta.xml`, '<LightningComponentBundle/>\n');
    await repo.write(`${SRC}/lwc/card/card.css`, '.a{}\n');
    const base = repo.commit('base');
    await repo.remove(`${SRC}/lwc/card/card.css`);
    repo.commit('drop css');

    const result = await delta(base);
    expect(result.additive).toEqual({ LightningComponentBundle: ['card'] });
    expect(result.destructive).toEqual({});
  });

  it('U042: a changed CustomLabels file yields the individual CustomLabel members that changed', async () => {
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello', Farewell: 'Bye', Stale: 'Old' }));
    const base = repo.commit('base');
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello', Farewell: 'Goodbye', Fresh: 'New' }));
    repo.commit('edit labels');

    const result = await delta(base);
    expect(result.additive).toEqual({ CustomLabel: ['Farewell', 'Fresh'] });
    expect(result.destructive).toEqual({ CustomLabel: ['Stale'] });
    expect(result.unknown).toEqual([]);
  });

  it('U042: a new CustomLabels file yields every label, a deleted one deletes every label', async () => {
    const base = repo.commit('empty');
    await repo.write(LABELS, customLabelsXml({ One: '1', Two: '2' }));
    const added = repo.commit('add labels');
    expect((await delta(base)).additive).toEqual({ CustomLabel: ['One', 'Two'] });

    await repo.remove(LABELS);
    repo.commit('remove labels');
    const result = await delta(added);
    expect(result.additive).toEqual({});
    expect(result.destructive).toEqual({ CustomLabel: ['One', 'Two'] });
  });

  it('U042: CompactLayout and ListView changes are members, not unmapped files', async () => {
    await repo.write(`${SRC}/objects/Account/compactLayouts/Summary.compactLayout-meta.xml`, '<CompactLayout/>\n');
    await repo.write(`${SRC}/objects/Account/listViews/Mine.listView-meta.xml`, '<ListView/>\n');
    const base = repo.commit('base');
    await repo.write(`${SRC}/objects/Account/compactLayouts/Summary.compactLayout-meta.xml`, '<CompactLayout><label>S</label></CompactLayout>\n');
    await repo.write(`${SRC}/objects/Account/listViews/Mine.listView-meta.xml`, '<ListView><label>M</label></ListView>\n');
    repo.commit('edit');

    const result = await delta(base);
    expect(result.additive).toEqual({ CompactLayout: ['Account.Summary'], ListView: ['Account.Mine'] });
    expect(result.unknown).toEqual([]);
  });

  it('throws with git\'s own message when the diff fails', async () => {
    repo.commit('base');
    await expect(delta('no-such-ref')).rejects.toThrow(/git diff failed/);
  });
});

const META = (root, body = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://soap.sforce.com/2006/04/metadata">${body}</${root}>\n`;

describe('paths git would quote', () => {
  const AWKWARD = 'a b"c\\d\te';

  it('U009: an added layout with an accented name gets the name the file has', async () => {
    const base = repo.commit('base');
    await repo.write(`${SRC}/layouts/Compte-Présentation du compte.layout-meta.xml`, META('Layout'));
    repo.commit('add layout');

    expect(repo.git('diff', '--name-status', base, 'HEAD')).toContain('Pr\\303\\251sentation');

    const result = await delta(base);
    expect(result.additive).toEqual({ Layout: ['Compte-Présentation du compte'] });
    expect(result.destructive).toEqual({});
    expect(result.unknown).toEqual([]);
  });

  it('U009: a space, a double quote, a backslash and a tab in a file name reach the member name unchanged', async () => {
    const base = repo.commit('base');
    await repo.write(`${SRC}/layouts/Account-${AWKWARD}.layout-meta.xml`, META('Layout'));
    await repo.write(`${SRC}/lwc/card/card.js`, 'export default class Card {}\n');
    await repo.write(`${SRC}/lwc/card/card.js-meta.xml`, META('LightningComponentBundle'));
    await repo.write(`${SRC}/lwc/card/${AWKWARD}.html`, '<template></template>\n');
    repo.commit('add');

    const result = await delta(base);
    expect(result.additive).toEqual({ Layout: [`Account-${AWKWARD}`], LightningComponentBundle: ['card'] });
    expect(result.destructive).toEqual({});
    expect(result.unknown).toEqual([]);
  });

  it('U011: deleting one non-ASCII-named file of an LWC bundle and of a static resource folder deletes nothing and redeploys both', async () => {
    await repo.write(`${SRC}/lwc/card/card.js`, 'export default class Card {}\n');
    await repo.write(`${SRC}/lwc/card/card.js-meta.xml`, META('LightningComponentBundle'));
    await repo.write(`${SRC}/lwc/card/aperçu.html`, '<template></template>\n');
    await repo.write(`${SRC}/staticresources/charts.resource-meta.xml`, META('StaticResource'));
    await repo.write(`${SRC}/staticresources/charts/js/chart.js`, '// chart\n');
    await repo.write(`${SRC}/staticresources/charts/js/données.js`, '// data\n');
    const base = repo.commit('base');
    await repo.remove(`${SRC}/lwc/card/aperçu.html`);
    await repo.remove(`${SRC}/staticresources/charts/js/données.js`);
    repo.commit('drop two files');

    const result = await delta(base);
    expect(result.destructive).toEqual({});
    expect(result.delCount).toBe(0);
    expect(result.additive).toEqual({ LightningComponentBundle: ['card'], StaticResource: ['charts'] });
    expect(result.unknown).toEqual([]);
  });

  it('U011: deleting or renaming a bundle file whose name has a space, a quote, a backslash and a tab deletes nothing', async () => {
    await repo.write(`${SRC}/lwc/card/card.js`, 'export default class Card {}\n');
    await repo.write(`${SRC}/lwc/card/card.js-meta.xml`, META('LightningComponentBundle'));
    await repo.write(`${SRC}/lwc/card/${AWKWARD}.html`, '<template></template>\n');
    await repo.write(`${SRC}/staticresources/charts.resource-meta.xml`, META('StaticResource'));
    await repo.write(`${SRC}/staticresources/charts/${AWKWARD}.js`, '// one file that is renamed\n');
    await repo.write(`${SRC}/staticresources/charts/keep.js`, '// keep\n');
    const base = repo.commit('base');
    await repo.remove(`${SRC}/lwc/card/${AWKWARD}.html`);
    repo.git('mv', `${SRC}/staticresources/charts/${AWKWARD}.js`, `${SRC}/staticresources/charts/${AWKWARD} 2.js`);
    repo.commit('drop and rename');

    const result = await delta(base);
    expect(result.destructive).toEqual({});
    expect(result.additive).toEqual({ LightningComponentBundle: ['card'], StaticResource: ['charts'] });
  });

  it('U011: a project in a subdirectory of the repository reads its own tree: a partly deleted bundle is not deleted', async () => {
    const P = `apps/crm/${SRC}`;
    await repo.write('apps/crm/sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true}]}\n');
    await repo.write(`${P}/lwc/card/card.js`, 'export default class Card {}\n');
    await repo.write(`${P}/lwc/card/card.js-meta.xml`, META('LightningComponentBundle'));
    await repo.write(`${P}/lwc/card/card.css`, '.a{}\n');
    await repo.write(`${P}/labels/CustomLabels.labels-meta.xml`, customLabelsXml({ Greeting: 'Hello', Stale: 'Old' }));
    await writeApexClass(repo, P, 'Gone');
    const base = repo.commit('base');
    await repo.remove(`${P}/lwc/card/card.css`);
    await repo.remove(`${P}/classes/Gone.cls`);
    await repo.remove(`${P}/classes/Gone.cls-meta.xml`);
    await repo.write(`${P}/labels/CustomLabels.labels-meta.xml`, customLabelsXml({ Greeting: 'Hi' }));
    repo.commit('change');

    const result = await computeMetadataDelta({
      baseRef: base,
      paths: ['force-app/'],
      cwd: path.join(repo.root, 'apps/crm'),
    });
    expect(result.additive).toEqual({ CustomLabel: ['Greeting'], LightningComponentBundle: ['card'] });
    expect(result.destructive).toEqual({ ApexClass: ['Gone'], CustomLabel: ['Stale'] });
    expect(result.unknown).toEqual([]);
  });
});

describe('a member is deleted only when no component of that name is left at the head ref', () => {
  it('U011: a package directory outside the git repository is not read, and holds back every deletion', async () => {
    await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true},{"path":"../shared"}]}\n');
    await writeApexClass(repo, SRC, 'Gone');
    await writeApexClass(repo, SRC, 'Kept');
    const base = repo.commit('base');
    await repo.remove(`${SRC}/classes/Gone.cls`);
    await repo.remove(`${SRC}/classes/Gone.cls-meta.xml`);
    await writeApexClass(repo, SRC, 'Added');
    repo.commit('drop');

    const result = await delta(base);

    expect(result.additive).toEqual({ ApexClass: ['Added'] });
    expect(result.destructive).toEqual({});
    expect(result.delCount).toBe(0);
    expect(result.notDeleted).toEqual([
      {
        type: 'ApexClass',
        member: 'Gone',
        code: 'source-unlisted',
        reason: 'git cannot list the package directory "../shared" at HEAD, so whether it still holds this component is not known',
        path: null,
      },
    ]);
  });

  describe('a component on disk that git does not list at the head ref', () => {
    const declare = (dir) =>
      repo.write('sfdx-project.json', JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }, { path: dir }] }));
    const drop = async (name) => {
      await repo.remove(`${SRC}/classes/${name}.cls`);
      await repo.remove(`${SRC}/classes/${name}.cls-meta.xml`);
    };
    const start = async (dir) => {
      await declare(dir);
      for (const name of ['Moved', 'Gone', 'Stay']) await writeApexClass(repo, SRC, name);
    };
    const dropBoth = async () => {
      await drop('Moved');
      await drop('Gone');
    };
    const expectOnlyMovedHeld = (result, at) => {
      expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
      expect(result.notDeleted).toEqual([
        expect.objectContaining({
          member: 'Moved',
          code: 'in-source',
          reason: `still in the source at ${at}/classes/Moved.cls-meta.xml (on disk, not in git at the head ref)`,
        }),
      ]);
    };

    it.each([
      ['the package directory is a committed symlink', 'shared', 'shared', ''],
      ['the package directory is below a committed symlink', 'shared/pkg', 'shared', ''],
      ['the package directory is an ignored symlink', 'shared', 'shared', 'shared\n'],
      ['a symlink is nested beside other files of a package directory', 'pkg', 'pkg/link', ''],
    ])('holds back only that component when %s', async (_, dir, link, ignore) => {
      await start(dir);
      await repo.write('.gitignore', ignore);
      await repo.write('pkg/classes/.gitkeep', '');
      const live = dir.startsWith(link) ? dir : link;
      await writeApexClass(repo, live.replace(link, 'common'), 'Moved');
      await fs.symlink(path.join(repo.root, 'common'), path.join(repo.root, link));
      const base = repo.commit('base');
      await dropBoth();
      repo.commit('drop');
      expectOnlyMovedHeld(await delta(base), live);
    });

    it.each([
      ['ignored by git', 'shared', 'shared/\n'],
      ['in an ignored folder of a package directory with other files', 'force-app/generated', 'force-app/generated/\n'],
      ['in a package directory git has under another letter case', 'Shared', ''],
    ])('holds back only that component when it is %s', async (_, at, ignore) => {
      await start(at.startsWith('force-app') ? 'pkg' : at);
      await repo.write('.gitignore', ignore);
      const base = repo.commit('base');
      await dropBoth();
      await writeApexClass(repo, at === 'Shared' ? 'shared' : at, 'Moved');
      repo.commit('drop');
      const result = await delta(base);
      if (at === 'Shared' && !(await fs.pathExists(path.join(repo.root, 'Shared')))) {
        expect(result.destructive).toEqual({});
        expect(result.notDeleted[0].reason).toContain('only under another letter case');
      } else {
        expectOnlyMovedHeld(result, at);
      }
    });

    it.each([['staged', true], ['untracked', false]])('holds back only that component when it is %s and not committed', async (_, staged) => {
      await start('shared');
      const base = repo.commit('base');
      await dropBoth();
      repo.commit('drop');
      await writeApexClass(repo, 'shared', 'Moved');
      if (staged) repo.git('add', 'shared');
      expectOnlyMovedHeld(await delta(base), 'shared');
    });

    it('holds back a label that an ignored labels file still holds', async () => {
      await declare('shared');
      await repo.write('.gitignore', 'shared/\n');
      await repo.write(LABELS, customLabelsXml({ Kept: 'a', Moved: 'b', Gone: 'c' }));
      const base = repo.commit('base');
      await repo.write(LABELS, customLabelsXml({ Kept: 'a' }));
      await repo.write('shared/labels/CustomLabels.labels-meta.xml', customLabelsXml({ Moved: 'b' }));
      repo.commit('drop');
      const result = await delta(base);
      expect(result.destructive).toEqual({ CustomLabel: ['Gone'] });
      expect(result.notDeleted.map((d) => d.member)).toEqual(['Moved']);
    });

    it.each(['shared', 'force-app/module'])('holds back every deletion when the submodule %s is not checked out', async (at) => {
      await start('shared');
      const base = repo.commit('base');
      repo.git('update-index', '--add', '--cacheinfo', `160000,${base},${at}`);
      repo.git('commit', '-q', '-m', 'submodule');
      const withSubmodule = repo.git('rev-parse', 'HEAD');
      repo.git('rm', '-q', `${SRC}/classes/Moved.cls`, `${SRC}/classes/Moved.cls-meta.xml`);
      repo.git('commit', '-q', '-m', 'drop');
      const result = await delta(withSubmodule);
      expect(result.destructive).toEqual({});
      expect(result.notDeleted).toEqual([
        expect.objectContaining({
          member: 'Moved',
          code: 'source-unlisted',
          reason: expect.stringContaining(`the submodule "${at}" is not checked out at the commit HEAD has`),
        }),
      ]);
    });

    it.each([
      ['LightningComponentBundle', 'lwc/card/card.js', 'lwc/card/card.js-meta.xml', '<LightningComponentBundle/>'],
      ['AuraDefinitionBundle', 'aura/card/card.cmp', 'aura/card/card.cmp-meta.xml', '<AuraDefinitionBundle/>'],
    ])('holds back a %s taken out of git and still on disk', async (type, content, metaFile, xml) => {
      await repo.write(`${SRC}/${content}`, 'x\n');
      await repo.write(`${SRC}/${metaFile}`, xml);
      const base = repo.commit('base');
      repo.git('rm', '-r', '-q', '--cached', `${SRC}/${path.dirname(content)}`);
      repo.git('commit', '-q', '-m', 'untrack');
      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.notDeleted).toEqual([expect.objectContaining({ type, member: 'card', code: 'in-source' })]);
    });

    it('holds back a label put back in its file and not committed, and no label of another branch', async () => {
      await repo.write(LABELS, customLabelsXml({ Kept: 'a', Back: 'b', Gone: 'c' }));
      const base = repo.commit('base');
      repo.git('checkout', '-q', '-b', 'cleanup');
      await repo.write(LABELS, customLabelsXml({ Kept: 'a' }));
      repo.commit('drop');
      await repo.write(LABELS, customLabelsXml({ Kept: 'a', Back: 'b' }));
      const result = await delta(base);
      expect(result.destructive).toEqual({ CustomLabel: ['Gone'] });
      expect(result.notDeleted.map((d) => d.member)).toEqual(['Back']);
      repo.git('checkout', '-q', '-f', 'main');
      expect((await delta(base, 'cleanup')).destructive).toEqual({ CustomLabel: ['Back', 'Gone'] });
    });

    it('still deletes beside links to dotfiles, to node_modules and to a folder without files', async () => {
      await start('pkg');
      await repo.write('.eslintrc.json', '{}');
      await repo.write('pkg/lwc/.gitkeep', '');
      await fs.ensureDir(path.join(repo.root, 'empty'));
      await fs.symlink('../../.eslintrc.json', path.join(repo.root, 'pkg/lwc/.eslintrc.json'));
      await fs.symlink('../missing', path.join(repo.root, 'pkg/node_modules'));
      await fs.symlink('../empty', path.join(repo.root, 'pkg/empty'));
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      expect((await delta(base)).destructive).toEqual({ ApexClass: ['Gone'] });
    });

    it('runs no command from a folder that is laid out as a git repository', async () => {
      await start('.');
      const marker = path.join(repo.root, 'ran');
      await repo.write('planted/HEAD', 'ref: refs/heads/main\n');
      await repo.write('planted/objects/keep.txt', 'x');
      await repo.write('planted/refs/keep.txt', 'x');
      await repo.write('planted/config', `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n\tfsmonitor = "touch '${marker}'; false"\n`);
      await fs.symlink('missing', path.join(repo.root, 'planted/link'));
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      const result = await delta(base);
      expect(await fs.pathExists(marker)).toBe(false);
      expect(result.destructive).toEqual({});
    });

    it('starts git only in the project or in a submodule that has a .git', async () => {
      await start('.');
      await repo.write('planted/HEAD', 'ref: refs/heads/main\n');
      await fs.symlink('missing', path.join(repo.root, 'planted/link'));
      const base = await dropGoneAfterSubmodule('Vendor');
      await repo.write('Vendor/HEAD', 'ref: refs/heads/main\n');
      const log = path.join(repo.root, '../', `${path.basename(repo.root)}-git-log`);
      const bin = `${log}-bin`;
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      await fs.outputFile(path.join(bin, 'git'), `#!/bin/sh\npwd -P >> '${log}'\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
      vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
      try {
        await delta(base);
        const folders = new Set((await fs.readFile(log, 'utf8')).trim().split('\n'));
        expect([...folders]).toEqual([await fs.realpath(repo.root)]);
      } finally {
        vi.unstubAllEnvs();
        await fs.remove(log);
        await fs.remove(bin);
      }
    });

    it('still deletes when a symlink that git ignores leads nowhere', async () => {
      await start('.');
      await repo.write('.gitignore', 'out/\n');
      await repo.write('out/log.txt', 'x');
      await fs.symlink('missing', path.join(repo.root, 'out/latest'));
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      expect((await delta(base)).destructive).toEqual({ ApexClass: ['Gone'] });
    });

    it.each([
      ['holds back every deletion when git wrote a link to a folder as a text file', '../common', {}],
      ['still deletes when git wrote a link to a file as a text file', '../common/readme.txt', { ApexClass: ['Gone'] }],
    ])('%s', async (_, target, destructive) => {
      await start('pkg');
      await repo.write('pkg/classes/.gitkeep', '');
      await repo.write('common/readme.txt', 'x');
      await fs.symlink(target, path.join(repo.root, 'pkg/shared'));
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      repo.git('config', 'core.symlinks', 'false');
      await fs.remove(path.join(repo.root, 'pkg/shared'));
      repo.git('checkout', '--', 'pkg/shared');
      expect((await fs.lstat(path.join(repo.root, 'pkg/shared'))).isFile()).toBe(true);
      expect((await delta(base)).destructive).toEqual(destructive);
    });

    const writeLinksAsText = async (at, links) => {
      const git = (...args) => repo.git('-C', path.join(repo.root, at), ...args);
      git('config', 'core.symlinks', 'false');
      for (const link of links) {
        await fs.remove(path.join(repo.root, at, link));
        git('checkout', '--', link);
      }
    };

    it('holds back every deletion when a link written as text leads to another one', async () => {
      await start('pkg');
      await repo.write('real/readme.txt', 'x');
      await repo.write('links/readme.txt', 'x');
      await repo.write('pkg/classes/.gitkeep', '');
      await fs.symlink('../real', path.join(repo.root, 'links/common'));
      await fs.symlink('../links/common', path.join(repo.root, 'pkg/shared'));
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      await writeLinksAsText('.', ['links/common', 'pkg/shared']);
      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.notDeleted[0].reason).toContain('the link "pkg/shared" cannot be followed');
    });

    it.each([
      ['an absolute path', () => path.join(repo.root, 'common/readme.txt')],
      ['a Windows network path', () => '\\\\host\\share'],
    ])('holds back every deletion, and does not look there, when a link written as text names %s', async (_, target) => {
      await start('pkg');
      await repo.write('common/readme.txt', 'x');
      await repo.write('pkg/classes/.gitkeep', '');
      await repo.write('pkg/\\\\host\\share', 'x');
      await fs.symlink(target(), path.join(repo.root, 'pkg/shared'));
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      await writeLinksAsText('.', ['pkg/shared']);
      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.notDeleted[0].reason).toContain('the link "pkg/shared" cannot be followed');
    });

    it.each([
      ['through a real link', async () => {
        await fs.symlink('links', path.join(repo.root, 'via'));
        await fs.symlink('../via/common', path.join(repo.root, 'pkg/shared'));
        return ['links/common', 'pkg/shared'];
      }],
      ['and is a real link itself', async () => {
        await fs.symlink('../links/common', path.join(repo.root, 'pkg/shared'));
        return ['links/common'];
      }],
    ])('holds back every deletion when a link leads to a link written as text %s', async (_, link) => {
      await start('pkg');
      await repo.write('real/readme.txt', 'x');
      await repo.write('links/readme.txt', 'x');
      await repo.write('pkg/classes/.gitkeep', '');
      await fs.symlink('../real', path.join(repo.root, 'links/common'));
      const asText = await link();
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      await writeLinksAsText('.', asText);
      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.notDeleted[0].reason).toContain('the link "pkg/shared" cannot be followed');
    });

    it('holds back every deletion when the package directory below a link is a link that leads nowhere', async () => {
      await start('shared/pkg');
      await repo.write('common/readme.txt', 'x');
      await fs.symlink('common', path.join(repo.root, 'shared'));
      await fs.symlink('../missing', path.join(repo.root, 'common/pkg'));
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.notDeleted[0].reason).toContain('the link "shared/pkg" cannot be followed');
    });

    it('holds back every deletion when a submodule has a link to a folder written as text', async () => {
      await linkPackageTo(null);
      await repo.write('pkg/sub/lib/readme.txt', 'x');
      await fs.ensureDir(path.join(repo.root, 'pkg/sub/main'));
      await fs.symlink('../../../lib', path.join(repo.root, 'pkg/sub/main/shared'));
      await repo.write('lib/readme.txt', 'x');
      const commit = await makeRepository('pkg/sub', ['classes/Other.cls']);
      const base = await dropGoneAfterSubmodule('pkg/sub', commit);
      await writeLinksAsText('pkg/sub', ['main/shared']);
      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.notDeleted[0].reason).toContain('the link "pkg/sub/main/shared" cannot be followed');
    });

    it.each([['text', 'one\ntwo\n'], ['nothing', '']])('still deletes when a real file with %s replaced a link', async (_, content) => {
      await start('pkg');
      await repo.write('common/readme.txt', 'x');
      await repo.write('pkg/classes/.gitkeep', '');
      await fs.symlink('../common/readme.txt', path.join(repo.root, 'pkg/notes.txt'));
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      await fs.remove(path.join(repo.root, 'pkg/notes.txt'));
      await repo.write('pkg/notes.txt', content);
      expect((await delta(base)).destructive).toEqual({ ApexClass: ['Gone'] });
    });

    it('holds back every deletion when a committed symlink leads nowhere', async () => {
      await start('pkg');
      await repo.write('pkg/classes/.gitkeep', '');
      await fs.symlink('../missing', path.join(repo.root, 'pkg/main'));
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.notDeleted[0].reason).toContain('the link "pkg/main" cannot be followed');
    });

    it('holds back every deletion, and does not hang, when folders link to each other', async () => {
      await start('pkg');
      for (let i = 0; i < 12; i++) {
        await repo.write(`pkg/d${i}/.gitkeep`, '');
        for (let j = 0; j < 12; j++) if (i !== j) await fs.symlink(`../d${j}`, path.join(repo.root, `pkg/d${i}/l${j}`));
      }
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.notDeleted[0].reason).toContain('lead to the same folders too many times');
    }, 30_000);

    it('still deletes when 120 folders link to one shared folder', async () => {
      await start('pkg');
      await writeApexClass(repo, 'shared', 'Common');
      for (let i = 0; i < 120; i++) {
        await repo.write(`pkg/d${i}/.gitkeep`, '');
        await fs.symlink('../../shared', path.join(repo.root, `pkg/d${i}/shared`));
      }
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      expect((await delta(base)).destructive).toEqual({ ApexClass: ['Gone'] });
    });

    it.each([
      ['a link to a submodule that is not checked out', '../vendor/sub', 'vendor/sub'],
      ['a link to a folder that holds such a submodule', '../vendor', 'vendor/sub'],
    ])('holds back every deletion behind %s', async (_, target, submodule) => {
      await start('pkg');
      await repo.write('pkg/classes/.gitkeep', '');
      await fs.symlink(target, path.join(repo.root, 'pkg/shared'));
      const first = repo.commit('base');
      repo.git('update-index', '--add', '--cacheinfo', `160000,${first},${submodule}`);
      await fs.ensureDir(path.join(repo.root, submodule));
      repo.git('commit', '-q', '-m', 'submodule');
      const base = repo.git('rev-parse', 'HEAD');
      repo.git('rm', '-q', `${SRC}/classes/Gone.cls`, `${SRC}/classes/Gone.cls-meta.xml`);
      repo.git('commit', '-q', '-m', 'drop');
      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.notDeleted[0].reason).toContain(`"${submodule}"`);
    });

    const dropGoneAfterSubmodule = async (submodule, commit = 'a'.repeat(40)) => {
      repo.git('add', '-A', '--', '.', `:!${submodule}`);
      repo.git('commit', '-q', '--allow-empty', '-m', 'base');
      repo.git('update-index', '--add', '--cacheinfo', `160000,${commit},${submodule}`);
      repo.git('commit', '-q', '-m', 'submodule');
      const base = repo.git('rev-parse', 'HEAD');
      repo.git('rm', '-q', `${SRC}/classes/Gone.cls`, `${SRC}/classes/Gone.cls-meta.xml`);
      repo.git('commit', '-q', '-m', 'drop');
      return base;
    };

    it('holds back every deletion when only a dotfile is in the submodule behind a link', async () => {
      await start('pkg');
      await repo.write('.gitignore', '.DS_Store\n');
      await repo.write('pkg/classes/.gitkeep', '');
      await fs.symlink('../vendor/sub', path.join(repo.root, 'pkg/shared'));
      const base = await dropGoneAfterSubmodule('vendor/sub');
      await repo.write('vendor/sub/.DS_Store', '');
      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.notDeleted[0].reason).toContain('"vendor/sub"');
    });

    const makeRepository = async (at, files, submodule) => {
      const git = (...args) => repo.git('-C', path.join(repo.root, at), ...args);
      for (const file of files) await repo.write(`${at}/${file}`, 'x');
      repo.git('init', '-q', path.join(repo.root, at));
      git('config', 'user.name', 'Test');
      git('config', 'user.email', 'test@example.com');
      git('add', '-A');
      if (submodule) git('update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},${submodule}`);
      git('commit', '-q', '-m', 'files');
      return git('rev-parse', 'HEAD').trim();
    };
    const linkPackageTo = async (target) => {
      await start('pkg');
      await repo.write('pkg/classes/.gitkeep', '');
      if (target) await fs.symlink(target, path.join(repo.root, 'pkg/shared'));
      repo.commit('start');
    };
    const expectHeldFor = (result, submodule) => {
      expect(result.destructive).toEqual({});
      expect(result.notDeleted[0].reason).toContain(`the submodule "${submodule}" is not checked out at the commit HEAD has`);
    };

    it.each(['vendor/outer', 'pkg/outer'])('holds back every deletion when a submodule inside the submodule %s is not checked out', async (outer) => {
      await linkPackageTo(outer.startsWith('vendor') ? '../vendor/outer' : null);
      const commit = await makeRepository(outer, ['classes/Other.cls'], 'inner');
      const base = await dropGoneAfterSubmodule(outer, commit);
      expectHeldFor(await delta(base), `${outer}/inner`);
    });

    it.each([
      ['a link to it', '../vendor/sub'],
      ['a link to a folder in it', '../vendor/sub/classes'],
    ])('holds back every deletion when a submodule behind %s is at another commit', async (_, target) => {
      await linkPackageTo(target);
      await makeRepository('vendor/sub', ['classes/Other.cls']);
      const base = await dropGoneAfterSubmodule('vendor/sub', 'b'.repeat(40));
      expectHeldFor(await delta(base), 'vendor/sub');
    });

    it('holds back only the component that a submodule at its commit has, also inside a git hook', async () => {
      await linkPackageTo('../vendor/sub');
      const commit = await makeRepository('vendor/sub', ['classes/Moved.cls', 'classes/Moved.cls-meta.xml']);
      const first = await dropGoneAfterSubmodule('vendor/sub', commit);
      repo.git('rm', '-q', `${SRC}/classes/Moved.cls`, `${SRC}/classes/Moved.cls-meta.xml`);
      repo.git('commit', '-q', '-m', 'move');
      expectOnlyMovedHeld(await delta(first), 'pkg/shared');
      vi.stubEnv('GIT_DIR', path.join(repo.root, '.git'));
      try {
        expectOnlyMovedHeld(await delta(first), 'pkg/shared');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('holds back every deletion, and does not hang, when a submodule has an empty .git folder', async () => {
      await linkPackageTo(null);
      const base = await dropGoneAfterSubmodule('pkg/sub');
      await fs.ensureDir(path.join(repo.root, 'pkg/sub/.git'));
      expectHeldFor(await delta(base), 'pkg/sub');
    }, 15_000);

    it.each([
      ['an empty .git folder', (at) => fs.ensureDir(path.join(at, '.git'))],
      ['a broken .git file', (at) => fs.outputFile(path.join(at, '.git'), 'gitdir: ../missing')],
      ['no commit yet', (at) => repo.git('init', '-q', at)],
    ])('still deletes when a submodule no package directory reaches has %s', async (_, prepare) => {
      await linkPackageTo(null);
      const base = await dropGoneAfterSubmodule('docs/theme');
      await prepare(path.join(repo.root, 'docs/theme'));
      expect((await delta(base)).destructive).toEqual({ ApexClass: ['Gone'] });
    }, 15_000);

    it('holds back every deletion when only the head ref has the submodule in a linked folder', async () => {
      await start('pkg');
      await repo.write('pkg/classes/.gitkeep', '');
      await repo.write('vendor/readme.txt', 'x');
      await fs.symlink('../vendor', path.join(repo.root, 'pkg/shared'));
      repo.commit('start');
      repo.git('checkout', '-q', '-b', 'feature');
      const base = await dropGoneAfterSubmodule('vendor/sub');
      repo.git('checkout', '-q', 'main');
      await fs.remove(path.join(repo.root, 'vendor/sub'));
      const result = await delta(base, 'feature');
      expect(result.destructive).toEqual({});
      expect(result.notDeleted[0].reason).toContain('"vendor/sub"');
    });

    it('still deletes beside a submodule that no package directory reaches', async () => {
      await start('pkg');
      await repo.write('pkg/classes/.gitkeep', '');
      const base = await dropGoneAfterSubmodule('vendor/sub');
      expect((await delta(base)).destructive).toEqual({ ApexClass: ['Gone'] });
    });

    it('still deletes when 60 folders link to one shared folder of 200 folders', async () => {
      await start('pkg');
      await repo.write('.gitignore', 'shared/\n');
      for (let i = 0; i < 200; i++) await repo.write(`shared/lwc/c${i}/c${i}.js`, 'x');
      for (let i = 0; i < 60; i++) {
        await repo.write(`pkg/d${i}/.gitkeep`, '');
        await fs.symlink('../../shared', path.join(repo.root, `pkg/d${i}/shared`));
      }
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      expect((await delta(base)).destructive).toEqual({ ApexClass: ['Gone'] });
    });

    it('still deletes when the project is reached through a symlink to a folder of the repository', async () => {
      await repo.write('app/sfdx-project.json', JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }] }));
      await writeApexClass(repo, `app/${SRC}`, 'Gone');
      await writeApexClass(repo, `app/${SRC}`, 'Stay');
      const base = repo.commit('base');
      await repo.remove(`app/${SRC}/classes/Gone.cls`);
      await repo.remove(`app/${SRC}/classes/Gone.cls-meta.xml`);
      repo.commit('drop');
      const link = `${repo.root}-link`;
      await fs.symlink(path.join(repo.root, 'app'), link);
      try {
        const result = await computeMetadataDelta({ baseRef: base, paths: ['force-app/'], cwd: link });
        expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
      } finally {
        await fs.remove(link);
      }
    });

    it('holds back every deletion behind a link to a folder that holds a dangling link', async () => {
      await start('pkg');
      await repo.write('pkg/classes/.gitkeep', '');
      await repo.write('common/classes/.gitkeep', '');
      await fs.symlink('../common', path.join(repo.root, 'pkg/shared'));
      await fs.symlink('../missing', path.join(repo.root, 'common/main'));
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.notDeleted[0].reason).toContain('"pkg/shared/main"');
    });

    it('still deletes an LWC that leaves only files git ignored, such as its compiled code', async () => {
      await repo.write('.gitignore', '*.js\n');
      await repo.write(`${SRC}/lwc/card/card.ts`, 'x\n');
      await repo.write(`${SRC}/lwc/card/card.html`, '<template></template>\n');
      await repo.write(`${SRC}/lwc/card/card.js-meta.xml`, '<LightningComponentBundle/>');
      await repo.write(`${SRC}/lwc/card/card.js`, 'x\n');
      const base = repo.commit('base');
      repo.git('rm', '-r', '-q', `${SRC}/lwc/card`);
      repo.git('commit', '-q', '-m', 'drop');
      expect(await fs.pathExists(path.join(repo.root, SRC, 'lwc/card/card.js'))).toBe(true);
      expect((await delta(base)).destructive).toEqual({ LightningComponentBundle: ['card'] });
    });

    it('survives a symlink that leads back to its own folder', async () => {
      await start('pkg');
      await repo.write('pkg/classes/.gitkeep', '');
      await fs.symlink('..', path.join(repo.root, 'pkg/loop'));
      const base = repo.commit('base');
      await drop('Gone');
      repo.commit('drop');
      expect((await delta(base)).destructive).toEqual({ ApexClass: ['Gone'] });
    });

    it('still deletes when only a leftover file is there, and when the change emptied the directory', async () => {
      await start('shared');
      await repo.write('.gitignore', '.DS_Store\njsconfig.json\n');
      await writeApexClass(repo, 'shared', 'Last');
      const base = repo.commit('base');
      await dropBoth();
      await repo.remove('shared');
      await repo.write('shared/.DS_Store', '');
      await repo.write('shared/lwc/jsconfig.json', '{}');
      repo.commit('drop');
      const result = await computeMetadataDelta({ baseRef: base, paths: ['force-app/', 'shared/'], cwd: repo.root });
      expect(result.destructive).toEqual({ ApexClass: ['Gone', 'Last', 'Moved'] });
      expect(result.notDeleted).toEqual([]);
    });

    it('still deletes what another branch deletes while the checked-out commit has it', async () => {
      await start('shared');
      const base = repo.commit('base');
      repo.git('checkout', '-q', '-b', 'cleanup');
      await dropBoth();
      repo.commit('drop');
      repo.git('checkout', '-q', 'main');
      const result = await delta(base, 'cleanup');
      expect(result.destructive).toEqual({ ApexClass: ['Gone', 'Moved'] });
    });
  });

  describe('a package directory outside the project, in a project below the git root', () => {
    const APP = 'apps/crm';
    const IN = `${APP}/force-app/main/default`;
    const SHARED = 'apps/shared/main/default';
    const inApp = (base, more = {}) =>
      computeMetadataDelta({ baseRef: base, head: 'HEAD', paths: ['force-app/'], cwd: path.join(repo.root, APP), ...more });
    const declare = (dirs) =>
      repo.write(`${APP}/sfdx-project.json`, `${JSON.stringify({ packageDirectories: dirs.map((d) => ({ path: d })) })}\n`);

    async function dropFromTheApp() {
      await writeApexClass(repo, IN, 'Dup');
      await writeApexClass(repo, IN, 'Gone');
      await writeApexClass(repo, SHARED, 'Dup');
      const base = repo.commit('base');
      for (const name of ['Dup', 'Gone']) {
        await repo.remove(`${IN}/classes/${name}.cls`);
        await repo.remove(`${IN}/classes/${name}.cls-meta.xml`);
      }
      repo.commit('drop');
      return base;
    }

    it('I153: one the head ref declares and the caller does not name keeps the component it still holds', async () => {
      await declare(['force-app', '..\\shared\\']);
      const base = await dropFromTheApp();

      const result = await inApp(base);

      expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
      expect(result.notDeleted.map((d) => `${d.member}: ${d.reason}`)).toEqual([
        'Dup: still in the source at ../shared/main/default/classes/Dup.cls-meta.xml',
      ]);
    });

    it('I153: one the caller names in `protect` and the head ref does not declare keeps the component it still holds', async () => {
      await declare(['force-app']);
      const base = await dropFromTheApp();

      expect((await inApp(base)).destructive).toEqual({ ApexClass: ['Dup', 'Gone'] });
      const result = await inApp(base, { protect: ['../shared/'] });
      expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
      expect(result.notDeleted.map((d) => d.member)).toEqual(['Dup']);
    });

    it('I153: one that holds no file at the head ref holds back every deletion, each with the reason', async () => {
      await declare(['force-app', '../missing']);
      const base = await dropFromTheApp();

      const result = await inApp(base);

      expect(result.destructive).toEqual({});
      expect(result.notDeleted.map((d) => `${d.member}: ${d.code}: ${d.reason}`)).toEqual(
        ['Dup', 'Gone'].map(
          (name) =>
            `${name}: source-unlisted: git lists no file in the package directory "../missing" at HEAD, so whether it still holds this component is not known`,
        ),
      );
    });

    it('I153: an absolute package path outside the git repository holds back every deletion', async () => {
      await declare(['force-app', '/nowhere/shared']);
      const base = await dropFromTheApp();

      const result = await inApp(base);

      expect(result.destructive).toEqual({});
      expect(result.notDeleted.map((d) => d.code)).toEqual(['source-unlisted', 'source-unlisted']);
    });

    it('I153: one that is also a compared path, as in sfdt release, holds nothing back by being empty', async () => {
      await declare(['force-app', '../shared']);
      await writeApexClass(repo, IN, 'Gone');
      await writeApexClass(repo, SHARED, 'Last');
      const base = repo.commit('base');
      await repo.remove(`${IN}/classes/Gone.cls`);
      await repo.remove(`${IN}/classes/Gone.cls-meta.xml`);
      await repo.remove(`${SHARED}/classes/Last.cls`);
      await repo.remove(`${SHARED}/classes/Last.cls-meta.xml`);
      repo.commit('empty the shared directory');

      const result = await inApp(base, { paths: ['force-app/', '../shared/'] });

      expect(result.notDeleted).toEqual([]);
      expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
    });
  });

  it('U011: a case-only rename of an Apex class deletes nothing', async () => {
    await writeApexClass(repo, SRC, 'Billing');
    const base = repo.commit('base');
    repo.git('mv', `${SRC}/classes/Billing.cls`, `${SRC}/classes/billing.cls`);
    repo.git('mv', `${SRC}/classes/Billing.cls-meta.xml`, `${SRC}/classes/billing.cls-meta.xml`);
    repo.commit('rename by case');

    const result = await delta(base);
    expect(result.additive).toEqual({ ApexClass: ['billing'] });
    expect(result.destructive).toEqual({});
    expect(result.delCount).toBe(0);
  });

  it('U011: a case-only rename of a custom field deletes nothing', async () => {
    await repo.write(`${SRC}/objects/Invoice__c/Invoice__c.object-meta.xml`, META('CustomObject'));
    await repo.write(`${SRC}/objects/Invoice__c/fields/Total__c.field-meta.xml`, META('CustomField', '<fullName>Total__c</fullName>'));
    const base = repo.commit('base');
    repo.git('mv', `${SRC}/objects/Invoice__c/fields/Total__c.field-meta.xml`, `${SRC}/objects/Invoice__c/fields/total__c.field-meta.xml`);
    repo.commit('rename by case');

    const result = await delta(base);
    expect(result.additive).toEqual({ CustomField: ['Invoice__c.total__c'] });
    expect(result.destructive).toEqual({});
  });

  it('U011: a case-only rename that git reports as a delete and an add deletes nothing', async () => {
    await writeApexClass(repo, SRC, 'Billing', 'public class Billing { /* one */ }');
    const base = repo.commit('base');
    repo.git('rm', '-q', `${SRC}/classes/Billing.cls`, `${SRC}/classes/Billing.cls-meta.xml`);
    await repo.write(`${SRC}/classes/billing.cls`, 'public with sharing class billing {\n  public Integer total() { return 42; }\n  public String name() { return \'rewritten\'; }\n}\n');
    await repo.write(`${SRC}/classes/billing.cls-meta.xml`, META('ApexClass', '<apiVersion>66.0</apiVersion><status>Inactive</status><packageVersions/>'));
    repo.commit('rewrite under a new case');
    expect(repo.git('diff', '--name-status', base, 'HEAD')).toMatch(/^D\t.*Billing\.cls$/m);

    const result = await delta(base);
    expect(result.additive).toEqual({ ApexClass: ['billing'] });
    expect(result.destructive).toEqual({});
  });

  it('U011: a rename that changes only the URL-encoding or the Unicode form of a name deletes nothing', async () => {
    const nfc = 'Pr\u00e9sentation';
    const nfd = 'Pre\u0301sentation';
    repo.git('config', 'core.precomposeunicode', 'false');
    await repo.write(`${SRC}/layouts/Account-Sales (EU).layout-meta.xml`, META('Layout'));
    await repo.write(`${SRC}/layouts/Account-${nfd}.layout-meta.xml`, META('Layout'));
    const base = repo.commit('base');
    repo.git('mv', `${SRC}/layouts/Account-Sales (EU).layout-meta.xml`, `${SRC}/layouts/Account-Sales %28EU%29.layout-meta.xml`);
    repo.git('rm', '-q', `${SRC}/layouts/Account-${nfd}.layout-meta.xml`);
    await repo.write(`${SRC}/layouts/Account-${nfc}.layout-meta.xml`, META('Layout'));
    repo.commit('re-encode');

    const result = await delta(base);
    expect(result.additive).toEqual({ Layout: [`Account-${nfc}`, 'Account-Sales %28EU%29'] });
    expect(result.destructive).toEqual({});
  });

  it('U011: a custom label renamed only by case is not deleted', async () => {
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello', Stale: 'Old' }));
    const base = repo.commit('base');
    await repo.write(LABELS, customLabelsXml({ greeting: 'Hello' }));
    repo.commit('rename label by case');

    const result = await delta(base);
    expect(result.additive).toEqual({ CustomLabel: ['greeting'] });
    expect(result.destructive).toEqual({ CustomLabel: ['Stale'] });
  });

  it('U011: a custom label removed from one labels file and still in another is not deleted', async () => {
    const OTHER = 'extras/main/default/labels/CustomLabels.labels-meta.xml';
    await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true},{"path":"extras"}]}\n');
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello', Shared: 'One', Stale: 'Old' }));
    await repo.write(OTHER, customLabelsXml({ shared: 'One' }));
    const base = repo.commit('base');
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello' }));
    repo.commit('drop two labels');

    const result = await delta(base);
    expect(result.destructive).toEqual({ CustomLabel: ['Stale'] });
  });

  it('U011: a class deleted from one package directory and still in another, outside the diffed paths, is not deleted', async () => {
    await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true},{"path":"./extras/"}]}\n');
    await writeApexClass(repo, SRC, 'Shared');
    await writeApexClass(repo, SRC, 'Gone');
    await repo.write('extras/main/default/classes/.gitkeep', '');
    const base = repo.commit('base');
    repo.git('mv', `${SRC}/classes/Shared.cls`, 'extras/main/default/classes/shared.cls');
    repo.git('mv', `${SRC}/classes/Shared.cls-meta.xml`, 'extras/main/default/classes/shared.cls-meta.xml');
    await repo.remove(`${SRC}/classes/Gone.cls`);
    await repo.remove(`${SRC}/classes/Gone.cls-meta.xml`);
    repo.commit('move to the other package');

    const result = await delta(base);
    expect(result.additive).toEqual({});
    expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
  });

  it('U011: an object whose own file is deleted while its fields remain in another package directory is not deleted', async () => {
    await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true},{"path":"extras"}]}\n');
    await repo.write(`${SRC}/objects/Invoice__c/Invoice__c.object-meta.xml`, META('CustomObject'));
    await repo.write('extras/main/default/objects/Invoice__c/fields/Total__c.field-meta.xml', META('CustomField', '<fullName>Total__c</fullName>'));
    const base = repo.commit('base');
    await repo.remove(`${SRC}/objects/Invoice__c/Invoice__c.object-meta.xml`);
    repo.commit('drop the object file');

    const result = await delta(base);
    expect(result.destructive).toEqual({});
  });

  it('U011: a report folder that still holds a report is not deleted; an emptied one is', async () => {
    await repo.write(`${SRC}/reports/Sales.reportFolder-meta.xml`, META('ReportFolder'));
    await repo.write(`${SRC}/reports/Sales/Pipeline.report-meta.xml`, META('Report'));
    await repo.write(`${SRC}/reports/Old.reportFolder-meta.xml`, META('ReportFolder'));
    await repo.write(`${SRC}/reports/Old/Stale.report-meta.xml`, META('Report'));
    const base = repo.commit('base');
    await repo.remove(`${SRC}/reports/Sales.reportFolder-meta.xml`);
    await repo.remove(`${SRC}/reports/Old.reportFolder-meta.xml`);
    await repo.remove(`${SRC}/reports/Old/Stale.report-meta.xml`);
    repo.commit('drop folder files');

    const result = await delta(base);
    expect(result.destructive).toEqual({ Report: ['Old/', 'Old/Stale'] });
  });

  it('U011: a deleted report is deleted although a folder beside it has its name and still holds a report', async () => {
    await repo.write(`${SRC}/reports/Sales.reportFolder-meta.xml`, META('ReportFolder'));
    await repo.write(`${SRC}/reports/Sales/Sub.report-meta.xml`, META('Report'));
    await repo.write(`${SRC}/reports/Sales/Sub/Deep.report-meta.xml`, META('Report'));
    const base = repo.commit('base');
    await repo.remove(`${SRC}/reports/Sales/Sub.report-meta.xml`);
    repo.commit('drop the report');

    const result = await delta(base);
    expect(result.destructive).toEqual({ Report: ['Sales/Sub'] });
    expect(result.additive).toEqual({});
  });

  it('U011: a report and the file of a folder with its name are deleted together: the report goes, the folder that still holds a report stays', async () => {
    await repo.write(`${SRC}/reports/Sales.reportFolder-meta.xml`, META('ReportFolder'));
    await repo.write(`${SRC}/reports/Sales/Sub.report-meta.xml`, META('Report'));
    await repo.write(`${SRC}/reports/Sales/Sub.reportFolder-meta.xml`, META('ReportFolder'));
    await repo.write(`${SRC}/reports/Sales/Sub/Deep.report-meta.xml`, META('Report'));
    await repo.write(`${SRC}/documents/Logos.documentFolder-meta.xml`, META('DocumentFolder'));
    await repo.write(`${SRC}/documents/Logos/mark.png`, 'png\n');
    await repo.write(`${SRC}/documents/Logos/mark.png-meta.xml`, META('Document'));
    const base = repo.commit('base');
    await repo.remove(`${SRC}/reports/Sales/Sub.report-meta.xml`);
    await repo.remove(`${SRC}/reports/Sales/Sub.reportFolder-meta.xml`);
    await repo.remove(`${SRC}/documents/Logos.documentFolder-meta.xml`);
    repo.commit('drop the report and two folder files');

    const result = await delta(base);
    expect(result.destructive).toEqual({ Report: ['Sales/Sub'] });
    expect(result.additive).toEqual({});
  });

  it('U011: a deleted labels file whose labels cannot be read fails; it never deletes the whole CustomLabels member', async () => {
    await repo.write(
      LABELS,
      '<?xml version="1.0" encoding="UTF-8"?>\n<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">\n<labels><fullName>Named</fullName></labels>\n<labels><value>nameless</value></labels>\n</CustomLabels>\n',
    );
    const base = repo.commit('base');
    await repo.remove(LABELS);
    repo.commit('drop labels');

    await expect(delta(base)).rejects.toThrow(/CustomLabels\.labels-meta\.xml was deleted, and the members it held .* cannot be read/);
  });

  it('U011: a labels file committed with merge markers deletes no label: the whole file is named', async () => {
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello', Farewell: 'Bye' }));
    const base = repo.commit('base');
    const ours = customLabelsXml({ Greeting: 'Hi' });
    const theirs = customLabelsXml({ Greeting: 'Hey' });
    await repo.write(LABELS, `<<<<<<< ours\n${ours}=======\n${theirs}>>>>>>> theirs\n`);
    repo.commit('bad merge');

    const result = await delta(base);
    expect(result.destructive).toEqual({});
    expect(result.additive).toEqual({ CustomLabels: ['CustomLabels'] });
  });
});

describe('a ref whose name sfdt does not pass on to git as a ref', () => {
  it('V06: a tag with a plus sign is read by the commit git resolves it to: file lists and labels come from that commit', async () => {
    await writeApexClass(repo, SRC, 'Legacy');
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello', Farewell: 'Bye' }));
    repo.commit('base');
    repo.git('tag', 'v1.0.0+build.1');
    await repo.remove(`${SRC}/classes/Legacy.cls`);
    await repo.remove(`${SRC}/classes/Legacy.cls-meta.xml`);
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello' }));
    repo.commit('head');
    repo.git('tag', '-a', '-m', 'annotated', 'v1.0.1+build.2');

    const expected = { ApexClass: ['Legacy'], CustomLabel: ['Farewell'] };
    expect((await delta('v1.0.0+build.1')).destructive).toEqual(expected);
    expect((await delta('v1.0.0+build.1', 'v1.0.1+build.2')).destructive).toEqual(expected);
  });

  it('V06: a ref git resolves to no commit still fails, and a blob or a range is no commit', async () => {
    await writeApexClass(repo, SRC, 'Legacy');
    const base = repo.commit('base');
    await repo.remove(`${SRC}/classes/Legacy.cls`);
    await repo.remove(`${SRC}/classes/Legacy.cls-meta.xml`);
    repo.commit('head');
    const diff = `D\0${SRC}/classes/Legacy.cls\0D\0${SRC}/classes/Legacy.cls-meta.xml\0`;
    const from = (baseRef) => metadataDeltaFromDiff(diff, { baseRef, head: 'HEAD', paths: ['force-app/'], cwd: repo.root });

    expect((await from(base)).destructive).toEqual({ ApexClass: ['Legacy'] });
    for (const ref of ['v9.9.9+none', `${base}:sfdx-project.json`, `${base}..HEAD`, '--output=x', `${base} HEAD`]) {
      await expect(from(ref), ref).rejects.toThrow(/git could not list the files of .*Nothing was written/);
    }
    await expect(metadataDeltaFromDiff(`A\0${SRC}/classes/New.cls\0`, { baseRef: base, head: 'v9.9.9+none', paths: ['force-app/'], cwd: repo.root }))
      .rejects.toThrow(/git could not list the files of v9\.9\.9\+none/);
  });
});

describe('types a manifest cannot list', () => {
  const DMO = `${SRC}/d360/dataspace/default/dataspaceMembers/Orders`;

  it('U009: a changed Data Cloud file is reported as a type no manifest can list, not as a file with no type', async () => {
    const base = repo.commit('base');
    await repo.write(`${DMO}.json`, '{}\n');
    await repo.write(`${DMO}.meta.json`, '{"componentType":"DataspaceMember"}\n');
    await writeApexClass(repo, SRC, 'Billing');
    repo.commit('add');

    const result = await delta(base);
    expect(result.unknown).toEqual([]);
    expect(result.unlistable).toEqual([
      { file: `${DMO}.json`, type: 'DataspaceMember' },
      { file: `${DMO}.meta.json`, type: 'DataspaceMember' },
    ]);
    expect(result.additive).toEqual({ ApexClass: ['Billing'] });
  });

  it('U009: a deleted Data Cloud file is reported the same way and is never a destructive member', async () => {
    await repo.write(`${DMO}.json`, '{}\n');
    const base = repo.commit('base');
    await repo.remove(`${DMO}.json`);
    repo.commit('remove');

    const result = await delta(base);
    expect(result.destructive).toEqual({});
    expect(result.unlistable).toEqual([{ file: `${DMO}.json`, type: 'DataspaceMember' }]);
  });
});

describe('a bundle folder left with files that are never deployed', () => {
  const LWC = `${SRC}/lwc/gone`;
  const AURA = `${SRC}/aura/Gone`;
  const RES = `${SRC}/staticresources`;
  const TESTS = `${LWC}/__tests__/gone.test.js`;
  const lwcSource = ['gone.js', 'gone.html', 'gone.js-meta.xml'].map((f) => `${LWC}/${f}`);
  const auraSource = ['Gone.cmp', 'GoneController.js', 'Gone.cmp-meta.xml'].map((f) => `${AURA}/${f}`);
  const resourceSource = [`${RES}/gone.resource-meta.xml`, `${RES}/gone/js/gone.js`];

  /** Commits `files`, then deletes `drop` from them; returns the delta of the deletion. */
  async function deltaOfDeleting(drop, { files, forceignore }) {
    if (forceignore) await repo.write('.forceignore', `${forceignore}\n`);
    for (const f of files) await repo.write(f, `// ${f}\n`);
    const base = repo.commit('base');
    for (const f of drop) await repo.remove(f);
    repo.commit('delete');
    return delta(base);
  }

  it('U011: deleting every source file of an LWC and leaving its __tests__ deletes the bundle', async () => {
    const result = await deltaOfDeleting(lwcSource, { files: [...lwcSource, TESTS, `${LWC}/__tests__/data/rows.json`] });

    expect(result.destructive).toEqual({ LightningComponentBundle: ['gone'] });
    expect(result.additive).toEqual({});
    expect(result.unknown).toEqual([]);
  });

  it('U011: renaming an LWC and leaving the old __tests__ behind adds the new name and deletes the old one', async () => {
    for (const f of [...lwcSource, TESTS]) await repo.write(f, `// ${f}, long enough for git to see the rename\n`);
    const base = repo.commit('base');
    await repo.write(`${SRC}/lwc/fresh/.gitkeep`);
    for (const ext of ['js', 'html', 'js-meta.xml']) repo.git('mv', `${LWC}/gone.${ext}`, `${SRC}/lwc/fresh/fresh.${ext}`);
    repo.commit('rename');
    expect(repo.git('diff', '--name-status', base, 'HEAD')).toMatch(/^R\d+\t/m);

    const result = await delta(base);

    expect(result.additive).toEqual({ LightningComponentBundle: ['fresh'] });
    expect(result.destructive).toEqual({ LightningComponentBundle: ['gone'] });
  });

  it('U011: deleting an LWC and leaving a file .forceignore names deletes the bundle', async () => {
    const result = await deltaOfDeleting(lwcSource, { files: [...lwcSource, `${LWC}/README.md`], forceignore: '**/lwc/**/README.md' });

    expect(result.destructive).toEqual({ LightningComponentBundle: ['gone'] });
    expect(result.additive).toEqual({});
  });

  it('U011: deleting an LWC and leaving its metadata file, which .forceignore names, deletes the bundle', async () => {
    const result = await deltaOfDeleting([`${LWC}/gone.js`, `${LWC}/gone.html`], { files: lwcSource, forceignore: '**/gone.js-meta.xml' });

    expect(result.destructive).toEqual({ LightningComponentBundle: ['gone'] });
    expect(result.additive).toEqual({});
  });

  it('U011: an Aura bundle left with only __tests__ or an ignored file is deleted', async () => {
    for (const kept of [`${AURA}/__tests__/Gone.test.js`, `${AURA}/notes.md`]) {
      const result = await deltaOfDeleting(auraSource, { files: [...auraSource, kept], forceignore: '**/aura/**/*.md' });

      expect(result.destructive, kept).toEqual({ AuraDefinitionBundle: ['Gone'] });
      expect(result.additive, kept).toEqual({});
      await repo.remove(kept);
    }
  });

  it('U011: a static resource folder left with only __tests__ or an ignored file is deleted', async () => {
    for (const kept of [`${RES}/gone/__tests__/gone.test.js`, `${RES}/gone/notes.md`]) {
      const result = await deltaOfDeleting(resourceSource, { files: [...resourceSource, kept], forceignore: '**/staticresources/**/*.md' });

      expect(result.destructive, kept).toEqual({ StaticResource: ['gone'] });
      expect(result.additive, kept).toEqual({});
      await repo.remove(kept);
    }
  });

  it('U011: deleting only the html or only the metadata file of an LWC with __tests__ redeploys the bundle', async () => {
    for (const file of ['gone.html', 'gone.js-meta.xml']) {
      const result = await deltaOfDeleting([`${LWC}/${file}`], { files: [...lwcSource, TESTS] });

      expect(result.additive, file).toEqual({ LightningComponentBundle: ['gone'] });
      expect(result.destructive, file).toEqual({});
    }
  });

  it('U011: a deployable file left in a bundle folder redeploys the bundle, for an LWC, an Aura bundle and a static resource', async () => {
    const kept = [`${LWC}/gone.css`, `${AURA}/Gone.css`, `${RES}/gone/gone.css`];
    const source = [...lwcSource, ...auraSource, ...resourceSource];
    const result = await deltaOfDeleting(source, { files: [...source, ...kept, TESTS] });

    expect(result.additive).toEqual({
      AuraDefinitionBundle: ['Gone'],
      LightningComponentBundle: ['gone'],
      StaticResource: ['gone'],
    });
    expect(result.destructive).toEqual({});
  });

  it('U011: deleting the whole folder, __tests__ included, deletes the bundle', async () => {
    const files = [...lwcSource, TESTS];
    const result = await deltaOfDeleting(files, { files });

    expect(result.destructive).toEqual({ LightningComponentBundle: ['gone'] });
    expect(result.additive).toEqual({});
  });

  it('U011: a class, or a whole LWC, moved below a __tests__ folder of its own is still in the source and not deleted', async () => {
    await writeApexClass(repo, SRC, 'Moved');
    for (const f of lwcSource) await repo.write(f, `// ${f}, long enough for git to see the rename\n`);
    const base = repo.commit('base');
    await repo.write(`${SRC}/classes/__tests__/.gitkeep`);
    await repo.write(`${SRC}/__tests__/lwc/.gitkeep`);
    for (const f of ['Moved.cls', 'Moved.cls-meta.xml']) repo.git('mv', `${SRC}/classes/${f}`, `${SRC}/classes/__tests__/${f}`);
    repo.git('mv', LWC, `${SRC}/__tests__/lwc/gone`);
    repo.commit('move');

    expect((await delta(base)).destructive).toEqual({});
  });

  it('U011: an object whose own file is deleted while a field .forceignore names remains is not deleted', async () => {
    const own = `${SRC}/objects/Invoice__c/Invoice__c.object-meta.xml`;
    const field = `${SRC}/objects/Invoice__c/fields/Total__c.field-meta.xml`;
    const result = await deltaOfDeleting([own], { files: [own, field], forceignore: '**/fields/Total__c.field-meta.xml' });

    expect(result.destructive).toEqual({});
  });
});

describe('a bundle whose name is still at the head ref in a folder that is not deployed', () => {
  const OTHER = 'pkg2/main/default';
  const bundles = {
    LightningComponentBundle: { folder: 'lwc/card', files: ['card.js', 'card.html', 'card.js-meta.xml', '__tests__/card.test.js'] },
    AuraDefinitionBundle: { folder: 'aura/Panel', files: ['Panel.cmp', 'PanelController.js', 'Panel.cmp-meta.xml'] },
  };
  const { folder: LWC, files: LWC_FILES } = bundles.LightningComponentBundle;

  const ignore = (...lines) => repo.write('.forceignore', `${['# ignored', ...lines].join('\n')}\n`);

  async function writeBundle(dir, files) {
    for (const f of files) await repo.write(`${dir}/${f}`, `// ${f}, long enough for git to see the rename when the file moves\n`);
  }

  async function move(from, to) {
    await repo.write(`${path.posix.dirname(to)}/.gitkeep`);
    repo.git('mv', from, to);
  }

  beforeEach(async () => {
    await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true},{"path":"pkg2"}]}\n');
    await repo.write(`${OTHER}/classes/.gitkeep`);
  });

  for (const [type, { folder, files }] of Object.entries(bundles)) {
    it(`U011: ${type}: a move to a package directory .forceignore names deletes nothing, with and without that directory in the diff`, async () => {
      await ignore('pkg2/**');
      await writeBundle(`${SRC}/${folder}`, files);
      const base = repo.commit('base');
      await move(`${SRC}/${folder}`, `${OTHER}/${folder}`);
      repo.commit('move');

      for (const paths of [['force-app/', 'pkg2/'], ['force-app/']]) {
        const result = await computeMetadataDelta({ baseRef: base, paths, cwd: repo.root });
        expect(result.destructive, paths.join(' ')).toEqual({});
        expect(result.additive, paths.join(' ')).toEqual({});
      }
    });

    it(`U011: ${type}: a move to an ignored folder of the same package directory deletes nothing`, async () => {
      await ignore('force-app/parked/**');
      await writeBundle(`${SRC}/${folder}`, files);
      const base = repo.commit('base');
      await move(`${SRC}/${folder}`, `force-app/parked/${folder}`);
      repo.commit('park');

      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.additive).toEqual({});
    });

    it(`U011: ${type}: a move deletes nothing when .forceignore names the new directory in the same range`, async () => {
      await ignore();
      await writeBundle(`${SRC}/${folder}`, files);
      const base = repo.commit('base');
      await move(`${SRC}/${folder}`, `${OTHER}/${folder}`);
      repo.commit('move');
      await ignore('pkg2/**');
      repo.commit('ignore pkg2');

      expect((await delta(base)).destructive).toEqual({});
    });

    it(`U011: ${type}: deleting it in one package directory while an unchanged ignored copy stays in another deletes nothing`, async () => {
      await ignore('pkg2');
      await writeBundle(`${SRC}/${folder}`, files);
      await writeBundle(`${OTHER}/${folder}`, files);
      const base = repo.commit('base');
      await repo.remove(`${SRC}/${folder}`);
      repo.commit('delete one copy');

      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.additive).toEqual({});
    });
  }

  it('U011: a bundle moved to an ignored folder that is not a folder of its type is not deleted', async () => {
    await ignore('force-app/parked/**');
    await writeBundle(`${SRC}/${LWC}`, LWC_FILES);
    const base = repo.commit('base');
    await move(`${SRC}/${LWC}`, 'force-app/parked/card');
    repo.commit('park');

    expect((await delta(base)).destructive).toEqual({});
  });

  it('U011: a move that leaves __tests__ and an ignored file behind deletes nothing: the name is in the ignored directory', async () => {
    await ignore('pkg2/**', '**/*.md');
    await writeBundle(`${SRC}/${LWC}`, [...LWC_FILES, 'notes.md']);
    const base = repo.commit('base');
    await repo.write(`${OTHER}/${LWC}/.gitkeep`);
    for (const f of ['card.js', 'card.html', 'card.js-meta.xml']) repo.git('mv', `${SRC}/${LWC}/${f}`, `${OTHER}/${LWC}/${f}`);
    repo.commit('move');

    expect((await delta(base)).destructive).toEqual({});
  });

  it('U011: a bundle deleted in one package directory while only its __tests__ sit in another is not deleted', async () => {
    await writeBundle(`${SRC}/${LWC}`, LWC_FILES);
    await writeBundle(`${OTHER}/${LWC}`, ['__tests__/card.test.js']);
    const base = repo.commit('base');
    await repo.remove(`${SRC}/${LWC}`);
    repo.commit('delete');

    expect((await delta(base)).destructive).toEqual({});
  });

  it('U011: a UI bundle deleted in one package directory while a copy without its metadata file stays in another is not deleted', async () => {
    const bundle = 'uiBundles/shop';
    await writeBundle(`${SRC}/${bundle}`, ['shop.uibundle-meta.xml', 'ui-bundle.json', 'src/index.html']);
    await writeBundle(`${OTHER}/${bundle}`, ['ui-bundle.json', 'src/index.html']);
    const base = repo.commit('base');
    await repo.remove(`${SRC}/${bundle}`);
    repo.commit('delete');

    expect((await delta(base)).destructive).toEqual({});
  });

  it('U011: a class deleted in one package directory while half of a copy stays in another is not deleted', async () => {
    for (const half of ['Half.cls', 'Half.cls-meta.xml']) {
      await writeApexClass(repo, SRC, 'Half');
      await repo.write(`${OTHER}/classes/${half}`, '// half a class\n');
      const base = repo.commit('base');
      for (const f of ['Half.cls', 'Half.cls-meta.xml']) await repo.remove(`${SRC}/classes/${f}`);
      repo.commit('delete');

      expect((await delta(base)).destructive, half).toEqual({});
      await repo.remove(`${OTHER}/classes/${half}`);
    }
  });

  it('U011: a bot version moved to an ignored package directory that does not hold the bot is not deleted', async () => {
    await ignore('pkg2/**');
    await repo.write(`${SRC}/bots/Con/Con.bot-meta.xml`, META('Bot'));
    await repo.write(`${SRC}/bots/Con/v1.botVersion-meta.xml`, META('BotVersion', '<fullName>v1</fullName>'));
    const base = repo.commit('base');
    await move(`${SRC}/bots/Con/v1.botVersion-meta.xml`, `${OTHER}/bots/Con/v1.botVersion-meta.xml`);
    repo.commit('move');

    expect((await delta(base)).destructive).toEqual({});
  });

  it('U011: a static resource whose metadata file is deleted while its ignored folder is untouched is not deleted', async () => {
    await ignore('**/staticresources/pack/**');
    await repo.write(`${SRC}/staticresources/pack.resource-meta.xml`, META('StaticResource'));
    await repo.write(`${SRC}/staticresources/pack/a.js`, '// a\n');
    const base = repo.commit('base');
    await repo.remove(`${SRC}/staticresources/pack.resource-meta.xml`);
    repo.commit('delete the metadata file');

    expect((await delta(base)).destructive).toEqual({});
  });

  it('U011: a UI bundle left with only its __tests__ is deleted', async () => {
    const bundle = `${SRC}/uiBundles/shop`;
    await writeBundle(bundle, ['shop.uibundle-meta.xml', 'ui-bundle.json', 'src/index.html', 'src/__tests__/index.test.js']);
    const base = repo.commit('base');
    for (const f of ['shop.uibundle-meta.xml', 'ui-bundle.json', 'src/index.html']) await repo.remove(`${bundle}/${f}`);
    repo.commit('delete');

    expect((await delta(base)).destructive).toEqual({ UIBundle: ['shop'] });
  });

  it('U011: a bundle deleted from both package directories, with leftovers in each, is deleted', async () => {
    await ignore('**/*.md');
    for (const dir of [SRC, OTHER]) await writeBundle(`${dir}/${LWC}`, [...LWC_FILES, 'notes.md']);
    const base = repo.commit('base');
    for (const dir of [SRC, OTHER]) for (const f of ['card.js', 'card.html', 'card.js-meta.xml']) await repo.remove(`${dir}/${LWC}/${f}`);
    repo.commit('delete both');

    const result = await computeMetadataDelta({ baseRef: base, paths: ['force-app/', 'pkg2/'], cwd: repo.root });
    expect(result.destructive).toEqual({ LightningComponentBundle: ['card'] });
    expect(result.additive).toEqual({});
  });

  it('U011: a class, an object with its field, a static resource and a label moved to an ignored package directory are not deleted', async () => {
    await ignore('pkg2/**');
    await writeApexClass(repo, SRC, 'Moved');
    await repo.write(`${SRC}/objects/Invoice__c/Invoice__c.object-meta.xml`, META('CustomObject', '<label>Invoice</label>'));
    await repo.write(`${SRC}/objects/Invoice__c/fields/Total__c.field-meta.xml`, META('CustomField', '<fullName>Total__c</fullName>'));
    await repo.write(`${SRC}/staticresources/pack.resource-meta.xml`, META('StaticResource'));
    await repo.write(`${SRC}/staticresources/pack/a.js`, '// a\n');
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello' }));
    const base = repo.commit('base');
    for (const dir of ['classes', 'objects', 'staticresources', 'labels']) {
      for (const f of await fs.readdir(path.join(repo.root, SRC, dir))) await move(`${SRC}/${dir}/${f}`, `${OTHER}/${dir}/${f}`);
    }
    repo.commit('move');

    const result = await delta(base);
    expect(result.destructive).toEqual({});
    expect(result.additive).toEqual({});
  });
});

describe('the safeguard before a member is listed as deleted', () => {
  const ARCHIVED = '**/archive/**';
  const ignore = (...lines) => repo.write('.forceignore', `${['# ignored', ...lines].join('\n')}\n`);
  const names = (list) => list.map((d) => `${d.type}:${d.member}`).sort();
  const reasonOf = (result, name) => result.notDeleted.find((d) => `${d.type}:${d.member}` === name)?.reason;
  const deployed = (result) => Object.entries(result.additive).flatMap(([type, members]) => members.map((m) => `${type}:${m}`));

  async function writeAll(dir, files) {
    for (const f of files) await repo.write(`${dir}/${f}`, `<!-- ${f}: long enough for git to follow the file when it moves -->\n`);
  }

  async function move(from, to) {
    await repo.write(`${path.posix.dirname(to)}/.gitkeep`);
    repo.git('mv', from, to);
  }

  const PARCEL = [
    'Parcel__c.object-meta.xml',
    'fields/P__c.field-meta.xml',
    'listViews/All.listView-meta.xml',
    'validationRules/V.validationRule-meta.xml',
  ];

  it('U011: an object moved to a subfolder of objects/ deletes nothing, and its children keep the name of their object', async () => {
    await writeAll(`${SRC}/objects/Parcel__c`, PARCEL);
    const base = repo.commit('base');
    await move(`${SRC}/objects/Parcel__c`, `${SRC}/objects/billing/Parcel__c`);
    repo.commit('move');

    const result = await delta(base);
    expect(result.destructive).toEqual({});
    expect(result.additive).toEqual({
      CustomObject: ['Parcel__c'],
      CustomField: ['Parcel__c.P__c'],
      ListView: ['Parcel__c.All'],
      ValidationRule: ['Parcel__c.V'],
    });
    expect(result.notDeleted).toEqual([]);
  });

  it('U011: a field the library reads as a field of two objects, because they share a subfolder of objects/, is not deleted from the other', async () => {
    await writeAll(`${SRC}/objects/billing/Parcel__c`, ['Parcel__c.object-meta.xml', 'fields/Size__c.field-meta.xml']);
    await writeAll(`${SRC}/objects/billing/Crate__c`, ['Crate__c.object-meta.xml', 'fields/Size__c.field-meta.xml']);
    const base = repo.commit('base');
    await repo.remove(`${SRC}/objects/billing/Parcel__c/fields/Size__c.field-meta.xml`);
    repo.commit('delete the field of one object');

    const result = await delta(base);
    expect(result.destructive).toEqual({});
    expect(names(result.notDeleted)).toEqual(['CustomField:Parcel__c.Size__c']);
    expect(reasonOf(result, 'CustomField:Parcel__c.Size__c')).toBe(
      `still in the source at ${SRC}/objects/billing/Crate__c/fields/Size__c.field-meta.xml`,
    );
  });

  it('U011: a field of an object now kept outside objects/, where the library cannot tell which fields are its own, is not deleted', async () => {
    await ignore('force-app/parked/**');
    await writeAll(`${SRC}/objects/Parcel__c`, ['Parcel__c.object-meta.xml', 'fields/Size__c.field-meta.xml']);
    await writeAll(`${SRC}/classes`, ['Beside.cls', 'Beside.cls-meta.xml', 'Gone.cls', 'Gone.cls-meta.xml']);
    const base = repo.commit('base');
    await move(`${SRC}/objects/Parcel__c/Parcel__c.object-meta.xml`, 'force-app/parked/Parcel__c/Parcel__c.object-meta.xml');
    await move(`${SRC}/objects/Parcel__c/fields/Size__c.field-meta.xml`, 'force-app/parked/loose/Size__c.field-meta.xml');
    await repo.remove(`${SRC}/classes/Gone.cls`);
    await repo.remove(`${SRC}/classes/Gone.cls-meta.xml`);
    repo.commit('park the object, delete a class');

    const result = await delta(base);
    expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
    expect(names(result.notDeleted)).toEqual(['CustomField:Parcel__c.Size__c', 'CustomObject:Parcel__c']);
    expect(result.notDeleted[0].code).toBe('name-undecided');
    expect(result.notDeleted[0].reason).toBe(
      'its name cannot be decided: the Salesforce library cannot tell which components belong to CustomObject Parcel__c at ' +
        'force-app/parked/Parcel__c/Parcel__c.object-meta.xml (it reads everything under force-app as part of it)',
    );
  });

  const shelved = {
    LightningComponentBundle: { from: 'lwc/card', files: ['card.js', 'card.html', 'card.js-meta.xml'], member: 'card' },
    AuraDefinitionBundle: { from: 'aura/Panel', files: ['Panel.cmp', 'PanelController.js', 'Panel.cmp-meta.xml'], member: 'Panel' },
    Report: { from: 'reports/Sales', files: ['Pipe.report-meta.xml'], member: 'Sales/Pipe' },
    Document: { from: 'documents/Logos', files: ['logo.png', 'logo.png-meta.xml'], member: 'Logos/logo' },
    EmailTemplate: { from: 'email/Support', files: ['W.email', 'W.email-meta.xml'], member: 'Support/W' },
    CustomObject: { from: 'objects/Parcel__c', files: PARCEL, member: 'Parcel__c' },
  };

  for (const [type, { from, files, member }] of Object.entries(shelved)) {
    const to = `${path.posix.dirname(from)}/archive/${path.posix.basename(from)}`;

    it(`U011: ${type}: a move to an ignored folder below its type folder deletes nothing and says why`, async () => {
      await ignore(ARCHIVED);
      await writeAll(`${SRC}/${from}`, files);
      const base = repo.commit('base');
      await move(`${SRC}/${from}`, `${SRC}/${to}`);
      repo.commit('shelve');

      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect(result.additive).toEqual({});
      expect(names(result.notDeleted)).toContain(`${type}:${member}`);
      expect(reasonOf(result, `${type}:${member}`)).toContain(`${SRC}/${to}`);
    });

    it(`U011: ${type}: the same move without .forceignore deletes nothing either`, async () => {
      await writeAll(`${SRC}/${from}`, files);
      const base = repo.commit('base');
      await move(`${SRC}/${from}`, `${SRC}/${to}`);
      repo.commit('shelve');

      const result = await delta(base);
      expect(result.destructive).toEqual({});
      expect([...names(result.notDeleted), ...deployed(result)]).toContain(`${type}:${member}`);
    });
  }

  it('U011: a static resource moved with its metadata file to an ignored folder below staticresources/ is not deleted', async () => {
    await ignore(ARCHIVED);
    await repo.write(`${SRC}/staticresources/pack.resource-meta.xml`, META('StaticResource'));
    await repo.write(`${SRC}/staticresources/pack/a.js`, '// a file of the resource, long enough to follow\n');
    const base = repo.commit('base');
    await move(`${SRC}/staticresources/pack`, `${SRC}/staticresources/archive/pack`);
    await move(`${SRC}/staticresources/pack.resource-meta.xml`, `${SRC}/staticresources/archive/pack.resource-meta.xml`);
    repo.commit('shelve');

    const result = await delta(base);
    expect(result.destructive).toEqual({});
    expect(names(result.notDeleted)).toEqual(['StaticResource:pack']);
  });

  const besideEmptied = {
    LightningComponentBundle: { dir: 'lwc', moved: 'tile', removed: 'card', files: (n) => [`${n}.js`, `${n}.html`, `${n}.js-meta.xml`] },
    AuraDefinitionBundle: { dir: 'aura', moved: 'Panel', removed: 'Card', files: (n) => [`${n}.cmp`, `${n}Controller.js`, `${n}.cmp-meta.xml`] },
  };

  for (const [type, { dir, moved, removed, files }] of Object.entries(besideEmptied)) {
    it(`U011: ${type}: moved to an ignored folder whose other files the same change removes, it is not deleted and says why; the bundle of the emptied folder is`, async () => {
      const [from, archive] = [`${SRC}/${dir}/${moved}`, `${SRC}/${dir}/archive`];
      await ignore(`**/archive/${moved}/**`);
      await writeAll(from, files(moved));
      await writeAll(`${archive}/${removed}`, files(removed));
      await writeAll(`${SRC}/${dir}/keep`, files('keep'));
      const base = repo.commit('base');
      repo.git('mv', from, `${archive}/${moved}`);
      repo.commit('only the move');

      const moveOnly = await delta(base);
      expect(moveOnly.destructive).toEqual({});
      expect(names(moveOnly.notDeleted)).toEqual([`${type}:${moved}`]);

      await repo.remove(`${archive}/${removed}`);
      repo.commit('and the rest of the folder removed');

      const result = await delta(base);
      expect(result.destructive).toEqual({ [type]: ['archive'] });
      expect(result.additive).toEqual({});
      expect(names(result.notDeleted)).toEqual([`${type}:${moved}`]);
      expect(result.notDeleted[0].path).toMatch(new RegExp(`^${archive}/${moved}/`));
      expect(result.notDeleted[0].reason).toContain(`${archive}/${moved}/`);
    });
  }

  it('U011: fields moved to a folder the library names them after are not deleted: the name cannot be decided', async () => {
    await writeAll(`${SRC}/objects/Account`, ['fields/Tier__c.field-meta.xml', 'fields/Total__c.field-meta.xml']);
    const base = repo.commit('base');
    await move(`${SRC}/objects/Account`, `${SRC}/objects/standard/Account`);
    repo.commit('move');

    const result = await delta(base);
    expect(result.destructive).toEqual({});
    expect(names(result.notDeleted)).toEqual(['CustomField:Account.Tier__c', 'CustomField:Account.Total__c']);
    expect(reasonOf(result, 'CustomField:Account.Tier__c')).toMatch(
      /name cannot be decided.*objects\/standard\/Account\/fields\/Tier__c\.field-meta\.xml.*CustomField:standard\.Tier__c/,
    );
  });

  it('U011: a whole bot moved to a folder that is no type folder is not deleted, ignored or not', async () => {
    await writeApexClass(repo, SRC, 'Beside');
    for (const rule of [null, 'force-app/parked/**']) {
      if (rule) await ignore(rule);
      await repo.write(`${SRC}/bots/Astro/Astro.bot-meta.xml`, META('Bot', '<label>Astro, the bot of this test</label>'));
      await repo.write(`${SRC}/bots/Astro/v1.botVersion-meta.xml`, META('BotVersion', '<fullName>v1</fullName><!-- version one -->'));
      const base = repo.commit('base');
      await move(`${SRC}/bots/Astro`, 'force-app/parked/Astro');
      repo.commit('park');

      const result = await delta(base);
      expect(result.destructive, String(rule)).toEqual({});
      expect(names(result.notDeleted), String(rule)).toEqual(rule ? ['Bot:Astro', 'BotVersion:Astro.v1'] : ['BotVersion:Astro.v1']);
      if (!rule) expect(deployed(result)).toContain('Bot:Astro');
      repo.git('mv', 'force-app/parked/Astro', `${SRC}/bots/Astro`);
      repo.commit('back');
    }
  });

  it('U011: a rename that only drops the namespace of the project deletes nothing; without that namespace the old names are deleted', async () => {
    const project = (namespace) =>
      repo.write('sfdx-project.json', `${JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], namespace })}\n`);
    await project('acme');
    await writeApexClass(repo, SRC, 'acme__Util', 'public class Util { /* long enough for git to follow the rename */ }');
    await writeAll(`${SRC}/objects/acme__Parcel__c`, ['acme__Parcel__c.object-meta.xml', 'fields/acme__P__c.field-meta.xml']);
    await writeAll(`${SRC}/layouts`, ['acme__Parcel__c-acme__Main.layout-meta.xml']);
    const base = repo.commit('base');
    repo.git('mv', `${SRC}/classes/acme__Util.cls`, `${SRC}/classes/Util.cls`);
    repo.git('mv', `${SRC}/classes/acme__Util.cls-meta.xml`, `${SRC}/classes/Util.cls-meta.xml`);
    repo.git('mv', `${SRC}/objects/acme__Parcel__c`, `${SRC}/objects/Parcel__c`);
    repo.git('mv', `${SRC}/objects/Parcel__c/acme__Parcel__c.object-meta.xml`, `${SRC}/objects/Parcel__c/Parcel__c.object-meta.xml`);
    repo.git('mv', `${SRC}/objects/Parcel__c/fields/acme__P__c.field-meta.xml`, `${SRC}/objects/Parcel__c/fields/P__c.field-meta.xml`);
    repo.git('mv', `${SRC}/layouts/acme__Parcel__c-acme__Main.layout-meta.xml`, `${SRC}/layouts/Parcel__c-Main.layout-meta.xml`);
    repo.commit('drop the prefix');

    const withNamespace = await delta(base);
    expect(withNamespace.destructive).toEqual({});
    expect(names(withNamespace.notDeleted)).toEqual([
      'ApexClass:acme__Util',
      'CustomField:acme__Parcel__c.acme__P__c',
      'CustomObject:acme__Parcel__c',
      'Layout:acme__Parcel__c-acme__Main',
    ]);
    expect(reasonOf(withNamespace, 'ApexClass:acme__Util')).toBe('deployed by this change as ApexClass:Util');

    await project('other');
    repo.commit('another namespace');
    expect((await delta(base)).destructive).toEqual({
      ApexClass: ['acme__Util'],
      CustomField: ['acme__Parcel__c.acme__P__c'],
      CustomObject: ['acme__Parcel__c'],
      Layout: ['acme__Parcel__c-acme__Main'],
    });
  });

  it('U011: a file the library cannot read holds back the member whose file it is, with the reason; another deletion is still listed', async () => {
    await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true},{"path":"pkg2"}]}\n');
    await writeApexClass(repo, SRC, 'Half');
    await writeApexClass(repo, SRC, 'Gone');
    await repo.write('pkg2/main/default/classes/Half.cls-meta.xml', META('ApexClass'));
    const base = repo.commit('base');
    for (const name of ['Half', 'Gone']) {
      await repo.remove(`${SRC}/classes/${name}.cls`);
      await repo.remove(`${SRC}/classes/${name}.cls-meta.xml`);
    }
    repo.commit('delete');

    const result = await delta(base);
    expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
    expect(names(result.notDeleted)).toEqual(['ApexClass:Half']);
    expect(reasonOf(result, 'ApexClass:Half')).toMatch(
      /name cannot be decided: pkg2\/main\/default\/classes\/Half\.cls-meta\.xml .*cannot place it/,
    );
  });

  it('U011: a file elsewhere with the path of a removed bundle file holds the bundle back and names that file', async () => {
    const mock = 'force-app/test/jest-mocks/c/card/card.js';
    await writeAll(`${SRC}/lwc/card`, ['card.js', 'card.html', 'card.js-meta.xml']);
    await repo.write(mock, '// a mock\n');
    const base = repo.commit('base');
    await repo.remove(`${SRC}/lwc/card`);
    repo.commit('delete');

    const result = await delta(base);
    expect(result.destructive).toEqual({});
    expect(result.notDeleted).toEqual([
      expect.objectContaining({ type: 'LightningComponentBundle', member: 'card', code: 'name-undecided', path: mock }),
    ]);
  });

  it('U011: a plain deletion is listed and nothing is held back; a member held back says where it still is', async () => {
    await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true},{"path":"pkg2"}]}\n');
    await ignore('pkg2/**');
    await writeApexClass(repo, SRC, 'Gone');
    await writeApexClass(repo, SRC, 'Kept');
    await writeApexClass(repo, 'pkg2/main/default', 'Kept');
    await writeAll(`${SRC}/objects/Parcel__c`, PARCEL);
    await writeAll(`${SRC}/lwc/card`, ['card.js', 'card.html', 'card.js-meta.xml', '__tests__/card.test.js']);
    const base = repo.commit('base');
    for (const name of ['Gone', 'Kept']) {
      await repo.remove(`${SRC}/classes/${name}.cls`);
      await repo.remove(`${SRC}/classes/${name}.cls-meta.xml`);
    }
    await repo.remove(`${SRC}/objects/Parcel__c/fields/P__c.field-meta.xml`);
    for (const f of ['card.js', 'card.html', 'card.js-meta.xml']) await repo.remove(`${SRC}/lwc/card/${f}`);
    repo.commit('delete');

    const result = await delta(base);
    expect(result.destructive).toEqual({
      ApexClass: ['Gone'],
      CustomField: ['Parcel__c.P__c'],
      LightningComponentBundle: ['card'],
    });
    expect(result.notDeleted).toEqual([
      {
        type: 'ApexClass',
        member: 'Kept',
        code: 'in-source-not-deployed',
        path: 'pkg2/main/default/classes/Kept.cls-meta.xml',
        reason: 'still in the source at pkg2/main/default/classes/Kept.cls-meta.xml, which is not deployed (.forceignore or __tests__)',
      },
    ]);
  });

  it('U011: a case-only rename and a parent held by its child are reported with their reasons', async () => {
    await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true},{"path":"pkg2"}]}\n');
    await writeApexClass(repo, SRC, 'billing', 'public class Billing { /* long enough for git to follow the rename */ }');
    await writeAll(`${SRC}/objects/Parcel__c`, ['Parcel__c.object-meta.xml']);
    await writeAll('pkg2/main/default/objects/Parcel__c', ['fields/P__c.field-meta.xml']);
    const base = repo.commit('base');
    repo.git('mv', `${SRC}/classes/billing.cls`, `${SRC}/classes/Billing.cls`);
    repo.git('mv', `${SRC}/classes/billing.cls-meta.xml`, `${SRC}/classes/Billing.cls-meta.xml`);
    await repo.remove(`${SRC}/objects/Parcel__c/Parcel__c.object-meta.xml`);
    repo.commit('change');

    const result = await delta(base);
    expect(result.destructive).toEqual({});
    expect(result.notDeleted.map((d) => `${d.type}:${d.member} ${d.code}: ${d.reason}`).sort()).toEqual([
      'ApexClass:billing deployed-as: deployed by this change as ApexClass:Billing',
      'CustomObject:Parcel__c child-in-source: its CustomField Parcel__c.P__c is still in the source at pkg2/main/default/objects/Parcel__c/fields/P__c.field-meta.xml',
    ]);
  });
});

describe('a labels file that is renamed, copied or named by .forceignore', () => {
  const OTHER = `${SRC}/labels/Other.labels-meta.xml`;
  const PARKED = `${SRC}/labels/old.txt`;
  const ARCHIVE = `${SRC}/archive/CustomLabels.labels-meta.xml`;
  const FOUR = { Greeting: 'Hello', Farewell: 'Bye', Thanks: 'Thank you', Stale: 'Old' };
  const THREE = { Greeting: 'Hello', Farewell: 'Bye', Thanks: 'Thank you' };
  const UNREADABLE =
    '<?xml version="1.0" encoding="UTF-8"?>\n<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">\n<labels><fullName>Named</fullName></labels>\n<labels><value>nameless</value></labels>\n</CustomLabels>\n';

  const ignore = (...lines) => repo.write('.forceignore', `${['# ignored', ...lines].join('\n')}\n`);
  const names = (list) => list.map((d) => `${d.type}:${d.member}`).sort();
  const expectRename = (base) => expect(repo.git('diff', '--name-status', base, 'HEAD')).toMatch(/^R\d+\t/m);

  it('U011: a labels file renamed to a name that is no labels file deletes its labels one by one, never the whole CustomLabels member', async () => {
    await ignore('**/*.txt');
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello', Farewell: 'Bye' }));
    const base = repo.commit('base');
    repo.git('mv', LABELS, PARKED);
    repo.commit('park the labels');
    expectRename(base);

    const result = await delta(base);
    expect(result.destructive).toEqual({ CustomLabel: ['Farewell', 'Greeting'] });
    expect(result.additive).toEqual({});
    expect(result.notDeleted).toEqual([]);
  });

  it('U011: of a labels file renamed to a name that is no labels file, a label still in another labels file is not deleted', async () => {
    await ignore('**/*.txt');
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello', Farewell: 'Bye' }));
    await repo.write(OTHER, customLabelsXml({ greeting: 'Hello', Unrelated: 'x' }));
    const base = repo.commit('base');
    repo.git('mv', LABELS, PARKED);
    repo.commit('park the labels');
    expectRename(base);

    const result = await delta(base);
    expect(result.destructive).toEqual({ CustomLabel: ['Farewell'] });
    expect(result.notDeleted).toEqual([
      { type: 'CustomLabel', member: 'Greeting', code: 'in-source', reason: `still in ${OTHER}`, path: OTHER },
    ]);
  });

  it('U011: a labels file that cannot be read and is renamed to a name that is no labels file fails like a deleted one', async () => {
    await ignore('**/*.txt');
    await repo.write(LABELS, UNREADABLE);
    const base = repo.commit('base');
    repo.git('mv', LABELS, PARKED);
    repo.commit('park the labels');
    expectRename(base);

    await expect(delta(base)).rejects.toThrow(
      /CustomLabels\.labels-meta\.xml was renamed to .*old\.txt.*, and the members it held .* cannot be read\. Nothing was written/,
    );
  });

  it('U011: a labels file renamed to .bak, which .forceignore names, still holds its labels: they are reported, and the whole CustomLabels member is not named', async () => {
    await ignore('**/*.bak');
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello' }));
    await repo.write(OTHER, customLabelsXml({ Unrelated: 'x' }));
    const base = repo.commit('base');
    repo.git('mv', LABELS, `${LABELS}.bak`);
    await repo.remove(OTHER);
    repo.commit('park one labels file, delete the other');
    expectRename(base);

    const result = await delta(base);
    expect(result.destructive).toEqual({ CustomLabel: ['Unrelated'] });
    expect(result.additive).toEqual({});
    expect(result.notDeleted).toEqual([
      { type: 'CustomLabel', member: 'Greeting', code: 'in-source', reason: `still in ${LABELS}.bak`, path: `${LABELS}.bak` },
    ]);
  });

  it('U011: a labels file renamed to .bak, which the Salesforce library still deploys as a labels file, deletes only the label that left it', async () => {
    await repo.write(LABELS, customLabelsXml(FOUR));
    const base = repo.commit('base');
    repo.git('mv', LABELS, `${LABELS}.bak`);
    await repo.write(`${LABELS}.bak`, customLabelsXml(THREE));
    repo.commit('rename, drop one label');
    expectRename(base);

    const result = await delta(base);
    expect(result.destructive).toEqual({ CustomLabel: ['Stale'] });
    expect(result.additive).toEqual({});
    expect(result.notDeleted).toEqual([]);
  });

  it('U011: a file .forceignore names that is renamed into a labels name adds its labels and deletes nothing', async () => {
    await ignore('**/*.txt');
    await repo.write(PARKED, customLabelsXml({ Greeting: 'Hello', Farewell: 'Bye' }));
    const base = repo.commit('base');
    repo.git('mv', PARKED, LABELS);
    repo.commit('bring the labels back');
    expectRename(base);

    const result = await delta(base);
    expect(result.additive).toEqual({ CustomLabel: ['Farewell', 'Greeting'] });
    expect(result.destructive).toEqual({});
    expect(result.notDeleted).toEqual([]);
  });

  it('U011: a labels file moved out of a folder .forceignore names was not deployed from there: every label it holds is added, and one dropped on the way is not deleted', async () => {
    await ignore('**/archive/**');
    await repo.write(ARCHIVE, customLabelsXml(FOUR));
    const base = repo.commit('base');
    await repo.write(`${SRC}/labels/.gitkeep`);
    repo.git('mv', ARCHIVE, LABELS);
    await repo.write(LABELS, customLabelsXml(THREE));
    repo.commit('restore, drop one label');
    expectRename(base);

    const result = await delta(base);
    expect(result.additive).toEqual({ CustomLabel: ['Farewell', 'Greeting', 'Thanks'] });
    expect(result.destructive).toEqual({});
    expect(result.notDeleted).toEqual([]);
  });

  it('U011: a labels file moved into a folder .forceignore names leaves the deployable source: a label dropped on the way is deleted, the ones the ignored file still holds are reported', async () => {
    await ignore('**/archive/**');
    await repo.write(LABELS, customLabelsXml(FOUR));
    const base = repo.commit('base');
    await repo.write(`${SRC}/archive/.gitkeep`);
    repo.git('mv', LABELS, ARCHIVE);
    await repo.write(ARCHIVE, customLabelsXml(THREE));
    repo.commit('archive, drop one label');
    expectRename(base);

    const result = await delta(base);
    expect(result.destructive).toEqual({ CustomLabel: ['Stale'] });
    expect(result.additive).toEqual({});
    expect(names(result.notDeleted)).toEqual(['CustomLabel:Farewell', 'CustomLabel:Greeting', 'CustomLabel:Thanks']);
    expect(result.notDeleted.map((d) => `${d.code} ${d.path}`)).toEqual(Array(3).fill(`in-source ${ARCHIVE}`));
  });

  it('U011: a copy of a labels file adds the labels of the copy and deletes nothing, whichever of the two paths is a labels file', async () => {
    const EXTRA = `${SRC}/labels/Extra.labels-meta.xml`;
    const COPY = `${SRC}/labels/copy.txt`;
    const SEED = `${SRC}/labels/seed.txt`;
    const FROM_SEED = `${SRC}/labels/Seeded.labels-meta.xml`;
    await ignore('**/*.txt');
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello', Farewell: 'Bye' }));
    await repo.write(SEED, customLabelsXml({ Seeded: 'One', Sown: 'Two', Planted: 'Three' }));
    const base = repo.commit('base');
    for (const [from, to] of [[LABELS, EXTRA], [LABELS, COPY], [SEED, FROM_SEED]]) {
      await fs.copy(path.join(repo.root, from), path.join(repo.root, to));
    }
    repo.commit('copies');

    const diff = repo.git('diff', '--name-status', '-z', '--find-copies-harder', base, 'HEAD', '--', 'force-app/');
    const copies = [...diff.matchAll(/C\d+\0([^\0]+)\0([^\0]+)/g)].map((m) => `${m[1]} -> ${m[2]}`).sort();
    expect(copies).toEqual([`${LABELS} -> ${EXTRA}`, `${LABELS} -> ${COPY}`, `${SEED} -> ${FROM_SEED}`].sort());

    const result = await metadataDeltaFromDiff(diff, { baseRef: base, head: 'HEAD', paths: ['force-app/'], cwd: repo.root });
    expect(result.additive).toEqual({ CustomLabel: ['Farewell', 'Greeting', 'Planted', 'Seeded', 'Sown'] });
    expect(result.destructive).toEqual({});
    expect(result.notDeleted).toEqual([]);
    expect(result.ignored).toEqual([COPY]);
  });

  it('U011: a deleted labels file .forceignore names contributes nothing and stops nothing, although its labels cannot be read', async () => {
    const OLD = `${SRC}/archive/Old.labels-meta.xml`;
    await ignore('**/archive/**');
    await repo.write(OLD, '<CustomLabels><labels><broken\n');
    await writeApexClass(repo, SRC, 'Billing');
    const base = repo.commit('base');
    await repo.remove(OLD);
    await repo.write(`${SRC}/classes/Billing.cls`, 'public class Billing { }\n');
    repo.commit('clean the archive, change a class');

    const result = await delta(base);
    expect(result.additive).toEqual({ ApexClass: ['Billing'] });
    expect(result.destructive).toEqual({});
    expect(result.notDeleted).toEqual([]);
    expect(result.ignored).toEqual([OLD]);
  });

  it('U011: a labels file .forceignore names that cannot be read at the head ref still stops the deletion of a label, for a deleted and for a renamed labels file', async () => {
    const OLD = `${SRC}/archive/Old.labels-meta.xml`;
    await ignore('**/archive/**', '**/*.bak');
    await repo.write(OLD, '<CustomLabels><labels><broken\n');
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello', Farewell: 'Bye' }));
    const base = repo.commit('base');
    const unreadable = /The members .*archive\/Old\.labels-meta\.xml holds at HEAD cannot be read\. Nothing was written/;

    await repo.remove(LABELS);
    repo.commit('delete the labels');
    await expect(delta(base)).rejects.toThrow(unreadable);

    repo.git('reset', '-q', '--hard', base);
    repo.git('mv', LABELS, `${LABELS}.bak`);
    repo.commit('park the labels');
    expectRename(base);
    await expect(delta(base)).rejects.toThrow(unreadable);
  });
});

describe('what the source outside the package directories still protects', () => {
  const D = 'main/default';
  const project = (...dirs) =>
    repo.write('sfdx-project.json', `${JSON.stringify({ packageDirectories: dirs.map((p, i) => ({ path: p, default: i === 0 })) })}\n`);
  const scoped = (base, ...dirs) =>
    computeMetadataDelta({ baseRef: base, paths: dirs.map((dir) => `${dir}/`), cwd: repo.root });
  const dropClass = async (dir, name) => {
    await repo.remove(`${dir}/classes/${name}.cls`);
    await repo.remove(`${dir}/classes/${name}.cls-meta.xml`);
  };
  const moveClass = (from, to, name) => {
    for (const file of [`${name}.cls`, `${name}.cls-meta.xml`]) repo.git('mv', `${from}/classes/${file}`, `${to}/classes/${file}`);
  };
  const stillAt = (name, dir) => ({
    type: 'ApexClass',
    member: name,
    code: 'in-source',
    reason: `still in the source at ${dir}/classes/${name}.cls-meta.xml`,
    path: `${dir}/classes/${name}.cls-meta.xml`,
  });

  it('I153: a class deleted from a package directory and still in a sibling folder that is no package is not deleted', async () => {
    await project('packages/a', 'packages/b');
    await writeApexClass(repo, `packages/a/${D}`, 'Dup');
    await writeApexClass(repo, `packages/a/${D}`, 'Gone');
    await writeApexClass(repo, `packages/not-a-package/${D}`, 'Dup');
    const base = repo.commit('base');
    await dropClass(`packages/a/${D}`, 'Dup');
    await dropClass(`packages/a/${D}`, 'Gone');
    repo.commit('delete');

    const result = await scoped(base, 'packages/a', 'packages/b');
    expect(result.additive).toEqual({});
    expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
    expect(result.notDeleted).toEqual([stillAt('Dup', `packages/not-a-package/${D}`)]);
  });

  it('I153: a class moved from a package directory to a sibling folder that is no package is not deployed, not deleted, and named', async () => {
    await project('packages/a', 'packages/b');
    await writeApexClass(repo, `packages/b/${D}`, 'Moved');
    await writeApexClass(repo, `packages/not-a-package/${D}`, 'Stray');
    const base = repo.commit('base');
    moveClass(`packages/b/${D}`, `packages/not-a-package/${D}`, 'Moved');
    repo.commit('move out');

    const result = await scoped(base, 'packages/a', 'packages/b');
    expect(result.additive).toEqual({});
    expect(result.destructive).toEqual({});
    expect(result.notDeleted).toEqual([stillAt('Moved', `packages/not-a-package/${D}`)]);
  });

  it('I153: a class deleted from force-app/main/default, or moved out of it, and now in force-app/other is not deleted', async () => {
    await project('force-app/main/default');
    await writeApexClass(repo, SRC, 'Dup');
    await writeApexClass(repo, SRC, 'Moved');
    await writeApexClass(repo, SRC, 'Gone');
    await writeApexClass(repo, 'force-app/other', 'Dup');
    const base = repo.commit('base');
    await dropClass(SRC, 'Dup');
    await dropClass(SRC, 'Gone');
    moveClass(SRC, 'force-app/other', 'Moved');
    repo.commit('delete and move out');

    const result = await scoped(base, SRC);
    expect(result.additive).toEqual({});
    expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
    expect(result.notDeleted).toEqual([stillAt('Dup', 'force-app/other'), stillAt('Moved', 'force-app/other')]);
  });

  it('I153: a label removed from the labels file of a package and still in one beside the package is not deleted', async () => {
    const OTHER = 'force-app/other/labels/CustomLabels.labels-meta.xml';
    await project('force-app/main/default');
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello', Shared: 'One', Stale: 'Old' }));
    await repo.write(OTHER, customLabelsXml({ Shared: 'One' }));
    const base = repo.commit('base');
    await repo.write(LABELS, customLabelsXml({ Greeting: 'Hello' }));
    repo.commit('drop two labels');

    const result = await scoped(base, SRC);
    expect(result.additive).toEqual({});
    expect(result.destructive).toEqual({ CustomLabel: ['Stale'] });
    expect(result.notDeleted).toEqual([
      { type: 'CustomLabel', member: 'Shared', code: 'in-source', reason: `still in ${OTHER}`, path: OTHER },
    ]);
  });

  it('I153: a class still in a top folder outside every package directory does not keep its deletion back', async () => {
    await project('force-app', 'pkg2');
    await writeApexClass(repo, SRC, 'First');
    await writeApexClass(repo, `pkg2/${D}`, 'Second');
    await writeApexClass(repo, `pkg2/${D}`, 'Moved');
    await writeApexClass(repo, 'unpackaged', 'First');
    await writeApexClass(repo, 'unpackaged', 'Second');
    const base = repo.commit('base');
    await dropClass(SRC, 'First');
    await dropClass(`pkg2/${D}`, 'Second');
    moveClass(`pkg2/${D}`, 'unpackaged', 'Moved');
    repo.commit('delete and move out');

    const result = await scoped(base, 'force-app', 'pkg2');
    expect(result.additive).toEqual({});
    expect(result.destructive).toEqual({ ApexClass: ['First', 'Moved', 'Second'] });
    expect(result.notDeleted).toEqual([]);
  });
});
