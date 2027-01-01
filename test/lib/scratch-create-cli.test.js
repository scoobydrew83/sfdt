import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScriptedSf } from '../helpers/scripted-sf.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, '../../bin/sfdt.js');
const REFUSED = fs.readFileSync(path.resolve(HERE, '../fixtures/sf-cli/org-create-scratch-c1016.json'), 'utf8');

describe.skipIf(process.platform === 'win32')('sfdt scratch as a process, with a stand-in sf that refuses every create', () => {
  let sf;
  let dir;

  function project(scratch, { definitionFile = false } = {}) {
    sf = createScriptedSf([{ match: ['org', 'create', 'scratch'], exitCode: 1, stdout: REFUSED }]);
    dir = path.join(sf.root, 'project');
    fs.mkdirSync(path.join(dir, '.sfdt'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.sfdt', 'config.json'), JSON.stringify({ defaultOrg: 'dev', features: {}, scratch }));
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"68.0"}');
    if (definitionFile) {
      fs.mkdirSync(path.join(dir, 'config'));
      fs.writeFileSync(path.join(dir, 'config', 'project-scratch-def.json'), '{"orgName":"x"}');
    }
  }
  const run = (args) => spawnSync(process.execPath, [CLI, 'scratch', ...args], { cwd: dir, env: sf.env({ HOME: sf.root }), encoding: 'utf8', timeout: 60_000 });

  afterEach(() => sf?.cleanup());

  it('U128: a project with no definition file creates from the snapshot and Dev Hub of config.scratch', () => {
    project({ snapshot: 'nightly build', targetDevHub: 'team-hub', poolSize: 0 });
    const res = run(['create', '--alias', 'dev', '--json']);
    expect(sf.calls()).toEqual([
      ['org', 'create', 'scratch', '--json', '--alias', 'dev', '--duration-days', '7', '--target-dev-hub', 'team-hub', '--snapshot', 'nightly build'],
    ]);
    expect(res.status).toBe(1);
    expect(JSON.parse(res.stdout).message).toMatch(/C-1016/);
  });

  it('U128: flags win, and --edition leaves the snapshot of the config out', () => {
    project({ snapshot: 'nightly', targetDevHub: 'team-hub', release: 'previous' }, { definitionFile: true });
    run(['create', '--edition', 'developer', '--target-dev-hub', 'my-hub', '--release', 'preview', '--days', '3', '--json']);
    expect(sf.calls()).toEqual([
      ['org', 'create', 'scratch', '--definition-file', 'config/project-scratch-def.json', '--json', '--duration-days', '3', '--target-dev-hub', 'my-hub', '--edition', 'developer', '--release', 'preview'],
    ]);
  });

  it('U128: two of --edition, --snapshot and --source-org are refused and sf is not started', () => {
    project({});
    const res = run(['create', '--snapshot', 'nightly', '--source-org', '00D000000000001', '--json']);
    expect(res.status).toBe(1);
    expect(JSON.parse(res.stdout).message).toMatch(/Use only one of --edition, --snapshot and --source-org/);
    expect(sf.calls()).toEqual([]);
  });

  it('V15: pool fill sends the same to sf for each org it tries', () => {
    project({ sourceOrg: '00D000000000001', poolSize: 2 });
    const res = run(['pool', 'fill', '--target-dev-hub', 'my-hub', '--json']);
    expect(res.status).toBe(1);
    const [call] = sf.calls();
    expect(sf.calls()).toHaveLength(1);
    expect(call.slice(0, 5)).toEqual(['org', 'create', 'scratch', '--json', '--alias']);
    expect(call.slice(6)).toEqual(['--duration-days', '7', '--target-dev-hub', 'my-hub', '--source-org', '00D000000000001']);
    expect(fs.existsSync(path.join(dir, '.sfdt', 'scratch-pool.json'))).toBe(false);
  });
});
