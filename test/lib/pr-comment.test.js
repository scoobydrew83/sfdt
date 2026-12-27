import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/lib/github-pr.js', () => ({ postPrComment: vi.fn(), upsertPrComment: vi.fn() }));
import { postPrComment } from '../../src/lib/github-pr.js';
import { detectPrHost, postHostComment } from '../../src/lib/pr-comment.js';

const GITLAB_ENV = {
  GITLAB_CI: 'true',
  CI_API_V4_URL: 'https://gitlab.example.com/api/v4',
  CI_PROJECT_ID: '1234',
  CI_MERGE_REQUEST_IID: '7',
  SFDT_GITLAB_TOKEN: 'glpat-PLACEHOLDER',
};
const AZURE_ENV = {
  TF_BUILD: 'True',
  SYSTEM_COLLECTIONURI: 'https://dev.azure.com/example-org/',
  SYSTEM_TEAMPROJECTID: 'project-guid',
  BUILD_REPOSITORY_ID: 'repo-guid',
  SYSTEM_PULLREQUEST_PULLREQUESTID: '42',
  SYSTEM_ACCESSTOKEN: 'azure-job-token-PLACEHOLDER',
};
const BITBUCKET_ENV = {
  BITBUCKET_BUILD_NUMBER: '99',
  BITBUCKET_WORKSPACE: 'example-ws',
  BITBUCKET_REPO_SLUG: 'example-repo',
  BITBUCKET_PR_ID: '5',
  SFDT_BITBUCKET_TOKEN: 'bb-PLACEHOLDER',
};

let fetchMock;
function respond(status, json = {}, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    json: async () => json,
    text: async () => JSON.stringify(json),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('detectPrHost', () => {
  it('U056: names the git host from each CI job environment', () => {
    expect(detectPrHost(GITLAB_ENV)).toBe('gitlab');
    expect(detectPrHost(AZURE_ENV)).toBe('azure');
    expect(detectPrHost(BITBUCKET_ENV)).toBe('bitbucket');
    expect(detectPrHost({ GITHUB_ACTIONS: 'true' })).toBe('github');
    expect(detectPrHost({})).toBe('github');
  });
});

describe('postHostComment back ends', () => {
  it('U056: GitHub keeps going through the gh CLI', async () => {
    postPrComment.mockResolvedValue({ ok: true, stdout: 'posted' });
    const r = await postHostComment('hello', { host: 'github', pr: '3', cwd: '/p', env: {} });
    expect(r.ok).toBe(true);
    expect(postPrComment).toHaveBeenCalledWith('hello', { pr: '3', cwd: '/p' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('U056: GitLab posts a merge request note with the project access token', async () => {
    fetchMock.mockResolvedValueOnce(respond(201, { id: 11 }));
    const r = await postHostComment('hello', { env: GITLAB_ENV });
    expect(r).toMatchObject({ ok: true, host: 'gitlab', action: 'created' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://gitlab.example.com/api/v4/projects/1234/merge_requests/7/notes');
    expect(init.method).toBe('POST');
    expect(init.headers['PRIVATE-TOKEN']).toBe('glpat-PLACEHOLDER');
    expect(JSON.parse(init.body)).toEqual({ body: 'hello' });
    expect(init.redirect).toBe('manual');
  });

  it('U056: GitLab without SFDT_GITLAB_TOKEN says why the job token is not enough, and sends nothing', async () => {
    const { SFDT_GITLAB_TOKEN, ...env } = GITLAB_ENV;
    const r = await postHostComment('hello', { env: { ...env, CI_JOB_TOKEN: 'job' } });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/SFDT_GITLAB_TOKEN/);
    expect(r.error).toMatch(/CI_JOB_TOKEN/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('U056: Azure DevOps opens a pull request thread with the job access token', async () => {
    fetchMock.mockResolvedValueOnce(respond(200, { id: 8, comments: [{ id: 1 }] }));
    const r = await postHostComment('hello', { env: AZURE_ENV });
    expect(r).toMatchObject({ ok: true, host: 'azure', action: 'created' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://dev.azure.com/example-org/project-guid/_apis/git/repositories/repo-guid/pullRequests/42/threads?api-version=7.1',
    );
    expect(init.headers.Authorization).toBe('Bearer azure-job-token-PLACEHOLDER');
    expect(JSON.parse(init.body)).toEqual({
      comments: [{ parentCommentId: 0, content: 'hello', commentType: 1 }],
      status: 1,
    });
  });

  it('U056: Azure DevOps without SYSTEM_ACCESSTOKEN names the env mapping it needs', async () => {
    const { SYSTEM_ACCESSTOKEN, ...env } = AZURE_ENV;
    const r = await postHostComment('hello', { env });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/SYSTEM_ACCESSTOKEN: \$\(System\.AccessToken\)/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('U056: Bitbucket posts a pull request comment with the repository access token', async () => {
    fetchMock.mockResolvedValueOnce(respond(201, { id: 77 }));
    const r = await postHostComment('hello', { env: BITBUCKET_ENV });
    expect(r).toMatchObject({ ok: true, host: 'bitbucket', action: 'created' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.bitbucket.org/2.0/repositories/example-ws/example-repo/pullrequests/5/comments');
    expect(init.headers.Authorization).toBe('Bearer bb-PLACEHOLDER');
    expect(JSON.parse(init.body)).toEqual({ content: { raw: 'hello' } });
  });

  it('U056: --pr overrides the CI value but must be a bare number', async () => {
    fetchMock.mockResolvedValueOnce(respond(201, { id: 1 }));
    await postHostComment('hello', { env: BITBUCKET_ENV, pr: '9' });
    expect(fetchMock.mock.calls[0][0]).toContain('/pullrequests/9/comments');
    const bad = await postHostComment('hello', { env: BITBUCKET_ENV, pr: '9/../../other' });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/PR number/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('U056: refuses to run outside a merge request pipeline', async () => {
    const { CI_MERGE_REQUEST_IID, ...env } = GITLAB_ENV;
    const r = await postHostComment('hello', { env });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/CI_MERGE_REQUEST_IID/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('U056: refuses a non-https API base and does not follow redirects', async () => {
    const insecure = await postHostComment('hello', { env: { ...GITLAB_ENV, CI_API_V4_URL: 'http://gitlab.example.com/api/v4' } });
    expect(insecure.ok).toBe(false);
    expect(insecure.error).toMatch(/https/);
    fetchMock.mockResolvedValueOnce(respond(307, {}, { location: 'https://elsewhere.example' }));
    const redirected = await postHostComment('hello', { env: GITLAB_ENV });
    expect(redirected.ok).toBe(false);
    expect(redirected.error).toMatch(/redirect/);
  });

  it('U056: redacts the body and never echoes the token in an error', async () => {
    const SECRET = '00Dxx00000abcdEAA!secretvalue';
    fetchMock.mockResolvedValueOnce(respond(201, { id: 1 }));
    await postHostComment(`monitor found token=${SECRET}`, { env: AZURE_ENV });
    expect(fetchMock.mock.calls[0][1].body).not.toContain(SECRET);
    fetchMock.mockResolvedValueOnce(respond(401, { message: 'Bearer azure-job-token-PLACEHOLDER rejected' }));
    const r = await postHostComment('x', { env: AZURE_ENV });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/401/);
    expect(r.error).not.toContain('azure-job-token-PLACEHOLDER');
  });
});

describe('sticky comments', () => {
  const MARK = '<!-- sfdt-pr-comment:deploy -->';
  const GITLAB_ME = respond(200, { id: 50, username: 'project_1234_bot' });
  const AZURE_ME = respond(200, { authenticatedUser: { id: 'build-service-guid' } });
  const BITBUCKET_ME = respond(200, { uuid: '{bot-uuid}' });
  const methods = () => fetchMock.mock.calls.map(([url, init]) => `${init.method} ${url}`);

  it('U057: GitLab updates the note that carries the marker instead of adding one', async () => {
    fetchMock
      .mockResolvedValueOnce(GITLAB_ME)
      .mockResolvedValueOnce(respond(200, [{ id: 3, body: 'unrelated', author: { id: 50 } }, { id: 9, body: `${MARK}\nold`, author: { id: 50 } }]))
      .mockResolvedValueOnce(respond(200, { id: 9 }));
    const r = await postHostComment('new run', { env: GITLAB_ENV, stickyKey: 'deploy' });
    expect(r).toMatchObject({ ok: true, action: 'updated', id: 9 });
    expect(fetchMock.mock.calls[0][0]).toBe('https://gitlab.example.com/api/v4/user');
    const [url, init] = fetchMock.mock.calls[2];
    expect(url).toBe('https://gitlab.example.com/api/v4/projects/1234/merge_requests/7/notes/9');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body).body).toBe(`${MARK}\nnew run`);
  });

  it('U057: GitLab never edits a later note from another author that quotes the marker', async () => {
    fetchMock
      .mockResolvedValueOnce(GITLAB_ME)
      .mockResolvedValueOnce(
        respond(200, [
          { id: 9, body: `${MARK}\nours`, author: { id: 50 } },
          { id: 12, body: `${MARK}\nquoted by a maintainer`, author: { id: 77 } },
          { id: 13, body: `> ${MARK}\n> ours`, author: { id: 77 } },
        ]),
      )
      .mockResolvedValueOnce(respond(200, { id: 9 }));
    const r = await postHostComment('new run', { env: GITLAB_ENV, stickyKey: 'deploy' });
    expect(r).toMatchObject({ ok: true, action: 'updated', id: 9 });
    expect(methods().filter((m) => !m.startsWith('GET'))).toEqual([
      'PUT https://gitlab.example.com/api/v4/projects/1234/merge_requests/7/notes/9',
    ]);
  });

  it('U057: GitLab only takes a note whose body starts with the marker', async () => {
    fetchMock
      .mockResolvedValueOnce(GITLAB_ME)
      .mockResolvedValueOnce(respond(200, [{ id: 9, body: `see ${MARK}`, author: { id: 50 } }]))
      .mockResolvedValueOnce(respond(201, { id: 10 }));
    const r = await postHostComment('mine', { env: GITLAB_ENV, stickyKey: 'deploy' });
    expect(r).toMatchObject({ ok: true, action: 'created', id: 10 });
    expect(fetchMock.mock.calls[2][1].method).toBe('POST');
  });

  it('U057: the first run creates the comment, marked for the next run', async () => {
    fetchMock
      .mockResolvedValueOnce(BITBUCKET_ME)
      .mockResolvedValueOnce(respond(200, { values: [] }))
      .mockResolvedValueOnce(respond(201, { id: 4 }));
    const r = await postHostComment('first', { env: BITBUCKET_ENV, stickyKey: 'deploy' });
    expect(r).toMatchObject({ ok: true, action: 'created' });
    expect(fetchMock.mock.calls[2][1].method).toBe('POST');
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ content: { raw: `${MARK}\nfirst` } });
  });

  it('U057: Bitbucket updates its own comment and never a later one from another user that carries the marker', async () => {
    fetchMock
      .mockResolvedValueOnce(BITBUCKET_ME)
      .mockResolvedValueOnce(
        respond(200, {
          values: [
            { id: 30, content: { raw: `${MARK}\nours` }, user: { uuid: '{bot-uuid}' } },
            { id: 31, content: { raw: `${MARK}\nquoted` }, user: { uuid: '{reviewer-uuid}' } },
          ],
        }),
      )
      .mockResolvedValueOnce(respond(200, { id: 30 }));
    const r = await postHostComment('again', { env: BITBUCKET_ENV, stickyKey: 'deploy' });
    expect(r).toMatchObject({ ok: true, action: 'updated', id: 30 });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.bitbucket.org/2.0/user');
    expect(methods().filter((m) => !m.startsWith('GET'))).toEqual([
      'PUT https://api.bitbucket.org/2.0/repositories/example-ws/example-repo/pullrequests/5/comments/30',
    ]);
  });

  it('Bitbucket never follows a next page on another host, because the token goes with it', async () => {
    fetchMock
      .mockResolvedValueOnce(BITBUCKET_ME)
      .mockResolvedValueOnce(respond(200, { values: [], next: 'https://attacker.example/2.0/page2' }))
      .mockResolvedValue(respond(201, { id: 4, values: [] }));
    await postHostComment('first', { env: BITBUCKET_ENV, stickyKey: 'deploy' });
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).host)).not.toContain('attacker.example');
  });

  it('U057: Azure DevOps patches the first comment of the marked thread', async () => {
    fetchMock
      .mockResolvedValueOnce(AZURE_ME)
      .mockResolvedValueOnce(
        respond(200, { value: [{ id: 21, comments: [{ id: 1, content: `${MARK}\nold`, author: { id: 'build-service-guid' } }] }] }),
      )
      .mockResolvedValueOnce(respond(200, {}));
    const r = await postHostComment('again', { env: AZURE_ENV, stickyKey: 'deploy' });
    expect(r.action).toBe('updated');
    expect(fetchMock.mock.calls[0][0]).toBe('https://dev.azure.com/example-org/_apis/connectionData');
    expect(fetchMock.mock.calls[2][0]).toBe(
      'https://dev.azure.com/example-org/project-guid/_apis/git/repositories/repo-guid/pullRequests/42/threads/21/comments/1?api-version=7.1',
    );
    expect(fetchMock.mock.calls[2][1].method).toBe('PATCH');
  });

  it('U057: Azure DevOps never edits a later thread from another user that carries the marker', async () => {
    fetchMock
      .mockResolvedValueOnce(AZURE_ME)
      .mockResolvedValueOnce(
        respond(200, {
          value: [
            { id: 21, comments: [{ id: 1, content: `${MARK}\nours`, author: { id: 'build-service-guid' } }] },
            { id: 22, comments: [{ id: 1, content: `${MARK}\nquoted`, author: { id: 'reviewer-guid' } }] },
          ],
        }),
      )
      .mockResolvedValueOnce(respond(200, {}));
    const r = await postHostComment('again', { env: AZURE_ENV, stickyKey: 'deploy' });
    expect(r.action).toBe('updated');
    expect(methods().filter((m) => !m.startsWith('GET'))).toEqual([
      'PATCH https://dev.azure.com/example-org/project-guid/_apis/git/repositories/repo-guid/pullRequests/42/threads/21/comments/1?api-version=7.1',
    ]);
  });

  it.each([
    ['gitlab', GITLAB_ENV, [{ id: 9, body: `${MARK}\nold`, author: { id: 50 } }]],
    ['azure', AZURE_ENV, { value: [{ id: 21, comments: [{ id: 1, content: `${MARK}\nold`, author: { id: 'x' } }] }] }],
    ['bitbucket', BITBUCKET_ENV, { values: [{ id: 30, content: { raw: `${MARK}\nold` }, user: { uuid: '{x}' } }] }],
  ])('U057: %s: when the posting identity cannot be determined, nothing is edited and a new comment is posted', async (host, env, listing) => {
    fetchMock.mockImplementation(async (url, init) => {
      if (/\/user$|connectionData$/.test(url)) return respond(403, {});
      if (init.method === 'GET') return respond(200, listing);
      return respond(201, { id: 99 });
    });
    const r = await postHostComment('mine', { env, stickyKey: 'deploy' });
    expect(r).toMatchObject({ ok: true, host, action: 'created', id: 99 });
    expect(methods().filter((m) => !m.startsWith('GET')).every((m) => m.startsWith('POST'))).toBe(true);
  });

  it('U057: when our marked comment cannot be edited, a new one is posted', async () => {
    fetchMock
      .mockResolvedValueOnce(GITLAB_ME)
      .mockResolvedValueOnce(respond(200, [{ id: 9, body: `${MARK}\nours`, author: { id: 50 } }]))
      .mockResolvedValueOnce(respond(403, {}))
      .mockResolvedValueOnce(respond(201, { id: 10 }));
    const r = await postHostComment('mine', { env: GITLAB_ENV, stickyKey: 'deploy' });
    expect(r).toMatchObject({ ok: true, action: 'created', id: 10 });
  });

  it('U057: GitHub sticky comments go through the gh upsert', async () => {
    const { upsertPrComment } = await import('../../src/lib/github-pr.js');
    upsertPrComment.mockResolvedValue({ ok: true, action: 'updated' });
    const r = await postHostComment('x', { host: 'github', stickyKey: 'deploy', cwd: '/p', env: {} });
    expect(r).toMatchObject({ ok: true, host: 'github', action: 'updated' });
    expect(upsertPrComment).toHaveBeenCalledWith('x', { pr: undefined, cwd: '/p', marker: MARK });
  });
});

describe('GitHub pull_request workflows', () => {
  it('U058: takes the PR number from GITHUB_REF, since the checkout is a detached merge commit', async () => {
    postPrComment.mockResolvedValue({ ok: true });
    await postHostComment('x', { cwd: '/p', env: { GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/pull/314/merge' } });
    expect(postPrComment).toHaveBeenCalledWith('x', { pr: '314', cwd: '/p' });
    await postHostComment('x', { cwd: '/p', env: { GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/main' } });
    expect(postPrComment).toHaveBeenLastCalledWith('x', { pr: undefined, cwd: '/p' });
  });
});
