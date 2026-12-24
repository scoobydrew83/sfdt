// For unit tests that stub git instead of running it. The manifest engine
// reads the file list of both refs of a diff (`git ls-tree`) and refuses to
// work without it, so a stubbed diff needs lists that agree with it.
import { parseNameStatus } from '../../src/lib/metadata-mapper.js';

const withNeighbours = (paths) => {
  const out = new Set(paths);
  // `Foo.cls-meta.xml` implies `Foo.cls`, as a real tree would hold both.
  for (const p of paths) if (p.endsWith('-meta.xml')) out.add(p.slice(0, -'-meta.xml'.length));
  return [...out];
};

/**
 * The smallest file lists that fit a `git diff --name-status` output: added,
 * changed and renamed-to paths at the head ref, deleted and renamed-from paths
 * at the base ref.
 *
 * @param {string} diffOutput - Lines or `-z` fields
 * @returns {{ head: string[], base: string[] }}
 */
export function refFilesOfDiff(diffOutput) {
  const head = [];
  const base = [];
  for (const entry of parseNameStatus(diffOutput || '')) {
    if (entry.status === 'D') base.push(entry.path);
    else head.push(entry.path);
    if (entry.status === 'R' && entry.oldPath) base.push(entry.oldPath);
  }
  return { head: withNeighbours(head), base: withNeighbours(base) };
}

/**
 * An `execa` implementation for every git call a test did not queue an answer
 * for. `git ls-tree` is answered from the most recent stubbed
 * `git diff --name-status`; anything else fails, as git does for a path or a
 * ref that is not there.
 *
 * @param {import('vitest').Mock} execaMock - The mocked `execa`
 */
export function gitAnswersFromStubbedDiff(execaMock) {
  return async (command, args = []) => {
    const notStubbed = { exitCode: 1, stdout: '', stderr: 'not stubbed' };
    if (command !== 'git' || args[0] !== 'ls-tree') return notStubbed;
    const { calls, results } = execaMock.mock;
    let index = -1;
    for (let i = calls.length - 1; i >= 0; i--) {
      if (calls[i][0] === 'git' && calls[i][1]?.[0] === 'diff' && calls[i][1].includes('--name-status')) {
        index = i;
        break;
      }
    }
    if (index < 0) return notStubbed;
    const diff = await results[index].value;
    const diffArgs = calls[index][1];
    const refs = diffArgs.slice(1, diffArgs.indexOf('--')).filter((a) => !a.startsWith('-'));
    const headRef = refs[refs.length - 1];
    const ref = args[args.indexOf('--') - 1];
    const lists = refFilesOfDiff(diff?.stdout ?? '');
    const files = ref === headRef ? lists.head : lists.base;
    return { exitCode: 0, stdout: files.map((f) => `${f}\0`).join(''), stderr: '' };
  };
}
