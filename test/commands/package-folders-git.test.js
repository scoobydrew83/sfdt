import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';
import path from 'path';
import fs from 'fs-extra';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/output.js', () => ({
  print: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), header: vi.fn(), step: vi.fn() },
}));
vi.mock('../../src/lib/ai.js', async (original) => ({
  ...(await original()),
  isAiAvailable: vi.fn(),
  aiUnavailableMessage: vi.fn().mockReturnValue('AI provider not available'),
  runAiPrompt: vi.fn(),
}));

import { loadConfig } from '../../src/lib/config.js';
import { print } from '../../src/lib/output.js';
import { isAiAvailable, runAiPrompt } from '../../src/lib/ai.js';
import { registerManifestCommand } from '../../src/commands/manifest.js';
import { registerPrDescriptionCommand } from '../../src/commands/prDescription.js';
import { registerReviewCommand } from '../../src/commands/review.js';
import { prepareSmartDeploy } from '../../src/lib/smart-deploy.js';
import { generateManifest } from '../../src/lib/manifest-generator.js';
import { createGitRepo, writeApexClass, customLabelsXml } from '../helpers/git-repo.js';

const packageXml = (type, members) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n    <types>\n` +
  members.map((m) => `        <members>${m}</members>\n`).join('') +
  `        <name>${type}</name>\n    </types>\n    <version>68.0</version>\n</Package>\n`;

let repo;
let project;
let config;
let base;

const inProject = (rel) => (project ? `${project}/${rel}` : rel);
const projectRoot = () => (project ? path.join(repo.root, project) : repo.root);
const read = (rel) => fs.readFile(path.join(projectRoot(), rel), 'utf-8');
const exists = (rel) => fs.pathExists(path.join(projectRoot(), rel));
const addClass = (dir, name) => writeApexClass(repo, inProject(`${dir}/main/default`), name);
const removeClass = async (dir, name) => {
  await repo.remove(inProject(`${dir}/main/default/classes/${name}.cls`));
  await repo.remove(inProject(`${dir}/main/default/classes/${name}.cls-meta.xml`));
};
const moveClass = (from, to, name) => {
  for (const file of [`${name}.cls`, `${name}.cls-meta.xml`]) {
    repo.git('mv', inProject(`${from}/main/default/classes/${file}`), inProject(`${to}/main/default/classes/${file}`));
  }
};

async function setUp(packagePaths, { projectDir = '', ai = false } = {}) {
  project = projectDir;
  await repo.write(
    inProject('sfdx-project.json'),
    `${JSON.stringify({ packageDirectories: packagePaths.map((p, i) => ({ path: p, default: i === 0 })) })}\n`,
  );
  const root = projectRoot();
  const posix = (p) => p.split('\\').join('/');
  config = {
    _projectRoot: root,
    _configDir: path.join(root, '.sfdt'),
    defaultOrg: 'dev',
    defaultSourcePath: `${packagePaths[0]}/main/default`,
    sourceApiVersion: '68.0',
    manifestDir: 'manifest/release',
    features: { ai },
    packageDirectories: packagePaths.map((p, i) => ({
      path: p,
      default: i === 0,
      absolutePath: path.join(root, posix(p)),
      name: p.split('/').at(-1),
    })),
  };
  loadConfig.mockResolvedValue(config);
}

const run = (register, ...args) => {
  const program = new Command();
  program.exitOverride();
  register(program);
  return program.parseAsync(['node', 'sfdt', ...args]);
};

const manifest = (...args) =>
  run(registerManifestCommand, 'manifest', '--base', base, '--no-ai-cleanup', '--destructive', 'manifest/destructiveChanges.xml', ...args);

async function smartDeploy() {
  const prep = await prepareSmartDeploy({ base, head: 'HEAD', projectRoot: projectRoot(), config });
  try {
    return {
      ...prep,
      manifest: await fs.readFile(prep.manifestPath, 'utf-8'),
      destructiveManifest: prep.destructivePath ? await fs.readFile(prep.destructivePath, 'utf-8') : null,
    };
  } finally {
    await fs.remove(prep.tmpDir);
  }
}

async function twoPackages(options) {
  await setUp(['force-app', 'pkg2'], options);
  await addClass('force-app', 'Billing');
  await addClass('force-app', 'Moved');
  await addClass('pkg2', 'Ledger');
  await addClass('pkg2', 'Gone');
  base = repo.commit('base');
}

async function changeBothPackages() {
  await addClass('force-app', 'Invoice');
  await addClass('pkg2', 'Journal');
  await repo.write(inProject('pkg2/main/default/classes/Ledger.cls'), 'public class Ledger { Integer total; }\n');
  await removeClass('pkg2', 'Gone');
  moveClass('force-app', 'pkg2', 'Moved');
  repo.commit('change both packages');
}

beforeEach(async () => {
  vi.clearAllMocks();
  process.exitCode = undefined;
  repo = await createGitRepo('sfdt-package-folders-');
});

afterEach(async () => {
  await repo.cleanup();
});

describe('sfdt manifest reads every package directory', () => {
  it('I153: two classes changed in the second package directory are in the manifest', async () => {
    await twoPackages();
    await addClass('pkg2', 'Journal');
    await repo.write('pkg2/main/default/classes/Ledger.cls', 'public class Ledger { Integer total; }\n');
    repo.commit('change pkg2');

    await manifest();

    expect(process.exitCode).toBeUndefined();
    expect(await read('manifest/release/preview-package.xml')).toBe(packageXml('ApexClass', ['Journal', 'Ledger']));
    expect(print.warning).not.toHaveBeenCalledWith('No metadata changes detected between refs.');
  });

  it('I153: an addition in each package, a deletion in the second and a move between them', async () => {
    await twoPackages();
    await changeBothPackages();

    await manifest();

    expect(await read('manifest/release/preview-package.xml')).toBe(
      packageXml('ApexClass', ['Invoice', 'Journal', 'Ledger', 'Moved']),
    );
    expect(await read('manifest/destructiveChanges.xml')).toBe(packageXml('ApexClass', ['Gone']));
    expect(print.info).toHaveBeenCalledWith('Detected 4 additive, 1 destructive components.');
  });

  it('I153: a changed file with no metadata type in the second package directory stops the manifest by name', async () => {
    await twoPackages();
    await addClass('pkg2', 'Journal');
    await repo.write('pkg2/main/default/notes/design.txt', 'not metadata\n');
    repo.commit('stray file');

    await manifest();

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('pkg2/main/default/notes/design.txt'));
    expect(process.exitCode).toBe(1);
    expect(await exists('manifest/release/preview-package.xml')).toBe(false);
  });

  it('I153: a changed file .forceignore names in the second package directory is counted as excluded', async () => {
    await twoPackages();
    await repo.write('.forceignore', '**/notes/**\n');
    await addClass('pkg2', 'Journal');
    await repo.write('pkg2/main/default/notes/design.txt', 'not metadata\n');
    repo.commit('ignored file');

    await manifest();

    expect(await read('manifest/release/preview-package.xml')).toBe(packageXml('ApexClass', ['Journal']));
    expect(print.info).toHaveBeenCalledWith('1 changed file(s) excluded by .forceignore.');
  });

  it('I153: a folder is matched whole: pkg is not pkg2, and a force-app below another folder is no package', async () => {
    await setUp(['force-app', 'pkg']);
    await addClass('force-app', 'Billing');
    await addClass('pkg', 'Ledger');
    base = repo.commit('base');
    await addClass('pkg', 'InPkg');
    await addClass('pkg2', 'InPkgTwo');
    await addClass('x/force-app', 'Nested');
    await addClass('docs/pkg', 'Mentioned');
    repo.commit('change');

    await manifest();

    expect(await read('manifest/release/preview-package.xml')).toBe(packageXml('ApexClass', ['InPkg']));
  });

  it('I153: package directories that share a first folder: a sibling folder that is no package is out of scope', async () => {
    await setUp(['packages/a', 'packages/b']);
    await addClass('packages/a', 'Alpha');
    await addClass('packages/b', 'Beta');
    await addClass('packages/not-a-package', 'Stray');
    base = repo.commit('base');
    await addClass('packages/a', 'AlphaTwo');
    await addClass('packages/b', 'BetaTwo');
    await addClass('packages/not-a-package', 'StrayTwo');
    await repo.write('packages/not-a-package/notes.txt', 'not metadata\n');
    await removeClass('packages/not-a-package', 'Stray');
    repo.commit('change');

    await manifest();

    expect(process.exitCode).toBeUndefined();
    expect(await read('manifest/release/preview-package.xml')).toBe(packageXml('ApexClass', ['AlphaTwo', 'BetaTwo']));
    expect(await exists('manifest/destructiveChanges.xml')).toBe(false);

    const deploy = await smartDeploy();
    expect(deploy.manifest).toBe(packageXml('ApexClass', ['AlphaTwo', 'BetaTwo']));
    expect(deploy.destructiveManifest).toBeNull();
  });

  it('I153: a trailing slash, "./" and Windows separators in the package paths', async () => {
    await setUp(['force-app/', './pkg2', 'packages\\b']);
    await addClass('force-app', 'Billing');
    base = repo.commit('base');
    await addClass('force-app', 'Invoice');
    await addClass('pkg2', 'Journal');
    await addClass('packages/b', 'Beta');
    repo.commit('change');

    await manifest();

    expect(await read('manifest/release/preview-package.xml')).toBe(packageXml('ApexClass', ['Beta', 'Invoice', 'Journal']));
    expect((await smartDeploy()).manifest).toBe(packageXml('ApexClass', ['Beta', 'Invoice', 'Journal']));
  });

  it('I153: a package directory with a space and an accent in its name', async () => {
    await setUp(['force-app', 'mes paquets/facturé']);
    await addClass('force-app', 'Billing');
    await addClass('mes paquets/facturé', 'Gone');
    base = repo.commit('base');
    await addClass('mes paquets/facturé', 'Journal');
    await removeClass('mes paquets/facturé', 'Gone');
    repo.commit('change');

    await manifest();

    expect(await read('manifest/release/preview-package.xml')).toBe(packageXml('ApexClass', ['Journal']));
    expect(await read('manifest/destructiveChanges.xml')).toBe(packageXml('ApexClass', ['Gone']));
  });

  it('I153: a project below the git root: its second package counts, a folder of that name outside it does not', async () => {
    await twoPackages({ projectDir: 'apps/crm' });
    await addClass('pkg2', 'Journal');
    await removeClass('pkg2', 'Gone');
    await writeApexClass(repo, 'pkg2/main/default', 'AtGitRoot');
    await writeApexClass(repo, 'apps/other/pkg2/main/default', 'InSibling');
    repo.commit('change');

    await manifest();

    expect(await read('manifest/release/preview-package.xml')).toBe(packageXml('ApexClass', ['Journal']));
    expect(await read('manifest/destructiveChanges.xml')).toBe(packageXml('ApexClass', ['Gone']));
    const deploy = await smartDeploy();
    expect(deploy.manifest).toBe(packageXml('ApexClass', ['Journal']));
    expect(deploy.destructiveManifest).toBe(packageXml('ApexClass', ['Gone']));
  });

  it('I153: "." as the package path of a project below the git root is the whole project and nothing outside it', async () => {
    await setUp(['.'], { projectDir: 'apps/crm' });
    await repo.write('apps/crm/.forceignore', 'sfdx-project.json\nmanifest/**\n');
    await writeApexClass(repo, 'apps/crm/main/default', 'Billing');
    await writeApexClass(repo, 'apps/crm/main/default', 'Gone');
    base = repo.commit('base');
    await writeApexClass(repo, 'apps/crm/main/default', 'Invoice');
    await writeApexClass(repo, 'apps/crm/extra', 'Journal');
    await writeApexClass(repo, 'apps/other/main/default', 'InSibling');
    await repo.remove('apps/crm/main/default/classes/Gone.cls');
    await repo.remove('apps/crm/main/default/classes/Gone.cls-meta.xml');
    repo.commit('change');

    await manifest();

    expect(process.exitCode).toBeUndefined();
    expect(await read('manifest/release/preview-package.xml')).toBe(packageXml('ApexClass', ['Invoice', 'Journal']));
    expect(await read('manifest/destructiveChanges.xml')).toBe(packageXml('ApexClass', ['Gone']));
  });

  it('I153: with a package directory, a file of it outside the default source path counts too', async () => {
    await setUp(['src']);
    await addClass('src', 'Billing');
    base = repo.commit('base');
    await writeApexClass(repo, 'src/other', 'Elsewhere');
    repo.commit('change');

    await manifest();

    expect(await read('manifest/release/preview-package.xml')).toBe(packageXml('ApexClass', ['Elsewhere']));
  });
});

describe('a package directory outside the project', () => {
  const OUTSIDE =
    'The package directory "../shared" is outside the project folder: changes there are not compared, and components it holds are not deleted.';
  const outsideWarnings = () => print.warning.mock.calls.filter(([line]) => line === OUTSIDE);

  async function oneInsideOneOutside(options) {
    await setUp(['force-app', '../shared'], { projectDir: 'apps/crm', ...options });
    await addClass('force-app', 'Billing');
    await writeApexClass(repo, 'apps/shared/main/default', 'Common');
    base = repo.commit('base');
    await addClass('force-app', 'Invoice');
    await writeApexClass(repo, 'apps/shared/main/default', 'CommonTwo');
    repo.commit('change');
  }

  it('I153: sfdt manifest goes on with the other directories and warns once, also in the warnings of --json', async () => {
    await oneInsideOneOutside();

    await manifest();

    expect(process.exitCode).toBeUndefined();
    expect(print.error).not.toHaveBeenCalled();
    expect(await read('manifest/release/preview-package.xml')).toBe(packageXml('ApexClass', ['Invoice']));
    expect(outsideWarnings()).toHaveLength(1);

    const result = await generateManifest(config, { base, head: 'HEAD', print: true, aiCleanup: false }, { json: true });
    expect(result.warnings).toEqual([OUTSIDE]);
    expect(result.additive).toEqual({ ApexClass: ['Invoice'] });
  });

  it('I153: sfdt manifest stops with a clear message when the only package directory is outside the project', async () => {
    await setUp(['../shared'], { projectDir: 'apps/crm' });
    await writeApexClass(repo, 'apps/shared/main/default', 'Common');
    base = repo.commit('base');
    await writeApexClass(repo, 'apps/shared/main/default', 'CommonTwo');
    repo.commit('change');

    await manifest();

    expect(print.error).toHaveBeenCalledWith(
      `Manifest generation failed: No package directory to compare is inside the project folder (${projectRoot()}): "../shared" is outside it.`,
    );
    expect(process.exitCode).toBe(1);
    expect(await exists('manifest/release/preview-package.xml')).toBe(false);
  });

  it('I153: sfdt manifest --package of the directory outside the project stops with the same message', async () => {
    await oneInsideOneOutside();

    await manifest('--package', 'shared');

    expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/No package directory to compare is inside the project folder .*"\.\.\/shared" is outside it\./));
    expect(process.exitCode).toBe(1);
  });

  it('I153: a smart deploy goes on with the other directories and returns the warning', async () => {
    await oneInsideOneOutside();

    const deploy = await smartDeploy();

    expect(deploy.manifest).toBe(packageXml('ApexClass', ['Invoice']));
    expect(deploy.warnings).toEqual([OUTSIDE]);
  });

  it('I153: a smart deploy has no warning when every package directory is inside the project', async () => {
    await twoPackages();
    await changeBothPackages();

    expect((await smartDeploy()).warnings).toEqual([]);
  });

  it('I153: sfdt pr-description goes on with the other directories and warns once', async () => {
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'text', exitCode: 0 });
    await oneInsideOneOutside({ ai: true });

    await run(registerPrDescriptionCommand, 'pr-description', '--base', base);

    expect(process.exitCode).toBeUndefined();
    expect(print.error).not.toHaveBeenCalled();
    expect(runAiPrompt.mock.calls[0][0]).toContain('Additive:\n  - ApexClass (1): Invoice');
    expect(outsideWarnings()).toHaveLength(1);
  });

  it('I153: sfdt review goes on with the other directories and warns once', async () => {
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'text', exitCode: 0 });
    await oneInsideOneOutside({ ai: true });

    await run(registerReviewCommand, 'review', '--no-code-analyzer', '--base', base);

    expect(process.exitCode).toBeUndefined();
    expect(print.error).not.toHaveBeenCalled();
    expect(runAiPrompt.mock.calls[0][0]).toContain('## AFFECTED METADATA TYPES\n- ApexClass: Invoice\n');
    expect(outsideWarnings()).toHaveLength(1);
  });
});

describe('a package directory outside the project still protects deletions', () => {
  const SHARED = 'apps/shared/main/default';
  const LABELS = 'labels/CustomLabels.labels-meta.xml';
  const members = (xml) => [...(xml ?? '').matchAll(/<members>([^<]+)<\/members>/g)].map((m) => m[1]);
  const kept = (list) => list.map(({ type, member, code }) => `${type}:${member}:${code}`);

  async function insideAndShared(packagePaths = ['force-app', '../shared']) {
    await setUp(packagePaths, { projectDir: 'apps/crm' });
    for (const name of ['Billing', 'Dup', 'Mv', 'Gone']) await addClass('force-app', name);
    await writeApexClass(repo, SHARED, 'Dup');
    await repo.write(inProject(`force-app/main/default/${LABELS}`), customLabelsXml({ L1: 'one', L2: 'two' }));
    await repo.write(`${SHARED}/${LABELS}`, customLabelsXml({ L2: 'two', S1: 'shared' }));
    base = repo.commit('base');
  }

  async function removeAndMove() {
    await removeClass('force-app', 'Dup');
    await removeClass('force-app', 'Gone');
    for (const file of ['Mv.cls', 'Mv.cls-meta.xml']) {
      repo.git('mv', inProject(`force-app/main/default/classes/${file}`), `${SHARED}/classes/${file}`);
    }
    await repo.write(inProject(`force-app/main/default/${LABELS}`), customLabelsXml({ L1: 'one' }));
    await addClass('force-app', 'Invoice');
    repo.commit('remove, move and drop a label');
  }

  const HELD = ['ApexClass:Dup:in-source', 'ApexClass:Mv:in-source', 'CustomLabel:L2:in-source'];

  it('I153: sfdt manifest deletes no class or label that is deleted from force-app and still in, or moved to, the directory outside', async () => {
    await insideAndShared();
    await removeAndMove();

    await manifest();

    expect(process.exitCode).toBeUndefined();
    expect(members(await read('manifest/destructiveChanges.xml'))).toEqual(['Gone']);
    expect(members(await read('manifest/release/preview-package.xml'))).toEqual(['Invoice']);
    const result = await generateManifest(config, { base, head: 'HEAD', print: true, aiCleanup: false }, { json: true });
    expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
    expect(kept(result.notDeleted)).toEqual(HELD);
    expect(result.notDeleted.map((d) => d.reason)).toEqual([
      'still in the source at ../shared/main/default/classes/Dup.cls-meta.xml',
      'still in the source at ../shared/main/default/classes/Mv.cls-meta.xml',
      'still in ../shared/main/default/labels/CustomLabels.labels-meta.xml',
    ]);
  });

  it('I153: a smart deploy deletes no class or label that is deleted from force-app and still in, or moved to, the directory outside', async () => {
    await insideAndShared();
    await removeAndMove();

    const deploy = await smartDeploy();

    expect(members(deploy.destructiveManifest)).toEqual(['Gone']);
    expect(members(deploy.manifest)).toEqual(['Invoice']);
    expect(kept(deploy.notDeleted)).toEqual(HELD);
  });

  it('I153: the directory outside listed first protects the same way, for sfdt manifest and a smart deploy', async () => {
    await insideAndShared(['../shared', 'force-app']);
    await removeAndMove();

    await manifest();
    expect(process.exitCode).toBeUndefined();
    expect(members(await read('manifest/destructiveChanges.xml'))).toEqual(['Gone']);

    const deploy = await smartDeploy();
    expect(members(deploy.destructiveManifest)).toEqual(['Gone']);
    expect(kept(deploy.notDeleted)).toEqual(HELD);
  });

  it('I153: with "." as the package directory inside, the directory outside protects the same way, for sfdt manifest and a smart deploy', async () => {
    await insideAndShared(['.', '../shared']);
    await removeAndMove();

    const result = await generateManifest(config, { base, head: 'HEAD', print: true, aiCleanup: false }, { json: true });
    expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
    expect(kept(result.notDeleted)).toEqual(HELD);
    const deploy = await smartDeploy();
    expect(members(deploy.destructiveManifest)).toEqual(['Gone']);
    expect(kept(deploy.notDeleted)).toEqual(HELD);
  });

  it('I153: sfdt manifest --package of a directory inside holds back what its sibling outside the project still has', async () => {
    await insideAndShared();
    await removeAndMove();

    await manifest('--package', 'force-app');

    expect(process.exitCode).toBeUndefined();
    expect(members(await read('manifest/destructiveChanges.xml'))).toEqual(['Gone']);
    const result = await generateManifest(config, { base, head: 'HEAD', package: 'force-app', print: true, aiCleanup: false }, { json: true });
    expect(kept(result.notDeleted)).toEqual(HELD);
  });

  it.each([['./pkg2', '.'], ['pkg2', './'], ['.', 'pkg2']])(
    'I153: sfdt manifest --package pkg2 deletes nothing the package directory "." still holds (%s, %s)',
    async (...packagePaths) => {
      await setUp(packagePaths, { projectDir: 'apps/crm' });
      for (const name of ['Dup', 'Mv', 'Gone']) await addClass('pkg2', name);
      await writeApexClass(repo, inProject('main/default'), 'Dup');
      await repo.write(inProject(`pkg2/main/default/${LABELS}`), customLabelsXml({ L1: 'one', L2: 'two', L3: 'three' }));
      await repo.write(inProject(`src/core/${LABELS}`), customLabelsXml({ L2: 'two' }));
      base = repo.commit('base');
      for (const name of ['Dup', 'Gone']) await removeClass('pkg2', name);
      for (const file of ['Mv.cls', 'Mv.cls-meta.xml']) {
        repo.git('mv', inProject(`pkg2/main/default/classes/${file}`), inProject(`main/default/classes/${file}`));
      }
      await repo.write(inProject(`pkg2/main/default/${LABELS}`), customLabelsXml({ L1: 'one' }));
      repo.commit('remove and move');

      const result = await generateManifest(config, { base, head: 'HEAD', package: 'pkg2', print: true, aiCleanup: false }, { json: true });

      expect(result.destructive).toEqual({ ApexClass: ['Gone'], CustomLabel: ['L3'] });
      expect(kept(result.notDeleted)).toEqual(['ApexClass:Dup:in-source', 'ApexClass:Mv:in-source', 'CustomLabel:L2:in-source']);
    },
  );

  it('I153: sfdt manifest --package deletes nothing that a folder beside another package directory still holds', async () => {
    await setUp(['packages/a', './pkg2']);
    for (const name of ['Dup', 'Gone']) await addClass('pkg2', name);
    await addClass('packages/other', 'Dup');
    base = repo.commit('base');
    for (const name of ['Dup', 'Gone']) await removeClass('pkg2', name);
    repo.commit('remove');

    const result = await generateManifest(config, { base, head: 'HEAD', package: 'pkg2', print: true, aiCleanup: false }, { json: true });

    expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
    expect(result.notDeleted.map((d) => `${d.member}: ${d.reason}`)).toEqual([
      'Dup: still in the source at packages/other/main/default/classes/Dup.cls-meta.xml',
    ]);
  });

  describe('when the directory is outside the git repository', () => {
    const WHY =
      'git cannot list the package directory "../shared" at HEAD, so whether it still holds this component is not known';

    async function sharedOutsideTheRepository() {
      await setUp(['force-app', '../shared']);
      for (const name of ['Billing', 'Dup', 'Gone']) await addClass('force-app', name);
      await repo.write(`force-app/main/default/${LABELS}`, customLabelsXml({ L1: 'one', L2: 'two' }));
      base = repo.commit('base');
      await addClass('force-app', 'Invoice');
      await removeClass('force-app', 'Dup');
      await removeClass('force-app', 'Gone');
      await repo.write(`force-app/main/default/${LABELS}`, customLabelsXml({ L1: 'one' }));
      repo.commit('change');
    }

    const ALL = [
      { type: 'ApexClass', member: 'Dup', code: 'source-unlisted', reason: WHY, path: null },
      { type: 'ApexClass', member: 'Gone', code: 'source-unlisted', reason: WHY, path: null },
      { type: 'CustomLabel', member: 'L2', code: 'source-unlisted', reason: WHY, path: null },
    ];

    it('I153: sfdt manifest holds back every deletion, names each with the reason, and still lists the additions', async () => {
      await sharedOutsideTheRepository();

      await manifest();

      expect(process.exitCode).toBeUndefined();
      expect(print.error).not.toHaveBeenCalled();
      expect(await exists('manifest/destructiveChanges.xml')).toBe(false);
      expect(members(await read('manifest/release/preview-package.xml'))).toEqual(['Invoice']);
      expect(print.warning).toHaveBeenCalledWith(`  - ApexClass:Gone: ${WHY}`);
      const result = await generateManifest(config, { base, head: 'HEAD', print: true, aiCleanup: false }, { json: true });
      expect(result.destructive).toEqual({});
      expect(result.notDeleted).toEqual(ALL);
    });

    it('I153: a smart deploy holds back every deletion and names each with the reason', async () => {
      await sharedOutsideTheRepository();

      const deploy = await smartDeploy();

      expect(deploy.destructiveManifest).toBeNull();
      expect(deploy.delCount).toBe(0);
      expect(members(deploy.manifest)).toEqual(['Invoice']);
      expect(deploy.notDeleted).toEqual(ALL);
    });
  });
});

describe('what stays as it was', () => {
  it('I153: --package names one package directory and gives the same files as before', async () => {
    await twoPackages();
    await changeBothPackages();

    await manifest('--package', 'pkg2');

    expect(await read('manifest/release/preview-package.xml')).toBe(packageXml('ApexClass', ['Journal', 'Ledger', 'Moved']));
    expect(await read('manifest/destructiveChanges.xml')).toBe(packageXml('ApexClass', ['Gone']));
    expect(print.header).toHaveBeenCalledWith(`Smart Manifest (${base}...HEAD) [pkg2]`);
    expect(print.info).toHaveBeenCalledWith('Detected 3 additive, 1 destructive components.');
  });

  it('I153: a project with one package directory gives the same manifest and the same smart deploy as before', async () => {
    await setUp(['force-app']);
    await addClass('force-app', 'Billing');
    await addClass('force-app', 'Gone');
    base = repo.commit('base');
    await addClass('force-app', 'Invoice');
    await writeApexClass(repo, 'force-app/other', 'Elsewhere');
    await addClass('pkg2', 'NoPackage');
    await removeClass('force-app', 'Gone');
    repo.commit('change');

    await manifest();

    expect(await read('manifest/release/preview-package.xml')).toBe(packageXml('ApexClass', ['Elsewhere', 'Invoice']));
    expect(await read('manifest/destructiveChanges.xml')).toBe(packageXml('ApexClass', ['Gone']));
    expect(print.info).toHaveBeenCalledWith('Detected 2 additive, 1 destructive components.');
    const deploy = await smartDeploy();
    expect(deploy.manifest).toBe(packageXml('ApexClass', ['Elsewhere', 'Invoice']));
    expect(deploy.destructiveManifest).toBe(packageXml('ApexClass', ['Gone']));
    expect(deploy.testLevel).toBe('RunLocalTests');
  });
});

describe('smart deploy reads every package directory', () => {
  it('I153: one class in force-app and two in pkg2 are all in the package that is deployed', async () => {
    await twoPackages();
    await addClass('force-app', 'Invoice');
    await addClass('pkg2', 'Journal');
    await repo.write('pkg2/main/default/classes/Ledger.cls', 'public class Ledger { Integer total; }\n');
    repo.commit('change');

    const deploy = await smartDeploy();

    expect(deploy.addCount).toBe(3);
    expect(deploy.manifest).toBe(packageXml('ApexClass', ['Invoice', 'Journal', 'Ledger']));
  });

  it('I153: a deletion in the second package and a move between packages', async () => {
    await twoPackages();
    await changeBothPackages();

    const deploy = await smartDeploy();

    expect(deploy.manifest).toBe(packageXml('ApexClass', ['Invoice', 'Journal', 'Ledger', 'Moved']));
    expect(deploy.destructiveManifest).toBe(packageXml('ApexClass', ['Gone']));
    expect(deploy.notDeleted).toEqual([]);
  });

  it('I153: a changed file with no metadata type in the second package stops the deploy by name', async () => {
    await twoPackages();
    await repo.write('pkg2/main/default/notes/design.txt', 'not metadata\n');
    repo.commit('stray file');

    await expect(smartDeploy()).rejects.toThrow(/pkg2\/main\/default\/notes\/design\.txt/);
  });
});

describe('the AI commands read every package directory', () => {
  beforeEach(() => {
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'text', exitCode: 0 });
  });

  const prompt = () => runAiPrompt.mock.calls[0][0];

  it('I153: sfdt pr-description names the changes of the second package, its deletion and the move', async () => {
    await twoPackages({ ai: true });
    await changeBothPackages();

    await run(registerPrDescriptionCommand, 'pr-description', '--base', base);

    expect(process.exitCode).toBeUndefined();
    expect(prompt()).toContain('--- METADATA CHANGES (4 additive, 1 destructive) ---');
    expect(prompt()).toContain('Additive:\n  - ApexClass (4): Invoice, Journal, Ledger, Moved');
    expect(prompt()).toContain('Destructive:\n  - ApexClass (1): Gone');
    expect(prompt()).not.toContain('REMOVED COMPONENTS NOT DELETED');
  });

  it('I153: sfdt pr-description of a project below the git root with package directories that share a first folder', async () => {
    await setUp(['packages/a', 'packages/b'], { projectDir: 'apps/crm', ai: true });
    await addClass('packages/a', 'Alpha');
    base = repo.commit('base');
    await addClass('packages/b', 'Beta');
    await addClass('packages/not-a-package', 'Stray');
    repo.commit('change');

    await run(registerPrDescriptionCommand, 'pr-description', '--base', base);

    expect(prompt()).toContain('Additive:\n  - ApexClass (1): Beta');
    expect(prompt()).not.toContain('Stray,');
  });

  it('I153: sfdt review lists the components of the second package, its deletion and the move', async () => {
    await twoPackages({ ai: true });
    await changeBothPackages();
    await addClass('pkg2-extra', 'Beside');
    repo.commit('a folder that is no package');

    await run(registerReviewCommand, 'review', '--no-code-analyzer', '--base', base);

    expect(process.exitCode).toBeUndefined();
    expect(prompt()).toContain('## AFFECTED METADATA TYPES\n- ApexClass: Invoice, Journal, Ledger, Moved\n- ApexClass (deleted): Gone');
  });

  it('sfdt review compares with the base branch when a tag has its name', async () => {
    await twoPackages({ ai: true });
    repo.git('update-ref', 'refs/remotes/origin/main', base);
    await changeBothPackages();
    for (const tag of ['origin/main', 'refs/remotes/origin/main']) repo.git('update-ref', `refs/tags/${tag}`, 'HEAD');

    await run(registerReviewCommand, 'review', '--no-code-analyzer', '--base', 'origin/main');

    expect(prompt()).toContain('- ApexClass (deleted): Gone');
  });

  it('I153: sfdt review of a project below the git root reads the package directories of the project', async () => {
    await twoPackages({ projectDir: 'apps/crm', ai: true });
    await addClass('pkg2', 'Journal');
    await writeApexClass(repo, 'pkg2/main/default', 'AtGitRoot');
    repo.commit('change');

    await run(registerReviewCommand, 'review', '--no-code-analyzer', '--base', base);

    expect(prompt()).toContain('## AFFECTED METADATA TYPES\n- ApexClass: Journal\n');
  });
});
