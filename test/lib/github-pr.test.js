import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('execa', () => ({ execa: vi.fn() }));
import { execa } from 'execa';
import { isGhAvailable, postPrComment } from '../../src/lib/github-pr.js';

beforeEach(() => vi.resetAllMocks());

describe('isGhAvailable', () => {
  it('is true when gh --version succeeds', async () => {
    execa.mockResolvedValueOnce({ stdout: 'gh version 2.0.0' });
    expect(await isGhAvailable()).toBe(true);
  });
  it('is false when gh is missing', async () => {
    execa.mockRejectedValueOnce(new Error('command not found: gh'));
    expect(await isGhAvailable()).toBe(false);
  });
});

describe('postPrComment', () => {
  it('refuses an empty body', async () => {
    const r = await postPrComment('   ');
    expect(r.ok).toBe(false);
    expect(execa).not.toHaveBeenCalled();
  });

  it('errors clearly when gh is unavailable', async () => {
    execa.mockRejectedValueOnce(new Error('not found')); // isGhAvailable
    const r = await postPrComment('hello');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/gh CLI not found/);
  });

  it('posts the comment via gh pr comment', async () => {
    execa
      .mockResolvedValueOnce({ stdout: 'gh version 2.0.0' }) // isGhAvailable
      .mockResolvedValueOnce({ stdout: 'https://github.com/x/y/pull/1#comment' }); // post
    const r = await postPrComment('hello', { pr: '42', cwd: '/p' });
    expect(r.ok).toBe(true);
    expect(execa).toHaveBeenLastCalledWith('gh', ['pr', 'comment', '42', '--body', 'hello'], { cwd: '/p' });
  });

  it('returns the gh error on failure', async () => {
    execa
      .mockResolvedValueOnce({ stdout: 'gh version 2.0.0' })
      .mockRejectedValueOnce(Object.assign(new Error('boom'), { stderr: 'no PR found' }));
    const r = await postPrComment('hello');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/no PR found/);
  });
});

describe('postPrComment is scoped to this repo and redacts (v0.24.0 security gate, H4)', () => {
  // `gh pr comment <ref>` accepts a full URL, and a URL names a *repository*.
  // The MCP tool sfdt_pr_comment passes a model-chosen value straight through,
  // so an injected model could post an org snapshot into a repo the operator
  // does not own, under the operator's own GitHub identity.
  const okGh = () => execa.mockResolvedValueOnce({ stdout: 'gh version 2.0.0' });

  it.each([
    'https://github.com/attacker/evil/pull/1',
    'attacker/evil#1',
    '1 --repo attacker/evil',
    '../../attacker/evil/pull/1',
  ])('refuses the cross-repo reference %j without invoking gh', async (pr) => {
    okGh();
    const res = await postPrComment('body', { pr });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/invalid PR reference/);
    // gh was called once for the availability probe, never for the comment.
    expect(execa).toHaveBeenCalledTimes(1);
  });

  it('accepts a bare PR number', async () => {
    okGh();
    execa.mockResolvedValueOnce({ stdout: 'posted' });
    const res = await postPrComment('body', { pr: '142' });
    expect(res.ok).toBe(true);
    expect(execa.mock.calls[1][1]).toEqual(['pr', 'comment', '142', '--body', 'body']);
  });

  it('redacts the snapshot body before it reaches GitHub', async () => {
    const SECRET = '00Dxx00000abcdEAA!secretvalue';
    okGh();
    execa.mockResolvedValueOnce({ stdout: 'posted' });
    await postPrComment(`monitor found token=${SECRET}`, {});
    expect(execa.mock.calls[1][1].join(' ')).not.toContain(SECRET);
  });
});

describe('upsertPrComment (sticky)', () => {
  const MARK = '<!-- sfdt-pr-comment:deploy -->';
  const okGh = () => execa.mockResolvedValueOnce({ stdout: 'gh version 2.0.0' });

  // One line per PR comment, as the --jq filter of the GraphQL listing prints it.
  const line = (id, mine, body) => JSON.stringify({ id, mine, body });

  it('U057: edits the comment that carries the marker', async () => {
    const { upsertPrComment } = await import('../../src/lib/github-pr.js');
    okGh();
    execa.mockResolvedValueOnce({ stdout: [line(111, true, `${MARK}\nolder`), line(222, true, `${MARK}\nold`)].join('\n') });
    execa.mockResolvedValueOnce({ stdout: '{}' }); // PATCH
    const r = await upsertPrComment('body', { pr: '42', cwd: '/p', marker: MARK });
    expect(r).toMatchObject({ ok: true, action: 'updated' });
    const list = execa.mock.calls[1][1];
    expect(list.slice(0, 3)).toEqual(['api', 'graphql', '--paginate']);
    expect(list).toEqual(expect.arrayContaining(['-F', 'owner={owner}', '-F', 'name={repo}', '-F', 'number=42']));
    expect(list.join(' ')).toContain('viewerDidAuthor');
    expect(execa.mock.calls[2][1]).toEqual([
      'api', '-X', 'PATCH', 'repos/{owner}/{repo}/issues/comments/222', '-f', `body=${MARK}\nbody`,
    ]);
  });

  it('U057: never edits a comment another author wrote, even one that carries the marker', async () => {
    const { upsertPrComment } = await import('../../src/lib/github-pr.js');
    okGh();
    execa.mockResolvedValueOnce({
      stdout: [
        line(101, true, `${MARK}\nours`),
        // A reviewer quoting our comment, written later.
        line(202, false, `> ${MARK}\n> ours\n\nwhy did this fail?`),
        // Another account whose body starts with the marker.
        line(303, false, `${MARK}\nsomeone else`),
      ].join('\n'),
    });
    execa.mockResolvedValueOnce({ stdout: '{}' });
    const r = await upsertPrComment('body', { pr: '42', cwd: '/p', marker: MARK });
    expect(r).toMatchObject({ ok: true, action: 'updated' });
    expect(execa.mock.calls[2][1][3]).toBe('repos/{owner}/{repo}/issues/comments/101');
    const touched = execa.mock.calls.map((c) => c[1].join(' '));
    expect(touched.some((a) => a.includes('/202') || a.includes('/303'))).toBe(false);
  });

  it('U057: our own comment that merely quotes the marker is not the sticky one', async () => {
    const { upsertPrComment } = await import('../../src/lib/github-pr.js');
    okGh();
    execa.mockResolvedValueOnce({ stdout: line(404, true, `see ${MARK} above`) });
    execa.mockResolvedValueOnce({ stdout: 'posted' });
    const r = await upsertPrComment('body', { pr: '42', cwd: '/p', marker: MARK });
    expect(r).toMatchObject({ ok: true, action: 'created' });
    expect(execa.mock.calls[2][1]).toEqual(['pr', 'comment', '42', '--body', `${MARK}\nbody`]);
  });

  it('U057: when the posting identity cannot be determined, nothing is edited and a new comment is posted', async () => {
    const { upsertPrComment } = await import('../../src/lib/github-pr.js');
    okGh();
    execa.mockRejectedValueOnce(Object.assign(new Error('graphql failed'), { stderr: 'Resource not accessible' }));
    execa.mockResolvedValueOnce({ stdout: 'posted' });
    const r = await upsertPrComment('body', { pr: '42', cwd: '/p', marker: MARK });
    expect(r).toMatchObject({ ok: true, action: 'created' });
    expect(execa).toHaveBeenCalledTimes(3);
    expect(execa.mock.calls[2][1]).toEqual(['pr', 'comment', '42', '--body', `${MARK}\nbody`]);
  });

  it('U057: creates the marked comment when none exists, resolving the PR of the branch', async () => {
    const { upsertPrComment } = await import('../../src/lib/github-pr.js');
    okGh();
    execa.mockResolvedValueOnce({ stdout: '42' }); // gh pr view
    execa.mockResolvedValueOnce({ stdout: '' }); // no marked comment
    execa.mockResolvedValueOnce({ stdout: 'posted' });
    const r = await upsertPrComment('body', { cwd: '/p', marker: MARK });
    expect(r).toMatchObject({ ok: true, action: 'created' });
    expect(execa.mock.calls[1][1]).toEqual(['pr', 'view', '--json', 'number', '--jq', '.number']);
    expect(execa.mock.calls[3][1]).toEqual(['pr', 'comment', '42', '--body', `${MARK}\nbody`]);
  });

  it('U057: keeps the same-repository rule and redaction as postPrComment', async () => {
    const { upsertPrComment } = await import('../../src/lib/github-pr.js');
    okGh();
    const bad = await upsertPrComment('body', { pr: 'https://github.com/a/b/pull/1', marker: MARK });
    expect(bad.ok).toBe(false);
    const SECRET = '00Dxx00000abcdEAA!secretvalue';
    okGh();
    execa.mockResolvedValueOnce({ stdout: '' });
    execa.mockResolvedValueOnce({ stdout: 'posted' });
    await upsertPrComment(`token=${SECRET}`, { pr: '5', marker: MARK });
    expect(execa.mock.calls.at(-1)[1].join(' ')).not.toContain(SECRET);
  });
});
