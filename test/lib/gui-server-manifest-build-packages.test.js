import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import path from 'path';

vi.mock('../../src/lib/update-checker.js', async (importActual) => ({
  ...(await importActual()),
  fetchLatestVersion: vi.fn().mockResolvedValue('1.0.0'),
}));

import request from 'supertest';
import { createGuiApp } from '../../src/lib/gui-server/index.js';
import { createGitRepo, writeApexClass } from '../helpers/git-repo.js';

let repo;
let app;
let csrf;
let base;

const build = (body) => request(app).post('/api/manifest/build').set('X-SFDT-CSRF', csrf).send(body);
const members = (xml) => [...xml.matchAll(/<members>([^<]+)<\/members>/g)].map((m) => m[1]);

beforeAll(async () => {
  repo = await createGitRepo('sfdt-gui-build-packages-');
  const dirs = ['force-app', 'packages/b'];
  await repo.write('sfdx-project.json', `${JSON.stringify({ packageDirectories: dirs.map((p, i) => ({ path: p, default: i === 0 })) })}\n`);
  await writeApexClass(repo, 'force-app/main/default', 'Billing');
  await writeApexClass(repo, 'force-app/main/default', 'Moved');
  await writeApexClass(repo, 'packages/b/main/default', 'Ledger');
  await writeApexClass(repo, 'packages/b/main/default', 'Gone');
  base = repo.commit('base');

  await writeApexClass(repo, 'force-app/main/default', 'Invoice');
  await writeApexClass(repo, 'packages/b/main/default', 'Journal');
  await writeApexClass(repo, 'packages/not-a-package/main/default', 'Stray');
  await repo.remove('packages/b/main/default/classes/Gone.cls');
  await repo.remove('packages/b/main/default/classes/Gone.cls-meta.xml');
  for (const file of ['Moved.cls', 'Moved.cls-meta.xml']) {
    repo.git('mv', `force-app/main/default/classes/${file}`, `packages/b/main/default/classes/${file}`);
  }
  repo.commit('change both packages');

  app = createGuiApp(configFor(dirs), '0.0.0-test', 7654);
  csrf = (await request(app).get('/api/csrf-token')).body.token;
});

function configFor(dirs) {
  return {
    _projectRoot: repo.root,
    _configDir: path.join(repo.root, '.sfdt'),
    projectName: 'Two packages',
    defaultOrg: 'dev',
    sourceApiVersion: '68.0',
    defaultSourcePath: 'force-app/main/default',
    manifestDir: 'manifest/release',
    logDir: path.join(repo.root, 'logs'),
    features: {},
    packageDirectories: dirs.map((p, i) => ({
      path: p,
      default: i === 0,
      absolutePath: path.join(repo.root, p),
      name: p.split('/').at(-1),
    })),
  };
}

afterAll(async () => {
  await app?.cleanup?.();
  await repo?.cleanup();
});

describe('POST /api/manifest/build reads every package directory', () => {
  it('I153: the changes of the second package, its deletion and a move between packages are in the build', async () => {
    const res = await build({ base, head: 'HEAD' });

    expect(res.status).toBe(200);
    expect(members(res.body.xml)).toEqual(['Invoice', 'Journal', 'Moved']);
    expect(res.body.addCount).toBe(3);
    expect(res.body.delCount).toBe(1);
    expect(res.body.notDeleted).toEqual([]);
  });

  it('I153: one named package gives its own changes only', async () => {
    const res = await build({ base, head: 'HEAD', package: 'b' });

    expect(res.status).toBe(200);
    expect(members(res.body.xml)).toEqual(['Journal', 'Moved']);
    expect(res.body.delCount).toBe(1);
  });

  it('I153: a package directory outside the project is left out, and the build says so in warnings', async () => {
    const other = createGuiApp(configFor(['force-app', '../shared', 'packages/b']), '0.0.0-test', 7654);
    try {
      const token = (await request(other).get('/api/csrf-token')).body.token;
      const res = await request(other).post('/api/manifest/build').set('X-SFDT-CSRF', token).send({ base, head: 'HEAD' });

      expect(res.status).toBe(200);
      expect(members(res.body.xml)).toEqual(['Invoice', 'Journal', 'Moved']);
      expect(res.body.warnings).toEqual([
        'The package directory "../shared" is outside the project folder: changes there are not compared, and components it holds are not deleted.',
      ]);
      expect(res.body.delCount).toBe(0);
      expect(res.body.notDeleted).toEqual([
        {
          type: 'ApexClass',
          member: 'Gone',
          code: 'source-unlisted',
          reason: 'git cannot list the package directory "../shared" at HEAD, so whether it still holds this component is not known',
          path: null,
        },
      ]);
      expect((await build({ base, head: 'HEAD' })).body.warnings).toEqual([]);

      const only = await request(other).post('/api/manifest/build').set('X-SFDT-CSRF', token).send({ base, head: 'HEAD', package: 'shared' });
      expect(only.status).toBe(400);
      expect(only.body.error).toMatch(/No package directory to compare is inside the project folder .*"\.\.\/shared" is outside it\./);
    } finally {
      await other.cleanup?.();
    }
  });
});
