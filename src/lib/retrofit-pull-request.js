import fs from 'node:fs/promises';
import path from 'node:path';
import { execa } from './exec.js';
import { redactSensitiveData } from './audit-logger.js';
import { isGhAvailable } from './github-pr.js';
import { findForceIgnore } from './forceignore.js';
import { gitIn, identity, readRemote, reasonOf, remoteOf } from './git-objects.js';
import { EXCLUDE_NOTHING, createTemporaryFolder, localConfig } from './throwaway-project.js';

const NOT_WITH = { target: '--target', execute: '--execute' };
const MARK = 'Sfdt-Retrofit';

const branchFor = (source) => `sfdt-retrofit/${String(source).replace(/[^a-z0-9_-]/gi, '_')}`;

export function assertPullRequestOptions(options) {
  const clash = Object.keys(NOT_WITH).find((key) => options[key]);
  const flag = clash ? NOT_WITH[clash] : options.commit === false ? '--no-commit' : null;
  if (flag) throw new Error(`--pull-request cannot be combined with ${flag}: it commits the retrofit on a branch of its own and deploys nothing.`);
}

function githubRepo(address) {
  const found =
    /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(address) ??
    /^(?:[^@/:]+@)?([^/:]+\.[^/:]+):([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(address);
  if (!found) return null;
  const [, host, owner, name] = found;
  return host === 'github.com' ? `${owner}/${name}` : `${host}/${owner}/${name}`;
}

async function repoOf(git, remote) {
  if (process.env.GH_REPO) return process.env.GH_REPO;
  const configured = (await git.run(['config', '--get', `remote.${remote}.url`])).stdout ?? '';
  const effective = (await git.run(['remote', 'get-url', remote])).stdout ?? '';
  const repo = githubRepo(configured.trim()) ?? githubRepo(effective.trim());
  if (!repo) throw new Error(`The address of the remote "${remote}" is not a GitHub address. Set GH_REPO to owner/name if it leads to GitHub.`);
  return repo;
}

async function gh(cwd, what, args) {
  const done = await execa('gh', args, { cwd, reject: false, env: { GH_PROMPT_DISABLED: '1' } });
  if (done.failed) throw new Error(`${what}: ${reasonOf(done)}`);
  return done.stdout;
}

async function madeBySfdt(git, commit) {
  const [tree, parents, ...message] = (await git.must('The branch could not be read', ['log', '-1', '--format=%T%n%P%n%B', commit])).split('\n');
  return message.includes(`${MARK}: tree=${tree} base=${parents}`);
}

const isBelow = (folder, file) => {
  const inside = path.relative(folder, file);
  return !inside.startsWith('..') && !path.isAbsolute(inside);
};

async function applyForceIgnore({ ignore, folder, copy, work, placeOf }) {
  for (let dir = work; isBelow(copy, dir); dir = path.dirname(dir)) await fs.rm(path.join(dir, '.forceignore'), { force: true });
  if (ignore) await fs.copyFile(ignore, placeOf(ignore));
  else await fs.writeFile(path.join(folder, '.forceignore'), EXCLUDE_NOTHING);
}

function withoutSparseCheckout() {
  const count = Number(process.env.GIT_CONFIG_COUNT) || 0;
  // GUARD(test: test/integration/retrofit-pull-request.test.js::G10: never commits what a link named): with a sparse checkout git drops the skip-worktree mark of a file that is there, and would commit it
  return { GIT_CONFIG_COUNT: String(count + 1), [`GIT_CONFIG_KEY_${count}`]: 'core.sparseCheckout', [`GIT_CONFIG_VALUE_${count}`]: 'false' };
}

async function checkOutCopy({ git, cwd, head, stagePaths }) {
  const top = await fs.realpath(await git.must('The repository could not be read', ['rev-parse', '--show-toplevel']));
  const project = await fs.realpath(cwd);
  const { folder, sfIn, remove } = await createTemporaryFolder('sfdt-retrofit-');
  const ignore = findForceIgnore(project);
  const outermost = ignore && !isBelow(top, ignore) ? path.dirname(ignore) : path.dirname(top);
  const placeOf = (original) => path.join(folder, path.relative(outermost, original));
  const copy = placeOf(top);
  try {
    const failed = 'A temporary checkout could not be made';
    const gitDir = await git.must(failed, ['rev-parse', '--absolute-git-dir']);
    const env = { GIT_DIR: gitDir, GIT_WORK_TREE: copy, GIT_INDEX_FILE: path.join(folder, '.sfdt-index'), ...withoutSparseCheckout() };
    await fs.mkdir(copy, { recursive: true });
    const inCopy = gitIn(copy);
    await inCopy.must(failed, ['read-tree', head], { env });
    await inCopy.must(failed, ['checkout-index', '--all', '--index', '--quiet'], { env });
    const work = placeOf(project);
    for (const source of stagePaths) {
      await fs.mkdir(path.join(work, source), { recursive: true });
      const place = path.relative(copy, await fs.realpath(path.join(work, source)));
      if (place.startsWith('..') || path.isAbsolute(place)) {
        throw new Error(`"${source}" is a link that leads out of the repository, so --pull-request cannot retrieve into it.`);
      }
    }
    for (const store of ['.sf', '.sfdx']) await fs.rm(path.join(work, store), { recursive: true, force: true });
    await fs.mkdir(path.join(work, '.sf'));
    await fs.writeFile(path.join(work, '.sf', 'config.json'), JSON.stringify(await localConfig(project)));
    await fs.rm(path.join(work, 'sfdx-project.json'), { force: true });
    await fs.copyFile(path.join(project, 'sfdx-project.json'), path.join(work, 'sfdx-project.json'));
    await applyForceIgnore({ ignore, folder, copy, work, placeOf });
    // GUARD(test: test/integration/retrofit-pull-request.test.js::G10: never commits what a link named): the files placed above can hold the content of a file outside the repository, and the commit would publish it
    const replaced = await inCopy.must(failed, ['diff-files', '--name-only', '-z'], { env });
    await inCopy.must(failed, ['update-index', '--skip-worktree', '-z', '--stdin'], { env, input: replaced });
    return { work, env, sf: (args, options) => sfIn(work, args, options), close: remove };
  } catch (err) {
    await remove();
    throw err;
  }
}

export const sourceOnly = (stagePaths) => [...stagePaths, ':(exclude).sf', ':(exclude).sfdx'];

export async function openRetrofitBranch({ cwd, source, stagePaths }) {
  const git = gitIn(cwd);
  const branch = branchFor(source);
  const ref = `refs/heads/${branch}`;
  if (!(await isGhAvailable())) throw new Error('--pull-request needs the GitHub CLI (gh). Install it and sign in with: gh auth login');

  const base = (await git.run(['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout?.trim();
  if (!base) throw new Error('--pull-request opens the pull request into the current branch, and the repository is not on a branch.');
  if (base === branch) throw new Error(`"${branch}" is checked out. Check out the branch that the pull request should go into.`);
  const remote = await remoteOf(git);
  if (!remote) throw new Error('--pull-request needs a remote: the repository has no "origin" and not exactly one other remote.');
  const repo = await repoOf(git, remote);

  const head = await git.commitAt('HEAD');
  const fetchTip = async (name) => {
    const { tip } = await readRemote(git, remote, `refs/heads/${name}`);
    if (tip) await git.must(`"${name}" could not be fetched from ${remote}`, ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', remote, `refs/heads/${name}`]);
    return tip;
  };
  const baseTip = await fetchTip(base);
  if (!head || !baseTip || !(await git.isAncestor(head, baseTip))) {
    throw new Error(`"${base}" has commits that are not on ${remote}, and the pull request would contain them. Push them first.`);
  }
  const tip = await fetchTip(branch);
  if (tip && !(await git.isAncestor(tip, head)) && !(await madeBySfdt(git, tip))) {
    throw new Error(`"${branch}" on ${remote} holds a commit that sfdt did not make, and the retrofit would replace it. Merge or close its pull request and delete the branch first.`);
  }

  const listed = await gh(cwd, 'The pull requests could not be read', [
    'pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--json', 'number,url,baseRefName,isCrossRepository',
  ]);
  const open = JSON.parse(listed || '[]').find((pr) => !pr.isCrossRepository) ?? null;
  if (open && open.baseRefName !== base) {
    throw new Error(`The open pull request ${open.url} of "${branch}" goes into "${open.baseRefName}", not into "${base}". Merge or close it first.`);
  }

  const push = async (commit) => {
    const pushed = await git.run(['push', '--quiet', '--recurse-submodules=no', `--force-with-lease=${ref}:${tip ?? ''}`, remote, `${commit}:${ref}`]);
    if (pushed.failed) throw new Error(`The retrofit could not be pushed to "${branch}": ${reasonOf(pushed)}`);
  };

  const { work, env, sf, close } = await checkOutCopy({ git, cwd, head, stagePaths });

  const publish = async ({ message }) => {
    const failed = 'The retrofit could not be committed';
    const copy = gitIn(work);
    for (const folder of stagePaths) await fs.mkdir(path.join(work, folder), { recursive: true });
    await copy.must(failed, ['add', '--', ...stagePaths], { env });
    await copy.must(failed, ['reset', '--quiet', head, '--', '.sf', '.sfdx'], { env });
    const tree = await copy.must(failed, ['write-tree'], { env });
    if (tree === (await git.must(failed, ['rev-parse', `${head}^{tree}`]))) return null;
    const alreadyThere = tip && tree === (await git.must(failed, ['rev-parse', `${tip}^{tree}`])) && (await git.commitAt(`${tip}^`)) === head;
    const sha = alreadyThere
      ? tip
      : await git.must(failed, ['commit-tree', tree, '-p', head, '-F', '-'], {
          env: await identity(git, 'sfdt retrofit'),
          input: `${message.trimEnd()}\n\n${MARK}: tree=${tree} base=${head}\n`,
        });
    if (!alreadyThere) await push(sha);
    if (open) return { action: alreadyThere ? 'unchanged' : 'updated', branch, base, url: open.url, sha };
    const body =
      `Metadata retrieved from the org \`${source}\` with \`sfdt retrofit --pull-request\`.\n\n` +
      'The next run replaces the commit on this branch, unless the branch holds a commit that sfdt did not make.';
    const created = await gh(cwd, `"${branch}" is pushed, but the pull request could not be opened`, [
      'pr', 'create', '--repo', repo, '--head', branch, '--base', base, '--title', redactSensitiveData(message.split('\n')[0]), '--body', redactSensitiveData(body),
    ]);
    return { action: 'created', branch, base, url: created.trim().split('\n').at(-1), sha };
  };

  return { branch, work, env, sf, openUrl: open?.url ?? null, publish, close };
}
