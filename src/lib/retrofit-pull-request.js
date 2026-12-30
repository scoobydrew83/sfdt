import fs from 'node:fs/promises';
import path from 'node:path';
import { execa } from './exec.js';
import { redactSensitiveData } from './audit-logger.js';
import { isGhAvailable } from './github-pr.js';
import { gitIn, identity, readRemote, reasonOf, remoteOf, withOwnIndex } from './git-objects.js';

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

export async function openRetrofitBranch({ cwd, source }) {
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

  const publish = ({ stagePaths, message, warn }) =>
    withOwnIndex(async (env) => {
      const failed = 'The retrofit could not be committed';
      await git.must(failed, ['read-tree', head], { env });
      await git.must(failed, ['add', '--', ...stagePaths], { env });
      const tree = await git.must(failed, ['write-tree'], { env });
      if (tree === (await git.must(failed, ['rev-parse', `${head}^{tree}`]))) return null;
      try {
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
      } finally {
        const restored = await git.run(['read-tree', '-m', '-u', tree, head], { env });
        for (const folder of stagePaths) await fs.mkdir(path.join(cwd, folder), { recursive: true });
        if (restored.failed) warn(`The retrieved files are still in the project, uncommitted: ${reasonOf(restored)}`);
      }
    });

  return { branch, publish };
}
