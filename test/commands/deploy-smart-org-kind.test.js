/**
 * `sfdt deploy --smart`: the test level follows what the org says it is (#130).
 *
 * Before #130 sfdt read `isSandbox` from `sf org display --json`, which does not
 * hold it, so every org counted as production and a smart deploy always ran
 * `RunLocalTests`. The org is now asked (`Organization.IsSandbox`): a sandbox or
 * scratch org gets the test level of the delta, production keeps `RunLocalTests`.
 *
 * The real CLI runs in a temporary git project whose delta adds one layout (no
 * Apex, no flow), with a fake `sf` first on PATH. The org's answer is a fixture
 * of test/fixtures/sf-2.161.16 (see its README); no org is involved. Every run
 * is a validation (`--dry-run`): nothing is deployed even by the fake.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SFDT = path.join(ROOT, 'bin', 'sfdt.js');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');

const ORG = {
  sandbox: ['data-query-organization-sandbox.json', 0],
  production: ['data-query-organization-production.json', 0],
  // An alias the Salesforce CLI cannot ask.
  unknown: ['data-query-no-org.json', 2],
};

const FAKE_SF = `#!/bin/bash
{ for a in "$@"; do printf '[%s]' "$a"; done; echo; } >> "$SF_LOG"
case "$1 $2 $3" in
  "data query "*)
    cat "$FAKE_ORG_ANSWER"
    exit "\${FAKE_ORG_ANSWER_EXIT:-0}"
    ;;
  "project deploy validate")
    cat "${path.join(FIXTURES, 'project-deploy-validate-succeeded.json')}"
    ;;
  "project deploy start")
    cat "${path.join(FIXTURES, 'project-deploy-start-dry-run-succeeded.json')}"
    ;;
  *)
    echo '{"status":1,"name":"NotHandled","message":"fake sf: not handled"}'
    exit 1
    ;;
esac
exit 0
`;

describe('deploy --smart: the test level follows the org', () => {
  let dir;
  let bin;
  let log;

  beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-smart-kind-')));
    bin = path.join(dir, 'bin');
    log = path.join(dir, 'sf.log');
    const project = path.join(dir, 'project');
    const write = (name, content) => {
      fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
      fs.writeFileSync(path.join(project, name), content);
    };
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(dir, 'home'));
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
    write('sfdx-project.json', JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' }));
    write('.sfdt/config.json', JSON.stringify({ defaultOrg: 'target', features: {} }));
    write('.gitignore', 'logs/\n');
    write('force-app/main/default/classes/Keep.cls', 'public class Keep {}\n');
    write(
      'force-app/main/default/classes/Keep.cls-meta.xml',
      '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>\n',
    );
    // git runs in the temporary project and nowhere else.
    if (!project.startsWith(fs.realpathSync(os.tmpdir()) + path.sep) || project.startsWith(ROOT)) {
      throw new Error(`refusing to run git outside a temporary project: ${project}`);
    }
    const git = (...a) => {
      const r = spawnSync('git', a, { cwd: project, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${a.join(' ')} failed: ${r.stderr}`);
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'test');
    git('config', 'commit.gpgsign', 'false');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'feat');
    write(
      'force-app/main/default/layouts/Account-Example Layout.layout-meta.xml',
      '<?xml version="1.0" encoding="UTF-8"?>\n<Layout xmlns="http://soap.sforce.com/2006/04/metadata"></Layout>\n',
    );
    git('add', '-A');
    git('commit', '-q', '-m', 'feat');
    // A second delta: it only deletes the Apex class.
    git('checkout', '-q', '-b', 'gone', 'main');
    git('rm', '-q', 'force-app/main/default/classes/Keep.cls', 'force-app/main/default/classes/Keep.cls-meta.xml');
    git('commit', '-q', '-m', 'gone');
  }, 60_000);

  afterAll(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => fs.rmSync(log, { force: true }));

  function smart(org, extra = [], { json = true } = {}) {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && !k.startsWith('FAKE_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    const [answer, answerExit] = ORG[org];
    const res = spawnSync(
      process.execPath,
      [SFDT, 'deploy', '--smart', '--dry-run', '--skip-preflight', '--delta-base', 'main', '--delta-head', 'feat', ...(json ? ['--json'] : []), ...extra],
      {
        cwd: path.join(dir, 'project'),
        encoding: 'utf8',
        input: '',
        timeout: 60000,
        env: {
          ...clean,
          PATH: `${bin}:${process.env.PATH}`,
          HOME: path.join(dir, 'home'),
          NO_COLOR: '1',
          SFDT_NON_INTERACTIVE: 'true',
          SF_LOG: log,
          FAKE_ORG_ANSWER: path.join(FIXTURES, answer),
          FAKE_ORG_ANSWER_EXIT: String(answerExit),
        },
      },
    );
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    let envelope = null;
    try {
      envelope = JSON.parse(res.stdout);
    } catch {
      // left null: the assertions show stdout
    }
    return {
      status: res.status,
      stdout: res.stdout,
      stderr: res.stderr,
      result: envelope?.result ?? null,
      orgQuestions: calls.filter((l) => l.startsWith('[data][query]')),
      deployCalls: calls.filter((l) => l.startsWith('[project][deploy]')),
    };
  }

  it('I130: a sandbox or scratch org gets the test level of the delta: NoTestRun for a layout, checked with deploy start --dry-run', () => {
    const run = smart('sandbox');

    expect(run.result, run.stdout + run.stderr).not.toBeNull();
    expect(run.result.production).toBe(false);
    expect(run.result.testLevel).toBe('NoTestRun');
    expect(run.deployCalls).toHaveLength(1);
    expect(run.deployCalls[0]).toContain('[project][deploy][start]');
    expect(run.deployCalls[0]).toContain('[--dry-run]');
    expect(run.deployCalls[0]).toContain('[--test-level][NoTestRun]');
    expect(run.deployCalls[0]).toContain('[--target-org][target]');
    // No quick-deploy command for a sandbox.
    expect(run.result.quickDeployCommand ?? null).toBeNull();
    expect(run.orgQuestions).toEqual(['[data][query][--query][SELECT IsSandbox FROM Organization LIMIT 1][--target-org][target][--json]']);
    expect(run.status).toBe(0);
  });

  it('I130: production keeps RunLocalTests for the same delta, validated with deploy validate', () => {
    const run = smart('production');

    expect(run.result, run.stdout + run.stderr).not.toBeNull();
    expect(run.result.production).toBe(true);
    expect(run.result.testLevel).toBe('RunLocalTests');
    expect(run.deployCalls).toHaveLength(1);
    expect(run.deployCalls[0]).toContain('[project][deploy][validate]');
    expect(run.deployCalls[0]).toContain('[--test-level][RunLocalTests]');
    expect(run.status).toBe(0);
  });

  it('I130: an org that cannot be asked counts as production: RunLocalTests', () => {
    const run = smart('unknown');

    expect(run.result, run.stdout + run.stderr).not.toBeNull();
    expect(run.result.production).toBe(true);
    expect(run.result.testLevel).toBe('RunLocalTests');
    expect(run.deployCalls[0]).toContain('[project][deploy][validate]');
  });

  it('I130: a deletion does not count: a delta that only deletes an Apex class gets NoTestRun in a sandbox, RunLocalTests in production', () => {
    const sandbox = smart('sandbox', ['--delta-head', 'gone']);
    expect(sandbox.result, sandbox.stdout + sandbox.stderr).not.toBeNull();
    expect(sandbox.result.testLevel).toBe('NoTestRun');
    expect(sandbox.deployCalls).toHaveLength(1);
    expect(sandbox.deployCalls[0]).toContain('[--test-level][NoTestRun]');
    expect(sandbox.deployCalls[0]).toContain('[--post-destructive-changes]');

    fs.rmSync(log, { force: true });
    const production = smart('production', ['--delta-head', 'gone']);
    expect(production.result.testLevel).toBe('RunLocalTests');
  });

  const COULD_NOT_TELL =
    'Could not tell whether "target" is a sandbox (Parsing --target-org No authorization information found for no-such-alias-placeholder. See more help with --help). Treating it as production.';

  it('I130: an org that cannot be asked: the run says on stderr that it could not tell, and why; stdout of --json is the envelope alone', () => {
    const run = smart('unknown');

    expect(run.stderr).toContain(COULD_NOT_TELL);
    expect(run.stdout).not.toContain('Could not tell');
    // The whole of stdout is one JSON document.
    expect(JSON.parse(run.stdout).result.production).toBe(true);
    // sf's own error envelope is not shown.
    expect(run.stdout + run.stderr).not.toContain('NamedOrgNotFoundError');
  });

  it('I130: an org that cannot be asked, without --json: the same line on stderr, next to [PRODUCTION] and the test level', () => {
    const run = smart('unknown', [], { json: false });

    expect(run.stderr).toContain(COULD_NOT_TELL);
    expect(run.stdout).not.toContain('Could not tell');
    expect(run.stdout).toContain('[PRODUCTION]');
    expect(run.stdout).toContain('Test level: RunLocalTests');
  });

  it.each(['sandbox', 'production'])('I130: an org that answers (%s) gets no "could not tell" line', (org) => {
    for (const json of [true, false]) {
      const run = smart(org, [], { json });
      expect(run.stdout + run.stderr).not.toContain('Could not tell');
    }
  });

  it('I130: --prod keeps RunLocalTests in a sandbox, and the org is not asked', () => {
    const run = smart('sandbox', ['--prod']);

    expect(run.result, run.stdout + run.stderr).not.toBeNull();
    expect(run.result.production).toBe(true);
    expect(run.result.testLevel).toBe('RunLocalTests');
    expect(run.orgQuestions).toEqual([]);
  });
});
