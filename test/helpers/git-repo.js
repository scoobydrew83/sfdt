// A throwaway git repository for tests that need real git behaviour (diffs,
// renames, tags, merge-bases). Identity and signing are fixed here so the
// developer's own git config never leaks into a test.
import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { execFileSync } from 'child_process';

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Test Author',
  GIT_AUTHOR_EMAIL: 'author@example.com',
  GIT_COMMITTER_NAME: 'Test Author',
  GIT_COMMITTER_EMAIL: 'author@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
};

export function gitEnv(extra = {}) {
  return { ...process.env, ...GIT_ENV, ...extra };
}

/**
 * @returns {Promise<{ root: string, git: (...args: string[]) => string, write: (rel: string, content?: string) => Promise<void>, remove: (rel: string) => Promise<void>, commit: (message: string) => string, cleanup: () => Promise<void> }>}
 */
export async function createGitRepo(prefix = 'sfdt-git-') {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  const git = (...args) =>
    execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], {
      cwd: root,
      env: gitEnv(),
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  git('init', '-q', '-b', 'main');
  return {
    root,
    git,
    write: async (rel, content = '') => {
      const abs = path.join(root, rel);
      await fs.ensureDir(path.dirname(abs));
      await fs.writeFile(abs, content);
    },
    remove: async (rel) => fs.remove(path.join(root, rel)),
    commit: (message) => {
      git('add', '-A');
      git('commit', '-q', '--allow-empty', '-m', message);
      return git('rev-parse', 'HEAD');
    },
    cleanup: async () => fs.remove(root),
  };
}

/** The two files of an Apex class. */
export async function writeApexClass(repo, dir, name, body = `public class ${name} {}`) {
  await repo.write(`${dir}/classes/${name}.cls`, `${body}\n`);
  await repo.write(
    `${dir}/classes/${name}.cls-meta.xml`,
    `<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>68.0</apiVersion><status>Active</status></ApexClass>\n`,
  );
}

/** A CustomLabels file holding the given labels (`{ name: value }`). */
export function customLabelsXml(labels) {
  const body = Object.entries(labels)
    .map(
      ([name, value]) =>
        `    <labels>\n        <fullName>${name}</fullName>\n        <language>en_US</language>\n        <protected>false</protected>\n        <shortDescription>${name}</shortDescription>\n        <value>${value}</value>\n    </labels>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">\n${body}\n</CustomLabels>\n`;
}
