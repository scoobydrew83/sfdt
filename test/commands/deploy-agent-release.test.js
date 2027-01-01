import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { sfFixture, sfArgvProblem } from '../helpers/sf-flags.js';

const SFDT = path.join(import.meta.dirname, '..', '..', 'bin', 'sfdt.js');
const AGENT_FIXTURES = path.join(import.meta.dirname, '..', 'fixtures', 'sf-2.161.16', 'agent-release');
const agentFixture = (name) => fs.readFileSync(path.join(AGENT_FIXTURES, name), 'utf8');

const STUB_SF = `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_SF_LOG, JSON.stringify(argv) + '\\n');
const play = (name) => process.stdout.write(fs.readFileSync(process.env.STUB_SF_PLAY + '/' + name));
const refuse = (name, code) => { play(name); process.exitCode = code; };
const marker = process.env.STUB_SF_PLAY + '/published';
const unanswered = (process.env.STUB_UNANSWERED || '').split(',');
const kind = argv.slice(0, 2).join(' ');
const soql = argv[argv.indexOf('--query') + 1] || '';
if (kind === 'org display') {
  if (unanswered.includes('org')) { process.stderr.write('stub: no answer\\n'); process.exitCode = 1; }
  else play('org-display.json');
} else if (kind === 'data query' && soql.includes('FROM Organization')) {
  play('sandbox.json');
} else if (kind === 'data query' && soql.includes('FROM BotDefinition')) {
  if (unanswered.includes('agents')) { refuse('query-refused.json', 1); }
  else {
    const answer = JSON.parse(fs.readFileSync(process.env.STUB_SF_PLAY + '/bot-definitions.json', 'utf8'));
    if (process.env.STUB_AGENTS === 'none') answer.result.records = [];
    const third = answer.result.records.find((r) => r.DeveloperName === 'Third_Agent');
    if (third && fs.existsSync(marker)) third.BotVersions.records.push({ VersionNumber: 2, Status: 'Inactive', DeveloperName: 'v2' });
    process.stdout.write(JSON.stringify(answer));
  }
} else if (kind === 'data query' && soql.includes('FROM User')) {
  if (unanswered.includes('users')) { refuse('query-refused.json', 1); }
  else play('users.json');
} else if (kind === 'project deploy') {
  if (argv.includes('--json')) play(argv.includes('--dry-run') ? 'deploy-checked.json' : 'deploy-done.json');
} else if (kind === 'agent publish') {
  if (process.env.STUB_PUBLISH === 'fail') refuse('publish-not-found.json', 1);
  else { fs.writeFileSync(marker, ''); play('publish-ok.json'); }
} else if (kind === 'agent activate') {
  if (process.env.STUB_ACTIVATE === 'fail') refuse('activate-not-found.json', 2);
  else play('activate-ok.json');
} else {
  process.stderr.write('stub sf: not handled: ' + argv.join(' ') + '\\n');
  process.exitCode = 9;
}
`;

function onPath(name) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      continue;
    }
  }
  return null;
}

const GIT = process.platform === 'win32' ? null : onPath('git');
const suite = GIT ? describe : describe.skip;
const OTHER_SECRET = 'value-that-must-stay-private';

suite('sfdt deploy --smart with agent metadata, against a stub sf (G15)', () => {
  let root;
  let project;
  let tools;
  let sfLog;
  let play;
  let git;

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-agent-release-')));
    const dir = (name) => {
      const made = path.join(root, name);
      fs.mkdirSync(made, { recursive: true });
      return made;
    };
    tools = dir('tools');
    fs.symlinkSync(process.execPath, path.join(tools, 'node'));
    fs.symlinkSync(GIT, path.join(tools, 'git'));
    fs.writeFileSync(path.join(tools, 'sf'), STUB_SF, { mode: 0o755 });
    sfLog = path.join(root, 'sf.log');

    play = dir('play');
    for (const name of ['bot-definitions.json', 'users.json', 'publish-ok.json', 'publish-not-found.json', 'activate-ok.json', 'activate-not-found.json']) {
      fs.writeFileSync(path.join(play, name), agentFixture(name));
    }
    fs.writeFileSync(path.join(play, 'org-display.json'), agentFixture('org-display-apiversion.json'));
    fs.writeFileSync(path.join(play, 'sandbox.json'), sfFixture('data-query-organization-sandbox.json'));
    fs.writeFileSync(path.join(play, 'deploy-done.json'), sfFixture('project-deploy-start.rest-empty-notifications.json'));
    fs.writeFileSync(path.join(play, 'deploy-checked.json'), sfFixture('project-deploy-start-dry-run-succeeded.json'));
    fs.writeFileSync(path.join(play, 'query-refused.json'), JSON.stringify({ status: 1, name: 'INVALID_TYPE', message: 'stub: the org refused the query' }));

    project = dir('project');
    const home = dir('home');
    const write = (name, content) => {
      fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
      fs.writeFileSync(path.join(project, name), content);
    };
    git = (...args) => {
      const done = spawnSync(GIT, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
        cwd: project,
        env: { PATH: tools, HOME: home },
        encoding: 'utf8',
      });
      if (done.status !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr}`);
    };
    const classMeta = '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>68.0</apiVersion><status>Active</status></ApexClass>\n';
    write('sfdx-project.json', agentFixture('project/sfdx-project.json'));
    write('.sfdt/config.json', JSON.stringify({ defaultOrg: 'uat', features: {}, deployment: { smart: { overwriteGuard: 'off' } } }));
    write('.gitignore', 'logs/\n.sfdt/config.json\n');
    write('force-app/main/default/classes/Keep.cls', 'public class Keep {}\n');
    write('force-app/main/default/classes/Keep.cls-meta.xml', classMeta);
    git('init', '-q');
    git('symbolic-ref', 'HEAD', 'refs/heads/main');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');

    git('checkout', '-q', '-b', 'agent');
    fs.cpSync(path.join(AGENT_FIXTURES, 'project', 'force-app'), path.join(project, 'force-app'), { recursive: true });
    git('add', '-A');
    git('commit', '-q', '-m', 'agent');

    git('checkout', '-q', '-b', 'draft', 'main');
    const bundle = 'project/force-app/main/default/aiAuthoringBundles/Good_Agent_1';
    write(
      'force-app/main/default/aiAuthoringBundles/Third_Agent/Third_Agent.agent',
      agentFixture(`${bundle}/Good_Agent_1.agent`).replace('developer_name: "Good_Agent"', 'developer_name: "Third_Agent"'),
    );
    write(
      'force-app/main/default/aiAuthoringBundles/Third_Agent/Third_Agent.bundle-meta.xml',
      agentFixture(`${bundle}/Good_Agent_1.bundle-meta.xml`).replace(/\s*<target>[^<]*<\/target>/, ''),
    );
    git('add', '-A');
    git('commit', '-q', '-m', 'draft');

    git('checkout', '-q', '-b', 'plain', 'main');
    write('force-app/main/default/classes/Extra.cls', 'public class Extra {}\n');
    write('force-app/main/default/classes/Extra.cls-meta.xml', classMeta);
    git('add', '-A');
    git('commit', '-q', '-m', 'plain');
  }, 60_000);

  afterAll(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  function sfdt(branch, args, { env = {}, smart = true, agentChecks } = {}) {
    git('checkout', '-q', branch);
    const smartConfig = { overwriteGuard: 'off', ...(agentChecks ? { agentChecks } : {}) };
    fs.writeFileSync(path.join(project, '.sfdt', 'config.json'), JSON.stringify({ defaultOrg: 'uat', features: {}, deployment: { smart: smartConfig } }));
    fs.writeFileSync(sfLog, '');
    fs.rmSync(path.join(play, 'published'), { force: true });
    const base = smart ? ['deploy', '--smart', '--skip-preflight', '--delta-base', 'main', '--delta-head', branch] : ['deploy', '--skip-preflight'];
    const done = spawnSync(process.execPath, [SFDT, ...base, ...args], {
      cwd: project,
      env: {
        PATH: tools,
        HOME: path.join(root, 'home'),
        TMPDIR: os.tmpdir(),
        NO_COLOR: '1',
        SFDT_NON_INTERACTIVE: 'true',
        STUB_SF_LOG: sfLog,
        STUB_SF_PLAY: play,
        OTHER_SECRET,
        ...env,
      },
      encoding: 'utf8',
      timeout: 100_000,
      maxBuffer: 1 << 26,
    });
    const calls = fs.readFileSync(sfLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    let envelope = null;
    try {
      envelope = JSON.parse(done.stdout);
    } catch {
      envelope = null;
    }
    return { status: done.status, stdout: done.stdout, stderr: done.stderr, all: `${done.stdout}\n${done.stderr}`, calls, envelope };
  }

  const kinds = (calls) => calls.map((argv) => argv.slice(0, 2).join(' '));
  const RIGHT_USER = { TARGET_AGENT_USER: 'agent.target@example.com', STUB_AGENTS: 'none' };
  const WRONG_USER = { TARGET_AGENT_USER: 'agent.source@example.com', STUB_AGENTS: 'none' };

  it('G15: the agent user of the source org still in the files stops the deploy before anything is sent', () => {
    const run = sfdt('agent', [], { env: WRONG_USER });
    expect(run.status).toBe(1);
    expect(kinds(run.calls)).not.toContain('project deploy');
    expect(run.all).toContain('AiAgentDefinition:Good_Agent [agent-user]');
    expect(run.all).toContain('"agent.source@example.com" (botUser)');
    expect(run.all).toContain('AiAuthoringBundle:Good_Agent_2 [agent-user]');
    expect(run.all).toContain('Fix: ');
    expect(run.all).toContain('Agent checks (block): deploy stopped, nothing was deployed.');
    expect(run.all).not.toContain(OTHER_SECRET);
  }, 60_000);

  it('G15: with --json a blocked run is one envelope on stdout that agrees with the exit code', () => {
    const run = sfdt('agent', ['--json'], { env: WRONG_USER });
    expect(run.status).toBe(1);
    expect(run.envelope, run.stdout).not.toBe(null);
    expect(run.envelope.status).toBe(1);
    expect(run.envelope.message).toBe('Agent checks (block): deploy stopped, nothing was deployed.');
    const { agents, ok } = run.envelope.data;
    expect(ok).toBe(false);
    expect(agents.checks.mode).toBe('block');
    expect(agents.checks.blocked).toBe(true);
    expect(agents.checks.problems.map((p) => `${p.rule} ${p.component}`)).toEqual([
      'agent-user AiAgentDefinition:Good_Agent',
      'agent-user AiAuthoringBundle:Good_Agent_1',
      'agent-user AiAuthoringBundle:Good_Agent_2',
    ]);
    for (const problem of agents.checks.problems) expect(problem.fix).toBeTruthy();
    expect(agents.published).toEqual([]);
    expect(agents.activated).toEqual([]);
    expect(kinds(run.calls)).not.toContain('project deploy');
  }, 60_000);

  it('G15: with the right user the agent is deployed, and --activate-agents activates its highest deployed version', () => {
    const run = sfdt('agent', ['--activate-agents', '--json'], { env: RIGHT_USER });
    expect(run.status, run.all).toBe(0);
    expect(run.envelope.status).toBe(0);
    const { agents, ok } = run.envelope.result;
    expect(ok).toBe(true);
    expect(agents.checks).toEqual({ mode: 'block', blocked: false, problems: [], warnings: [], notChecked: [] });
    expect(agents.published).toEqual([]);
    expect(agents.activated).toEqual([{ agent: 'Good_Agent', version: 2, status: 'activated' }]);
    expect(kinds(run.calls).sort()).toEqual(['agent activate', 'data query', 'data query', 'data query', 'org display', 'project deploy']);
    expect(kinds(run.calls).slice(-2)).toEqual(['project deploy', 'agent activate']);
    const activate = run.calls.at(-1);
    expect(activate).toEqual(['agent', 'activate', '--api-name', 'Good_Agent', '--version', '2', '--target-org', 'uat', '--json']);
    for (const argv of run.calls) expect(sfArgvProblem(argv), argv.join(' ')).toBe(null);
    const manifest = run.calls.find((argv) => argv[0] === 'project');
    expect(manifest).toContain('--manifest');
  }, 60_000);

  it('G15: without the flags nothing is published or activated', () => {
    const run = sfdt('agent', ['--json'], { env: RIGHT_USER });
    expect(run.status, run.all).toBe(0);
    expect(run.envelope.result.agents.activated).toEqual([]);
    expect(kinds(run.calls).filter((k) => k.startsWith('agent'))).toEqual([]);
  }, 60_000);

  it('G15: a version that is active in the target stops the deploy', () => {
    const run = sfdt('agent', ['--json'], { env: { TARGET_AGENT_USER: 'agent.target@example.com' } });
    expect(run.status).toBe(1);
    expect(run.envelope.data.agents.checks.problems.map((p) => `${p.rule} ${p.component}`)).toEqual(['active-version AiAgentDefinitionVersion:Good_Agent#2']);
    expect(kinds(run.calls)).not.toContain('project deploy');
  }, 60_000);

  it('G15: an unset replacement variable stops the deploy and is named', () => {
    const run = sfdt('agent', ['--json'], { env: { STUB_AGENTS: 'none' } });
    expect(run.status).toBe(1);
    const rules = new Set(run.envelope.data.agents.checks.problems.map((p) => p.rule));
    expect([...rules]).toEqual(['replacement']);
    expect(run.stdout).toContain('TARGET_AGENT_USER');
    expect(run.envelope.data.agents.checks.problems[0].message).toContain(' to force-app/main/default/aiAgents/Good_Agent.aiAgentDefinition-meta.xml: ');
    expect(run.all).not.toContain(OTHER_SECRET);
    expect(kinds(run.calls)).not.toContain('project deploy');
  }, 60_000);

  it('G15: agentChecks warn reports the problems and deploys; off asks the org nothing and still activates on request', () => {
    const warn = sfdt('agent', ['--json'], { env: WRONG_USER, agentChecks: 'warn' });
    expect(warn.status, warn.all).toBe(0);
    expect(warn.envelope.result.agents.checks.mode).toBe('warn');
    expect(warn.envelope.result.agents.checks.blocked).toBe(false);
    expect(warn.envelope.result.agents.checks.problems).toHaveLength(3);
    expect(kinds(warn.calls)).toContain('project deploy');

    const off = sfdt('agent', ['--json'], { env: WRONG_USER, agentChecks: 'off' });
    expect(off.status, off.all).toBe(0);
    expect(off.envelope.result.agents.checks).toBe(null);
    expect(kinds(off.calls)).toEqual(['data query', 'project deploy']);

    const offActivate = sfdt('agent', ['--activate-agents', '--json'], { env: WRONG_USER, agentChecks: 'off' });
    expect(offActivate.status, offActivate.all).toBe(0);
    expect(offActivate.envelope.result.agents.checks).toBe(null);
    expect(offActivate.envelope.result.agents.activated).toEqual([{ agent: 'Good_Agent', version: 2, status: 'activated' }]);
  }, 120_000);

  it('G15: a question the org does not answer is reported as not checked and does not pass as checked', () => {
    const run = sfdt('agent', ['--json'], { env: { ...RIGHT_USER, STUB_UNANSWERED: 'org,agents,users' } });
    expect(run.status, run.all).toBe(0);
    const { checks } = run.envelope.result.agents;
    expect(checks.problems).toEqual([]);
    expect(checks.notChecked.map((n) => `${n.rule} ${n.component}`).sort()).toEqual([
      'active-version AiAgentDefinitionVersion:Good_Agent#1',
      'active-version AiAgentDefinitionVersion:Good_Agent#2',
      'agent-user AiAgentDefinition:Good_Agent',
      'agent-user AiAuthoringBundle:Good_Agent_1',
      'agent-user AiAuthoringBundle:Good_Agent_2',
      'org-api-version target org',
    ]);
    expect(run.stderr).toContain('Not checked: stub: the org refused the query.');
  }, 60_000);

  it('G15: a delta without agent metadata runs as before: no extra org call, no agents in the envelope', () => {
    const run = sfdt('plain', ['--json'], { env: {} });
    expect(run.status, run.all).toBe(0);
    expect(kinds(run.calls)).toEqual(['data query', 'project deploy']);
    expect(run.envelope.result.ok).toBe(true);
    expect('agents' in run.envelope.result).toBe(false);
    expect(run.all).not.toContain('Agent checks');

    const human = sfdt('plain', [], { env: {} });
    expect(human.status, human.all).toBe(0);
    expect(human.all).not.toMatch(/agent/i);
  }, 90_000);

  it('G15: a draft bundle is published with --skip-retrieve after the deploy, and its new version is activated', () => {
    const run = sfdt('draft', ['--publish-agents', '--activate-agents', '--json'], { env: { TARGET_AGENT_USER: 'agent.target@example.com' } });
    expect(run.status, run.all).toBe(0);
    const { agents, ok } = run.envelope.result;
    expect(ok).toBe(true);
    expect(agents.published).toEqual([{ bundle: 'Third_Agent', agent: 'Third_Agent', version: 2, status: 'published' }]);
    expect(agents.activated).toEqual([{ agent: 'Third_Agent', version: 2, bundle: 'Third_Agent', status: 'activated' }]);
    expect(agents.checks.warnings.map((w) => w.rule)).toEqual(['publish-agent-user']);
    const after = run.calls.slice(run.calls.findIndex((argv) => argv[0] === 'project') + 1);
    expect(kinds(after)).toEqual(['data query', 'agent publish', 'data query', 'agent activate']);
    expect(after[1]).toEqual(['agent', 'publish', 'authoring-bundle', '--api-name', 'Third_Agent', '--target-org', 'uat', '--skip-retrieve', '--json']);
    expect(after[3]).toEqual(['agent', 'activate', '--api-name', 'Third_Agent', '--version', '2', '--target-org', 'uat', '--json']);
    for (const argv of run.calls) expect(sfArgvProblem(argv), argv.join(' ')).toBe(null);
  }, 60_000);

  it('G15: a dry run says what would be published and activated, and does neither', () => {
    const run = sfdt('draft', ['--publish-agents', '--activate-agents', '--dry-run'], { env: { TARGET_AGENT_USER: 'agent.target@example.com' } });
    expect(run.status, run.all).toBe(0);
    expect(run.all).toContain('Would publish the bundle Third_Agent (agent Third_Agent).');
    expect(run.all).toContain('Would activate the version of Third_Agent that the publish creates.');
    expect(kinds(run.calls).filter((k) => k.startsWith('agent'))).toEqual([]);

    const json = sfdt('agent', ['--publish-agents', '--activate-agents', '--dry-run', '--json'], { env: RIGHT_USER });
    expect(json.status, json.all).toBe(0);
    expect(json.envelope.result.validation).toBe(true);
    expect(json.envelope.result.agents.activated).toEqual([{ agent: 'Good_Agent', version: 2, status: 'planned' }]);
    expect(json.stderr).toContain('Would activate version 2 of Good_Agent.');
    expect(kinds(json.calls).filter((k) => k.startsWith('agent'))).toEqual([]);
  }, 90_000);

  it('G15: a failed publish fails the run, says the metadata was deployed, and is not tried again', () => {
    const run = sfdt('draft', ['--publish-agents', '--activate-agents', '--json'], { env: { TARGET_AGENT_USER: 'agent.target@example.com', STUB_PUBLISH: 'fail' } });
    expect(run.status).toBe(1);
    expect(run.envelope.status).toBe(1);
    expect(run.envelope.message).toContain('The metadata was deployed, but the bundle Third_Agent was not published:');
    const { agents, ok } = run.envelope.data;
    expect(ok).toBe(false);
    expect(agents.published.map((p) => p.status)).toEqual(['failed']);
    expect(agents.activated.map((a) => a.status)).toEqual(['not-attempted']);
    expect(kinds(run.calls).filter((k) => k === 'agent publish')).toHaveLength(1);
    expect(kinds(run.calls)).toContain('project deploy');
    expect(kinds(run.calls)).not.toContain('agent activate');
  }, 60_000);

  it('G15: a failed activation fails the run and says the metadata was deployed', () => {
    const run = sfdt('agent', ['--activate-agents'], { env: { ...RIGHT_USER, STUB_ACTIVATE: 'fail' } });
    expect(run.status).toBe(1);
    expect(run.all).toContain('The metadata was deployed, but version 2 of Good_Agent was not activated:');
  }, 60_000);

  it('G15: --publish-agents and --activate-agents without --smart are refused before anything runs', () => {
    const human = sfdt('agent', ['--publish-agents'], { smart: false });
    expect(human.status).toBe(2);
    expect(human.all).toContain('--publish-agents needs --smart. Nothing was run.');
    expect(human.calls).toEqual([]);

    const json = sfdt('agent', ['--activate-agents', '--json'], { smart: false });
    expect(json.status).toBe(2);
    expect(json.envelope.status).toBe(2);
    expect(json.envelope.message).toBe('--activate-agents needs --smart. Nothing was run.');
    expect(json.calls).toEqual([]);
  }, 90_000);
});
