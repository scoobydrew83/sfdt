/**
 * V06 parity: the bash release writer (scripts/core/generate-release-manifest.sh)
 * and its JS port (src/lib/release-manifest.js) run on byte-identical copies
 * of the same git repository, with the same answers, and must leave the same
 * files behind.
 *
 * No mocks: real bash, real git. The fixtures hold only metadata types the
 * bash suffix table also knows, so the two are comparable; where the port is
 * deliberately different the test says so and pins both sides.
 *
 * The script sorts with the system `sort`, so it runs under LC_ALL=C here.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { glob } from 'glob';
import { fileURLToPath } from 'url';
import { createGitRepo, gitEnv, writeApexClass } from '../helpers/git-repo.js';
import { generateReleaseManifest, detectNextVersion } from '../../src/lib/release-manifest.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'core', 'generate-release-manifest.sh');

const bashOk = spawnSync('bash', ['-c', '[ "${BASH_VERSINFO:-0}" -ge 4 ] && command -v jq >/dev/null'], { encoding: 'utf8' }).status === 0;

const SRC = 'force-app/main/default';
const API = '68.0';
const meta = (root, body = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://soap.sforce.com/2006/04/metadata">${body}</${root}>\n`;

const CHANGELOG = `# Changelog

## [Unreleased]

### Added

- Beta service

### Removed

- Legacy class

## [1.0.0] - 2026-01-05

### Added

- First release
`;

const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await fs.remove(cleanups.pop());
});

/** A repository, built once, then copied so both writers start from the same commits. */
async function twins(build) {
  const repo = await createGitRepo('sfdt-release-parity-');
  cleanups.push(repo.root);
  const extra = (await build(repo)) ?? {};
  const other = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-release-parity-js-')));
  cleanups.push(other);
  await fs.copy(repo.root, other);
  // A copied index holds the original files' stat data; without a refresh git
  // would call every file in the copy modified.
  for (const root of [repo.root, other]) {
    spawnSync('git', ['update-index', '-q', '--refresh'], { cwd: root, env: gitEnv() });
  }
  return { bashRoot: repo.root, jsRoot: other, repo, ...extra };
}

async function writeProject(repo, { src = SRC, dirs = ['force-app'] } = {}) {
  await repo.write(
    'sfdx-project.json',
    `${JSON.stringify({ packageDirectories: dirs.map((p, i) => ({ path: p, default: i === 0 })), sourceApiVersion: API }, null, 2)}\n`,
  );
  await writeApexClass(repo, src, 'Alpha');
  await writeApexClass(repo, src, 'Legacy');
  await repo.write(`${src}/lwc/card/card.js`, 'export default class Card {}\n');
  await repo.write(`${src}/lwc/card/card.js-meta.xml`, meta('LightningComponentBundle', '<apiVersion>68.0</apiVersion>'));
  await repo.write(`${src}/objects/Invoice__c/Invoice__c.object-meta.xml`, meta('CustomObject', '<label>Invoice</label>'));
}

/** The changes of a release: one class added, one changed, one deleted, a field and a bundle file. */
async function writeChanges(repo, { src = SRC } = {}) {
  await writeApexClass(repo, src, 'Beta');
  await writeApexClass(repo, src, 'Alpha', 'public class Alpha { /* v2 */ }');
  await repo.remove(`${src}/classes/Legacy.cls`);
  await repo.remove(`${src}/classes/Legacy.cls-meta.xml`);
  await repo.write(`${src}/objects/Invoice__c/fields/Total__c.field-meta.xml`, meta('CustomField', '<fullName>Total__c</fullName>'));
  await repo.write(`${src}/lwc/card/card.js`, 'export default class Card { connectedCallback() {} }\n');
}

function runBash(cwd, { args = [], env = {}, stdin = '' } = {}) {
  const base = {};
  for (const [k, v] of Object.entries(gitEnv())) if (!k.startsWith('SFDT_')) base[k] = v;
  const res = spawnSync('bash', [SCRIPT, ...args], {
    cwd,
    input: stdin,
    encoding: 'utf8',
    env: {
      ...base,
      LC_ALL: 'C',
      SFDT_SOURCE_PATH: SRC,
      SFDT_MANIFEST_DIR: 'manifest/release',
      SFDT_PACKAGE_TARGET: 'all',
      SFDT_PACKAGE_DIRS: JSON.stringify(['force-app']),
      SFDT_MANIFEST_LAYOUT: 'flat',
      SFDT_CHANGELOG_FILE: 'CHANGELOG.md',
      ...env,
    },
  });
  // The script clears its progress line on stdout (`\r\033[K`) right before
  // the version, so the captured "version" starts with an escape sequence.
  // The command used that raw value for the release-notes file name; the
  // engine returns the plain version.
  const version = res.stdout.trim().split('\n').pop().replace(/\r?\u001b\[K/g, '');
  return { status: res.status, version, stderr: res.stderr };
}

function jsConfig(root, overrides = {}) {
  return {
    _projectRoot: root,
    manifestDir: 'manifest/release',
    manifestLayout: 'flat',
    defaultSourcePath: SRC,
    sourceApiVersion: API,
    packageDirectories: [{ name: 'force-app', path: 'force-app' }],
    ...overrides,
  };
}

/** Every generated file and the changelog, by relative path. */
async function outputs(root) {
  const files = (await glob('manifest/**/*', { cwd: root, nodir: true, dot: true })).map((f) => f.split(path.sep).join('/')).sort();
  const out = {};
  for (const f of files) out[f] = await fs.readFile(path.join(root, f), 'utf-8');
  if (await fs.pathExists(path.join(root, 'CHANGELOG.md'))) out['CHANGELOG.md'] = await fs.readFile(path.join(root, 'CHANGELOG.md'), 'utf-8');
  return out;
}

/** The day the script stamped on its README, so a run across midnight still compares. */
function stampedDate(readme) {
  const [y, m, d] = readme.match(/\*\*Generated:\*\* (\d{4})-(\d{2})-(\d{2})/).slice(1).map(Number);
  return new Date(y, m - 1, d, 12);
}

const readmeOf = (out) => out[Object.keys(out).find((f) => f.endsWith('-README.md'))];

describe.skipIf(!bashOk)('release manifest: bash writer and JS engine', () => {
  it('V06: a tagged release gives the same package.xml, destructiveChanges.xml, README and changelog move', async () => {
    const { bashRoot, jsRoot } = await twins(async (repo) => {
      await writeProject(repo);
      await repo.write('CHANGELOG.md', CHANGELOG.replace(/## \[Unreleased\][\s\S]*?(?=## \[1\.0\.0\])/, '## [Unreleased]\n\n'));
      repo.commit('release 1.0.0');
      repo.git('tag', '-a', 'v1.0.0', '-m', 'Release 1.0.0');
      await writeChanges(repo);
      await repo.write('CHANGELOG.md', CHANGELOG);
      repo.commit('work for 1.1.0');
    });

    // The one question on this path: move [Unreleased]? 1 = yes.
    const bash = runBash(bashRoot, { args: ['1.1.0'], stdin: '1\n' });
    expect(bash.status, bash.stderr).toBe(0);
    const expected = await outputs(bashRoot);

    const result = await generateReleaseManifest(jsConfig(jsRoot), {
      version: '1.1.0',
      now: stampedDate(readmeOf(expected)),
      prompts: { confirmChangelogMove: async () => true },
    });

    expect(result.version).toBe(bash.version);
    expect(result.baseline).toBe('v1.0.0');
    const actual = await outputs(jsRoot);
    expect(Object.keys(expected)).toEqual([
      'manifest/release/rl-1.1.0-README.md',
      'manifest/release/rl-1.1.0-destructiveChanges.xml',
      'manifest/release/rl-1.1.0-package.xml',
      'CHANGELOG.md',
    ]);
    expect(actual).toEqual(expected);

    // And the content is what a release of these changes should hold.
    expect(actual['manifest/release/rl-1.1.0-destructiveChanges.xml']).toContain('<members>Legacy</members>');
    expect(actual['manifest/release/rl-1.1.0-package.xml']).toContain('<members>Invoice__c.Total__c</members>');
    expect(actual['manifest/release/rl-1.1.0-README.md']).toContain('**Baseline:** v1.0.0');
    expect(actual['CHANGELOG.md']).toContain(`## [Unreleased]\n\n## [1.1.0] - `);
    expect(result.changelog.status).toBe('moved');
  }, 30_000); // real bash and git, twice: over the 5 s default on a busy machine

  it('V06: declining the changelog move leaves the changelog alone in both', async () => {
    const { bashRoot, jsRoot } = await twins(async (repo) => {
      await writeProject(repo);
      repo.commit('release 1.0.0');
      repo.git('tag', 'v1.0.0');
      await writeChanges(repo);
      await repo.write('CHANGELOG.md', CHANGELOG);
      repo.commit('work');
    });

    // 2 = "No - I'll update manually", then n to the follow-up offer of an AI update.
    const bash = runBash(bashRoot, { args: ['1.1.0'], stdin: '2\nn' });
    expect(bash.status, bash.stderr).toBe(0);
    const expected = await outputs(bashRoot);

    const result = await generateReleaseManifest(jsConfig(jsRoot), {
      version: '1.1.0',
      now: stampedDate(readmeOf(expected)),
      prompts: { confirmChangelogMove: async () => false, confirmAiChangelogUpdate: async () => false, updateChangelogWithAi: async () => {} },
    });

    expect(await outputs(jsRoot)).toEqual(expected);
    expect(expected['CHANGELOG.md']).toBe(CHANGELOG);
    expect(result.changelog.status).toBe('skipped');
  });

  it('V06: version detection suggests the same next version from manifests, and from tags', async () => {
    const fromManifests = await twins(async (repo) => {
      await writeProject(repo);
      for (const v of ['1.0.0', '1.2.0', '1.10.0']) await repo.write(`manifest/release/rl-${v}-package.xml`, '<Package/>\n');
      repo.commit('earlier releases');
      repo.git('tag', 'v1.10.0');
      await writeChanges(repo);
      repo.commit('work');
    });
    // An empty line accepts the suggestion.
    const bashA = runBash(fromManifests.bashRoot, { stdin: '\n' });
    expect(bashA.status, bashA.stderr).toBe(0);
    expect(bashA.version).toBe('1.10.1');
    expect(await detectNextVersion({ cwd: fromManifests.jsRoot, manifestDir: 'manifest/release' })).toBe(bashA.version);

    const fromTags = await twins(async (repo) => {
      await writeProject(repo);
      repo.commit('base');
      for (const t of ['v0.9.0', 'v0.10.3', 'v0.2.7']) repo.git('tag', t);
      await writeChanges(repo);
      repo.commit('work');
    });
    const bashB = runBash(fromTags.bashRoot, { stdin: '\n' });
    expect(bashB.status, bashB.stderr).toBe(0);
    expect(bashB.version).toBe('0.10.4');
    expect(await detectNextVersion({ cwd: fromTags.jsRoot, manifestDir: 'manifest/release' })).toBe(bashB.version);

    // The engine asks with that suggestion and takes an empty answer as "yes".
    let asked;
    const result = await generateReleaseManifest(jsConfig(fromTags.jsRoot), {
      prompts: { askVersion: async (ctx) => { asked = ctx; return ''; } },
    });
    expect(asked).toEqual({ suggested: '0.10.4' });
    expect(result.version).toBe(bashB.version);
    expect(await outputs(fromTags.jsRoot)).toEqual(await outputs(fromTags.bashRoot));
  });

  it('V06: the tag-exists, pending-manifest and deployed-manifest guards stop both, with the same reason', async () => {
    const { bashRoot, jsRoot } = await twins(async (repo) => {
      await writeProject(repo);
      await repo.write('manifest/release/rl-1.1.0-package.xml', '<Package/>\n');
      await repo.write('manifest/release/deployed/rl-0.9.0-package.xml', '<Package/>\n');
      repo.commit('release 1.0.0');
      repo.git('tag', 'v1.0.0');
      await writeChanges(repo);
      repo.commit('work');
    });
    const before = await outputs(bashRoot);

    const cases = [
      ['1.0.0', 'Tag v1.0.0 already exists!'],
      ['1.1.0', 'Manifest manifest/release/rl-1.1.0-package.xml already exists (pending deployment)!'],
      ['0.9.0', 'Version 0.9.0 already deployed!'],
    ];
    for (const [version, reason] of cases) {
      const bash = runBash(bashRoot, { args: [version] });
      expect(bash.status, version).toBe(1);
      expect(bash.stderr, version).toContain(reason);
      await expect(generateReleaseManifest(jsConfig(jsRoot), { version }), version).rejects.toThrow(reason);
    }
    expect(await outputs(bashRoot)).toEqual(before);
    expect(await outputs(jsRoot)).toEqual(before);
  });

  it('V06: the clean-tree guard stops both on "no" and lets both through on "yes"', async () => {
    const build = async (repo) => {
      await writeProject(repo);
      repo.commit('release 1.0.0');
      repo.git('tag', 'v1.0.0');
      await writeChanges(repo);
      repo.commit('work');
      // A tracked file with an uncommitted edit.
      await writeApexClass(repo, SRC, 'Alpha', 'public class Alpha { /* uncommitted */ }');
    };

    const no = await twins(build);
    const bashNo = runBash(no.bashRoot, { args: ['1.1.0'], stdin: 'n' });
    expect(bashNo.status).toBe(1);
    expect(bashNo.stderr).toContain('Working directory has uncommitted changes');
    await expect(
      generateReleaseManifest(jsConfig(no.jsRoot), { version: '1.1.0', prompts: { confirmDirtyTree: async () => false } }),
    ).rejects.toThrow(/Working directory has uncommitted changes/);
    expect(await outputs(no.bashRoot)).toEqual({});
    expect(await outputs(no.jsRoot)).toEqual({});

    const yes = await twins(build);
    const bashYes = runBash(yes.bashRoot, { args: ['1.1.0'], stdin: 'y' });
    expect(bashYes.status, bashYes.stderr).toBe(0);
    const expected = await outputs(yes.bashRoot);
    await generateReleaseManifest(jsConfig(yes.jsRoot), {
      version: '1.1.0',
      now: stampedDate(readmeOf(expected)),
      prompts: { confirmDirtyTree: async () => true },
    });
    expect(await outputs(yes.jsRoot)).toEqual(expected);
  });

  it('V06: on a work branch, divergence from main, the previous tag and a named commit each resolve to the same baseline', async () => {
    const build = async (repo) => {
      await writeProject(repo);
      repo.commit('release 1.0.0');
      repo.git('tag', 'v1.0.0');
      await writeApexClass(repo, SRC, 'MainOnly');
      const mainHead = repo.commit('main moves on');
      repo.git('checkout', '-q', '-b', 'feature/billing');
      await writeApexClass(repo, SRC, 'Midway');
      const midway = repo.commit('first branch commit');
      await writeApexClass(repo, SRC, 'Feature');
      repo.commit('second branch commit');
      return { mainHead, midway };
    };

    // 1 = divergence from main: only the branch's own classes.
    const a = await twins(build);
    const bashA = runBash(a.bashRoot, { args: ['1.1.0'], stdin: '1\n' });
    expect(bashA.status, bashA.stderr).toBe(0);
    const expectedA = await outputs(a.bashRoot);
    const resA = await generateReleaseManifest(jsConfig(a.jsRoot), {
      version: '1.1.0',
      now: stampedDate(readmeOf(expectedA)),
      prompts: { chooseBaseline: async (ctx) => { expect(ctx).toEqual({ branch: 'feature/billing', latestTag: 'v1.0.0', options: ['divergence', 'tag', 'commit'] }); return { kind: 'divergence' }; } },
    });
    expect(await outputs(a.jsRoot)).toEqual(expectedA);
    expect(resA.baseline).toBe(a.mainHead);
    expect(readmeOf(expectedA)).toContain(`**Baseline:** ${a.mainHead}`);
    expect(readmeOf(expectedA)).toContain('- **ApexClass**: Feature,Midway');

    // 2 = the previous tag: main's class is in too.
    const b = await twins(build);
    const bashB = runBash(b.bashRoot, { args: ['1.1.0'], stdin: '2\n' });
    expect(bashB.status, bashB.stderr).toBe(0);
    const expectedB = await outputs(b.bashRoot);
    await generateReleaseManifest(jsConfig(b.jsRoot), {
      version: '1.1.0',
      now: stampedDate(readmeOf(expectedB)),
      prompts: { chooseBaseline: async () => ({ kind: 'tag' }) },
    });
    expect(await outputs(b.jsRoot)).toEqual(expectedB);
    expect(readmeOf(expectedB)).toContain('- **ApexClass**: Feature,MainOnly,Midway');

    // 3 = a named commit.
    const c = await twins(build);
    const bashC = runBash(c.bashRoot, { args: ['1.1.0'], stdin: `3\n${c.midway}\n` });
    expect(bashC.status, bashC.stderr).toBe(0);
    const expectedC = await outputs(c.bashRoot);
    await generateReleaseManifest(jsConfig(c.jsRoot), {
      version: '1.1.0',
      now: stampedDate(readmeOf(expectedC)),
      prompts: { chooseBaseline: async () => ({ kind: 'commit', commit: c.midway }) },
    });
    expect(await outputs(c.jsRoot)).toEqual(expectedC);
    expect(readmeOf(expectedC)).toContain('- **ApexClass**: Feature\n');
  });

  it('V06: with no release tag, "main branch" and "include all" give the same first release', async () => {
    const build = async (repo) => {
      await writeProject(repo);
      repo.commit('base');
      repo.git('checkout', '-q', '-b', 'develop');
      await writeApexClass(repo, SRC, 'Beta');
      repo.commit('work');
    };

    // 2 = main branch.
    const a = await twins(build);
    const bashA = runBash(a.bashRoot, { args: ['0.1.0'], stdin: '2\n' });
    expect(bashA.status, bashA.stderr).toBe(0);
    const expectedA = await outputs(a.bashRoot);
    await generateReleaseManifest(jsConfig(a.jsRoot), {
      version: '0.1.0',
      now: stampedDate(readmeOf(expectedA)),
      prompts: { chooseBaseline: async (ctx) => { expect(ctx.options).toEqual(['divergence', 'main', 'commit', 'all']); return { kind: 'main' }; } },
    });
    expect(await outputs(a.jsRoot)).toEqual(expectedA);
    expect(readmeOf(expectedA)).toContain('**Baseline:** main');

    // 4 = include all of the source path.
    const b = await twins(build);
    const bashB = runBash(b.bashRoot, { args: ['0.1.0'], stdin: '4\n' });
    expect(bashB.status, bashB.stderr).toBe(0);
    const expectedB = await outputs(b.bashRoot);
    const resB = await generateReleaseManifest(jsConfig(b.jsRoot), {
      version: '0.1.0',
      now: stampedDate(readmeOf(expectedB)),
      prompts: { chooseBaseline: async () => ({ kind: 'all' }) },
    });
    expect(await outputs(b.jsRoot)).toEqual(expectedB);
    expect(resB.additive).toEqual({
      ApexClass: ['Alpha', 'Beta', 'Legacy'],
      CustomObject: ['Invoice__c'],
      LightningComponentBundle: ['card'],
    });
    expect(readmeOf(expectedB)).toContain('**Baseline:** \n');
  });

  describe('manifest layout options', () => {
    const dirs = ['packages/core', 'packages/billing'];
    const build = async (repo) => {
      await writeProject(repo, { src: 'packages/core/main/default', dirs });
      await writeApexClass(repo, 'packages/billing/main/default', 'Invoice');
      repo.commit('release 1.0.0');
      repo.git('tag', 'v1.0.0');
      await writeChanges(repo, { src: 'packages/core/main/default' });
      await writeApexClass(repo, 'packages/billing/main/default', 'Payment');
      repo.commit('work');
    };
    const env = (extra) => ({ SFDT_SOURCE_PATH: 'packages', SFDT_PACKAGE_DIRS: JSON.stringify(dirs), ...extra });
    const config = (root, extra) =>
      jsConfig(root, {
        defaultSourcePath: 'packages/core/main/default',
        packageDirectories: [{ name: 'core', path: 'packages/core' }, { name: 'billing', path: 'packages/billing' }],
        ...extra,
      });

    it('V06: flat layout, all packages: one set of files in the manifest directory, identical', async () => {
      const { bashRoot, jsRoot } = await twins(build);
      const bash = runBash(bashRoot, { args: ['2.0.0'], env: env({}) });
      expect(bash.status, bash.stderr).toBe(0);
      const expected = await outputs(bashRoot);
      await generateReleaseManifest(config(jsRoot), { version: '2.0.0', now: stampedDate(readmeOf(expected)) });
      expect(await outputs(jsRoot)).toEqual(expected);
      expect(Object.keys(expected)).toEqual([
        'manifest/release/rl-2.0.0-README.md',
        'manifest/release/rl-2.0.0-destructiveChanges.xml',
        'manifest/release/rl-2.0.0-package.xml',
      ]);
      expect(expected['manifest/release/rl-2.0.0-package.xml']).toContain('<members>Payment</members>');
    });

    it('V06: flat layout, one package: the manifests carry the package suffix and hold only that package', async () => {
      const { bashRoot, jsRoot } = await twins(build);
      const bash = runBash(bashRoot, { args: ['2.0.0'], env: env({ SFDT_PACKAGE_TARGET: 'billing' }) });
      expect(bash.status, bash.stderr).toBe(0);
      const expected = await outputs(bashRoot);
      await generateReleaseManifest(config(jsRoot), { version: '2.0.0', packageTarget: 'billing', now: stampedDate(readmeOf(expected)) });
      const actual = await outputs(jsRoot);

      expect(Object.keys(actual)).toEqual(['manifest/release/rl-2.0.0-README.md', 'manifest/release/rl-2.0.0-billing-package.xml']);
      expect(Object.keys(actual)).toEqual(Object.keys(expected));
      expect(actual['manifest/release/rl-2.0.0-billing-package.xml']).toBe(expected['manifest/release/rl-2.0.0-billing-package.xml']);
      expect(actual['manifest/release/rl-2.0.0-billing-package.xml']).not.toContain('Beta');

      // Deliberate difference: the script's README tells the reader to deploy
      // manifest/release/rl-2.0.0-package.xml, a file this release never wrote.
      // The port names the files it wrote; nothing else in the README differs.
      const readme = actual['manifest/release/rl-2.0.0-README.md'];
      expect(expected['manifest/release/rl-2.0.0-README.md']).toContain('--manifest manifest/release/rl-2.0.0-package.xml');
      expect(readme).toContain('--manifest manifest/release/rl-2.0.0-billing-package.xml');
      expect(readme.replaceAll('rl-2.0.0-billing-', 'rl-2.0.0-')).toBe(expected['manifest/release/rl-2.0.0-README.md']);
    });

    it('V06: subpath layout: a directory per target, for one package and for all', async () => {
      const one = await twins(build);
      const bashOne = runBash(one.bashRoot, { args: ['2.0.0'], env: env({ SFDT_PACKAGE_TARGET: 'core', SFDT_MANIFEST_LAYOUT: 'subpath' }) });
      expect(bashOne.status, bashOne.stderr).toBe(0);
      const expectedOne = await outputs(one.bashRoot);
      await generateReleaseManifest(config(one.jsRoot, { manifestLayout: 'subpath' }), {
        version: '2.0.0',
        packageTarget: 'core',
        now: stampedDate(readmeOf(expectedOne)),
      });
      const actualOne = await outputs(one.jsRoot);
      expect(Object.keys(actualOne)).toEqual([
        'manifest/release/core/rl-2.0.0-README.md',
        'manifest/release/core/rl-2.0.0-destructiveChanges.xml',
        'manifest/release/core/rl-2.0.0-package.xml',
      ]);
      expect(Object.keys(actualOne)).toEqual(Object.keys(expectedOne));
      for (const f of Object.keys(actualOne).filter((k) => k.endsWith('.xml'))) expect(actualOne[f], f).toBe(expectedOne[f]);
      // Same deliberate difference as above: the README names the directory the files are in.
      expect(actualOne['manifest/release/core/rl-2.0.0-README.md'].replaceAll('manifest/release/core/rl-', 'manifest/release/rl-'))
        .toBe(expectedOne['manifest/release/core/rl-2.0.0-README.md']);

      const all = await twins(build);
      const bashAll = runBash(all.bashRoot, { args: ['2.0.0'], env: env({ SFDT_MANIFEST_LAYOUT: 'subpath' }) });
      expect(bashAll.status, bashAll.stderr).toBe(0);
      const expectedAll = await outputs(all.bashRoot);
      await generateReleaseManifest(config(all.jsRoot, { manifestLayout: 'subpath' }), { version: '2.0.0', now: stampedDate(readmeOf(expectedAll)) });
      const actualAll = await outputs(all.jsRoot);
      expect(Object.keys(actualAll)).toEqual(Object.keys(expectedAll));
      expect(Object.keys(actualAll)[0]).toBe('manifest/release/all/rl-2.0.0-README.md');
      for (const f of Object.keys(actualAll).filter((k) => k.endsWith('.xml'))) expect(actualAll[f], f).toBe(expectedAll[f]);
    });
  });

  it('U053: where the script asked y/n about files with no metadata type and shipped without them, the engine fails and writes nothing', async () => {
    const { bashRoot, jsRoot } = await twins(async (repo) => {
      await writeProject(repo);
      repo.commit('release 1.0.0');
      repo.git('tag', 'v1.0.0');
      await writeApexClass(repo, SRC, 'Beta');
      await repo.write(`${SRC}/notes/design.txt`, 'not metadata\n');
      repo.commit('work');
    });

    // The script: one keypress and the release is written without the file.
    const bash = runBash(bashRoot, { args: ['1.1.0'], stdin: 'y' });
    expect(bash.status, bash.stderr).toBe(0);
    expect(bash.stderr).toContain('1 unknown file types detected');
    const shipped = await outputs(bashRoot);
    expect(shipped['manifest/release/rl-1.1.0-package.xml']).toContain('<members>Beta</members>');
    expect(JSON.stringify(shipped)).not.toContain('design');

    // The engine: no question exists to answer.
    const asked = [];
    const prompts = new Proxy({}, { get: (_, name) => async () => { asked.push(name); return true; } });
    const failure = await generateReleaseManifest(jsConfig(jsRoot), { version: '1.1.0', prompts }).catch((e) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(failure.code).toBe('UNMAPPED_FILES');
    expect(failure.files).toEqual([`${SRC}/notes/design.txt`]);
    expect(failure.message).toMatch(/\.forceignore/);
    expect(asked).toEqual([]);
    expect(await outputs(jsRoot)).toEqual({});
  });
});
