import { describe, it, expect, afterEach } from 'vitest';
import path from 'path';
import fs from 'fs-extra';
import { glob } from 'glob';
import { createGitRepo, writeApexClass } from '../helpers/git-repo.js';
import { CURRENT_API_VERSION } from '../helpers/current-api-version.js';
import { generateReleaseManifest, detectNextVersion } from '../../src/lib/release-manifest.js';

const SRC = 'force-app/main/default';
const RELEASE_DAY = new Date(2026, 1, 3, 12);
const meta = (root, body = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://soap.sforce.com/2006/04/metadata">${body}</${root}>\n`;

const ADDED = '### Added\n\n- Beta service\n\n### Removed\n\n- Legacy class\n';
const FIRST_RELEASE = '## [1.0.0] - 2026-01-05\n\n### Added\n\n- First release\n';
const CHANGELOG = `# Changelog\n\n## [Unreleased]\n\n${ADDED}\n${FIRST_RELEASE}`;

const repos = [];
afterEach(async () => {
  while (repos.length) await repos.pop().cleanup();
});

async function project(build) {
  const repo = await createGitRepo('sfdt-release-output-');
  repos.push(repo);
  const extra = (await build(repo)) ?? {};
  return { repo, ...extra };
}

async function writeProject(repo, { src = SRC, dirs = ['force-app'] } = {}) {
  await repo.write(
    'sfdx-project.json',
    `${JSON.stringify({ packageDirectories: dirs.map((p, i) => ({ path: p, default: i === 0 })), sourceApiVersion: '68.0' }, null, 2)}\n`,
  );
  await writeApexClass(repo, src, 'Alpha');
  await writeApexClass(repo, src, 'Legacy');
  await repo.write(`${src}/lwc/card/card.js`, 'export default class Card {}\n');
  await repo.write(`${src}/lwc/card/card.js-meta.xml`, meta('LightningComponentBundle', '<apiVersion>68.0</apiVersion>'));
  await repo.write(`${src}/objects/Invoice__c/Invoice__c.object-meta.xml`, meta('CustomObject', '<label>Invoice</label>'));
}

async function writeChanges(repo, { src = SRC } = {}) {
  await writeApexClass(repo, src, 'Beta');
  await writeApexClass(repo, src, 'Alpha', 'public class Alpha { /* v2 */ }');
  await repo.remove(`${src}/classes/Legacy.cls`);
  await repo.remove(`${src}/classes/Legacy.cls-meta.xml`);
  await repo.write(`${src}/objects/Invoice__c/fields/Total__c.field-meta.xml`, meta('CustomField', '<fullName>Total__c</fullName>'));
  await repo.write(`${src}/lwc/card/card.js`, 'export default class Card { connectedCallback() {} }\n');
}

const taggedWithWork = async (repo) => {
  await writeProject(repo);
  repo.commit('release 1.0.0');
  repo.git('tag', 'v1.0.0');
  await writeChanges(repo);
  repo.commit('work');
};

const CHANGED = { ApexClass: ['Alpha', 'Beta'], CustomField: ['Invoice__c.Total__c'], LightningComponentBundle: ['card'] };
const DELETED = { ApexClass: ['Legacy'] };

const config = (repo, overrides = {}) => ({
  _projectRoot: repo.root,
  manifestDir: 'manifest/release',
  manifestLayout: 'flat',
  defaultSourcePath: SRC,
  sourceApiVersion: '68.0',
  packageDirectories: [{ name: 'force-app', path: 'force-app' }],
  ...overrides,
});

const generate = (repo, options, overrides) =>
  generateReleaseManifest(config(repo, overrides), { now: RELEASE_DAY, ...options });

async function outputs(repo) {
  const files = (await glob('{manifest/**/*,CHANGELOG.md}', { cwd: repo.root, nodir: true, dot: true })).map((f) => f.split(path.sep).join('/'));
  return Object.fromEntries(await Promise.all(files.map(async (f) => [f, await fs.readFile(path.join(repo.root, f), 'utf-8')])));
}

const packageXml = (types, apiVersion = '68.0') => {
  const body = Object.entries(types)
    .map(([type, members]) => `    <types>\n${members.map((m) => `        <members>${m}</members>\n`).join('')}        <name>${type}</name>\n    </types>\n`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n${body}    <version>${apiVersion}</version>\n</Package>\n`;
};

const section = (title, types) => {
  const count = Object.values(types).flat().length;
  if (!count) return '';
  return `### ${title} (${count})\n\n${Object.entries(types).map(([type, members]) => `- **${type}**: ${members.join(',')}\n`).join('')}\n`;
};

const readme = ({ version, baseline, additive, destructive, base }) => `# Release ${version} Deployment Package

**Generated:** 2026-02-03
**Baseline:** ${baseline}
**Target API Version:** 68.0

## Components (${Object.values(additive).flat().length + Object.values(destructive).flat().length} total)

${section('New/Modified Components', additive)}${section('Deleted Components', destructive)}## Deployment Instructions

### Validate Deployment

\`\`\`bash
sf project deploy validate \\
  --manifest ${base}-package.xml \\
  --target-org TARGET_ORG \\
  --test-level RunLocalTests
\`\`\`

### Quick Deploy (after validation)

\`\`\`bash
sf project deploy quick \\
  --job-id VALIDATION_JOB_ID \\
  --target-org TARGET_ORG
\`\`\`

### Full Deployment

\`\`\`bash
sf project deploy start \\
  --manifest ${base}-package.xml \\
  --target-org TARGET_ORG \\
  --test-level RunLocalTests
\`\`\`

### With Destructive Changes

\`\`\`bash
sf project deploy start \\
  --manifest ${base}-package.xml \\
  --post-destructive-changes ${base}-destructiveChanges.xml \\
  --target-org TARGET_ORG \\
  --test-level RunLocalTests
\`\`\`

## Prerequisites

Before deploying, ensure the target org meets all prerequisites documented in the project README.

## Post-Deployment Steps

1. Verify all components deployed successfully
2. Run smoke tests on critical functionality
3. Monitor error logs for any issues
4. Update documentation if needed

`;

function releaseFiles({ version, baseline, additive, destructive = {}, dir = 'manifest/release', suffix = '' }) {
  const base = `${dir}/rl-${version}${suffix}`;
  const files = {
    [`${dir}/rl-${version}-README.md`]: readme({ version, baseline, additive, destructive, base }),
    [`${base}-package.xml`]: packageXml(additive),
  };
  if (Object.keys(destructive).length) files[`${base}-destructiveChanges.xml`] = packageXml(destructive);
  return files;
}

describe('the files a release writes', () => {
  it('V06: a tagged release writes package.xml, destructiveChanges.xml and a README, and moves the changelog entries', async () => {
    const { repo } = await project(async (r) => {
      await writeProject(r);
      await r.write('CHANGELOG.md', `# Changelog\n\n## [Unreleased]\n\n${FIRST_RELEASE}`);
      r.commit('release 1.0.0');
      r.git('tag', '-a', 'v1.0.0', '-m', 'Release 1.0.0');
      await writeChanges(r);
      await r.write('CHANGELOG.md', CHANGELOG);
      r.commit('work for 1.1.0');
    });

    const result = await generate(repo, { version: '1.1.0', prompts: { confirmChangelogMove: async () => true } });

    expect(result).toMatchObject({ version: '1.1.0', baseline: 'v1.0.0', changelog: { status: 'moved' } });
    expect(await outputs(repo)).toEqual({
      ...releaseFiles({ version: '1.1.0', baseline: 'v1.0.0', additive: CHANGED, destructive: DELETED }),
      'CHANGELOG.md': `# Changelog\n\n## [Unreleased]\n\n## [1.1.0] - 2026-02-03\n\n${ADDED}\n${FIRST_RELEASE}`,
    });
  });

  it('V06: declining the changelog move leaves the changelog alone', async () => {
    const { repo } = await project(async (r) => {
      await writeProject(r);
      r.commit('release 1.0.0');
      r.git('tag', 'v1.0.0');
      await writeChanges(r);
      await r.write('CHANGELOG.md', CHANGELOG);
      r.commit('work');
    });

    const result = await generate(repo, {
      version: '1.1.0',
      prompts: { confirmChangelogMove: async () => false, confirmAiChangelogUpdate: async () => false, updateChangelogWithAi: async () => {} },
    });

    expect(result.changelog.status).toBe('skipped');
    expect(await outputs(repo)).toEqual({
      ...releaseFiles({ version: '1.1.0', baseline: 'v1.0.0', additive: CHANGED, destructive: DELETED }),
      'CHANGELOG.md': CHANGELOG,
    });
  });

  it('V06: the suggested version follows the newest manifest, and the newest tag when there is no manifest', async () => {
    const fromManifests = await project(async (r) => {
      await writeProject(r);
      for (const v of ['1.0.0', '1.2.0', '1.10.0']) await r.write(`manifest/release/rl-${v}-package.xml`, '<Package/>\n');
      r.commit('earlier releases');
      r.git('tag', 'v3.0.0');
    });
    expect(await detectNextVersion({ cwd: fromManifests.repo.root, manifestDir: 'manifest/release' })).toBe('1.10.1');

    const { repo } = await project(async (r) => {
      await writeProject(r);
      r.commit('base');
      for (const t of ['v0.9.0', 'v0.10.3', 'v0.2.7']) r.git('tag', t);
      await writeChanges(r);
      r.commit('work');
    });
    let asked;
    const result = await generate(repo, { prompts: { askVersion: async (context) => { asked = context; return ''; } } });
    expect(asked).toEqual({ suggested: '0.10.4' });
    expect(result.version).toBe('0.10.4');
    expect(await outputs(repo)).toEqual(releaseFiles({ version: '0.10.4', baseline: 'v0.10.3', additive: CHANGED, destructive: DELETED }));
  });

  it('V06: a version that has a tag, a waiting manifest or a deployed manifest is refused and nothing is written', async () => {
    const { repo } = await project(async (r) => {
      await writeProject(r);
      await r.write('manifest/release/rl-1.1.0-package.xml', '<Package/>\n');
      await r.write('manifest/release/deployed/rl-0.9.0-package.xml', '<Package/>\n');
      r.commit('release 1.0.0');
      r.git('tag', 'v1.0.0');
      await writeChanges(r);
      r.commit('work');
    });

    await expect(generate(repo, { version: '1.0.0' })).rejects.toThrow('Tag v1.0.0 already exists!');
    await expect(generate(repo, { version: '1.1.0' })).rejects.toThrow('Manifest manifest/release/rl-1.1.0-package.xml already exists (pending deployment)!');
    await expect(generate(repo, { version: '0.9.0' })).rejects.toThrow('Version 0.9.0 already deployed!');
    expect(await outputs(repo)).toEqual({
      'manifest/release/rl-1.1.0-package.xml': '<Package/>\n',
      'manifest/release/deployed/rl-0.9.0-package.xml': '<Package/>\n',
    });
  });

  it('V06: uncommitted changes stop the release on "no" and are left out of it on "yes"', async () => {
    const { repo } = await project(async (r) => {
      await taggedWithWork(r);
      await writeApexClass(r, SRC, 'Draft', 'public class Draft { /* uncommitted */ }');
      r.git('add', '-A');
    });

    await expect(generate(repo, { version: '1.1.0', prompts: { confirmDirtyTree: async () => false } })).rejects.toThrow(/Working directory has uncommitted changes/);
    expect(await outputs(repo)).toEqual({});

    await generate(repo, { version: '1.1.0', prompts: { confirmDirtyTree: async () => true } });
    expect(await outputs(repo)).toEqual(releaseFiles({ version: '1.1.0', baseline: 'v1.0.0', additive: CHANGED, destructive: DELETED }));
  });

  describe('on a work branch', () => {
    const build = async (r) => {
      await writeProject(r);
      r.commit('release 1.0.0');
      r.git('tag', 'v1.0.0');
      await writeApexClass(r, SRC, 'MainOnly');
      const mainHead = r.commit('main moves on');
      r.git('checkout', '-q', '-b', 'feature/billing');
      await writeApexClass(r, SRC, 'Midway');
      const midway = r.commit('first branch commit');
      await writeApexClass(r, SRC, 'Feature');
      r.commit('second branch commit');
      return { mainHead, midway };
    };

    it('V06: the divergence from main is a baseline', async () => {
      const { repo, mainHead } = await project(build);
      let asked;
      const result = await generate(repo, { version: '1.1.0', prompts: { chooseBaseline: async (context) => { asked = context; return { kind: 'divergence' }; } } });
      expect(asked).toEqual({ branch: 'feature/billing', latestTag: 'v1.0.0', options: ['divergence', 'tag', 'commit'] });
      expect(result.baseline).toBe(mainHead);
      expect(await outputs(repo)).toEqual(releaseFiles({ version: '1.1.0', baseline: mainHead, additive: { ApexClass: ['Feature', 'Midway'] } }));
    });

    it('V06: the previous tag is a baseline', async () => {
      const { repo } = await project(build);
      await generate(repo, { version: '1.1.0', prompts: { chooseBaseline: async () => ({ kind: 'tag' }) } });
      expect(await outputs(repo)).toEqual(releaseFiles({ version: '1.1.0', baseline: 'v1.0.0', additive: { ApexClass: ['Feature', 'MainOnly', 'Midway'] } }));
    });

    it('V06: a named commit is a baseline', async () => {
      const { repo, midway } = await project(build);
      await generate(repo, { version: '1.1.0', prompts: { chooseBaseline: async () => ({ kind: 'commit', commit: midway }) } });
      expect(await outputs(repo)).toEqual(releaseFiles({ version: '1.1.0', baseline: midway, additive: { ApexClass: ['Feature'] } }));
    });
  });

  describe('with no release tag', () => {
    const build = async (r) => {
      await writeProject(r);
      r.commit('base');
      r.git('checkout', '-q', '-b', 'develop');
      await writeApexClass(r, SRC, 'Beta');
      r.commit('work');
    };
    const EVERYTHING = { ApexClass: ['Alpha', 'Beta', 'Legacy'], CustomObject: ['Invoice__c'], LightningComponentBundle: ['card'] };

    it('V06: the main branch is a baseline', async () => {
      const { repo } = await project(build);
      let asked;
      await generate(repo, { version: '0.1.0', prompts: { chooseBaseline: async (context) => { asked = context; return { kind: 'main' }; } } });
      expect(asked.options).toEqual(['divergence', 'main', 'commit', 'all']);
      expect(await outputs(repo)).toEqual(releaseFiles({ version: '0.1.0', baseline: 'main', additive: { ApexClass: ['Beta'] } }));
    });

    it('the main baseline is the branch, not a tag with its name', async () => {
      const { repo } = await project(build);
      repo.git('tag', 'main', 'HEAD');
      await expect(generate(repo, { version: '0.1.0', prompts: { chooseBaseline: async () => ({ kind: 'main' }) } })).rejects.toThrow('"main" is both a branch and a tag');
    });

    it('V06: a first release can include the whole source', async () => {
      const { repo } = await project(build);
      const result = await generate(repo, { version: '0.1.0', prompts: { chooseBaseline: async () => ({ kind: 'all' }) } });
      expect(result.additive).toEqual(EVERYTHING);
      expect(await outputs(repo)).toEqual(releaseFiles({ version: '0.1.0', baseline: '', additive: EVERYTHING }));
    });

    it('V06: a first release finds the source when no package directory is set and the source path ends in main/default', async () => {
      const { repo } = await project(build);
      await generate(repo, { version: '0.1.0' }, { packageDirectories: [], defaultSourcePath: SRC });
      expect(await outputs(repo)).toEqual(releaseFiles({ version: '0.1.0', baseline: '', additive: EVERYTHING }));
    });
  });

  it('U054: V06: the manifest names the API version of the project, and the registry version when the project has none', async () => {
    const { repo } = await project(taggedWithWork);
    await generate(repo, { version: '1.1.0' }, { sourceApiVersion: '60.0' });
    await generate(repo, { version: '1.2.0' }, { sourceApiVersion: undefined });
    const files = await outputs(repo);
    expect(files['manifest/release/rl-1.1.0-package.xml']).toBe(packageXml(CHANGED, '60.0'));
    expect(files['manifest/release/rl-1.2.0-package.xml']).toBe(packageXml(CHANGED, CURRENT_API_VERSION));
  });

  describe('manifest layout options', () => {
    const CORE = 'packages/core/main/default';
    const BILLING = 'packages/billing/main/default';
    const packages = {
      defaultSourcePath: CORE,
      packageDirectories: [{ name: 'core', path: 'packages/core' }, { name: 'billing', path: 'packages/billing' }],
    };
    const build = async (r) => {
      await writeProject(r, { src: CORE, dirs: ['packages/core', 'packages/billing'] });
      await writeApexClass(r, BILLING, 'Invoice');
      r.commit('release 1.0.0');
      r.git('tag', 'v1.0.0');
      await writeChanges(r, { src: CORE });
      await writeApexClass(r, BILLING, 'Payment');
      r.commit('work');
    };
    const release = { version: '2.0.0', baseline: 'v1.0.0' };
    const ALL_CHANGED = { ...CHANGED, ApexClass: ['Alpha', 'Beta', 'Payment'] };

    it('V06: flat layout, all packages: one set of files in the manifest directory', async () => {
      const { repo } = await project(build);
      await generate(repo, { version: '2.0.0' }, packages);
      expect(await outputs(repo)).toEqual(releaseFiles({ ...release, additive: ALL_CHANGED, destructive: DELETED }));
    });

    it('V06: flat layout, one package: the manifests carry the package suffix and hold only that package', async () => {
      const { repo } = await project(build);
      await generate(repo, { version: '2.0.0', packageTarget: 'billing' }, packages);
      expect(await outputs(repo)).toEqual(releaseFiles({ ...release, suffix: '-billing', additive: { ApexClass: ['Payment'] } }));
    });

    it('V06: subpath layout: a directory per target, for one package and for all', async () => {
      const one = await project(build);
      await generate(one.repo, { version: '2.0.0', packageTarget: 'core' }, { ...packages, manifestLayout: 'subpath' });
      expect(await outputs(one.repo)).toEqual(releaseFiles({ ...release, dir: 'manifest/release/core', additive: CHANGED, destructive: DELETED }));

      const all = await project(build);
      await generate(all.repo, { version: '2.0.0' }, { ...packages, manifestLayout: 'subpath' });
      expect(await outputs(all.repo)).toEqual(releaseFiles({ ...release, dir: 'manifest/release/all', additive: ALL_CHANGED, destructive: DELETED }));
    });
  });

  it('U053: a file with no metadata type fails the release without a question, even when there is somebody to ask', async () => {
    const { repo } = await project(async (r) => {
      await writeProject(r);
      r.commit('release 1.0.0');
      r.git('tag', 'v1.0.0');
      await writeApexClass(r, SRC, 'Beta');
      await r.write(`${SRC}/notes/design.txt`, 'not metadata\n');
      r.commit('work');
    });
    const asked = [];
    const prompts = new Proxy({}, { get: (_, name) => async () => { asked.push(name); return true; } });

    const failure = await generate(repo, { version: '1.1.0', prompts }).catch((e) => e);

    expect(failure).toBeInstanceOf(Error);
    expect(failure.code).toBe('UNMAPPED_FILES');
    expect(failure.files).toEqual([`${SRC}/notes/design.txt`]);
    expect(failure.message).toMatch(/\.forceignore/);
    expect(asked).toEqual([]);
    expect(await outputs(repo)).toEqual({});
  });
});
