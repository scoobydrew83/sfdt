import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readAgentSource } from '../../src/lib/agent-release-source.js';
import { readAgentDelta } from '../../src/lib/agent-release-checks.js';

const PROJECT = path.join(import.meta.dirname, '..', 'fixtures', 'sf-2.161.16', 'agent-release', 'project');
const ADDITIVE = {
  ApexClass: ['Unrelated'],
  AiAgentDefinition: ['Good_Agent'],
  AiAgentDefinitionVersion: ['Good_Agent#1', 'Good_Agent#2'],
  AiAuthoringBundle: ['Good_Agent_1', 'Good_Agent_2'],
};
const SECRET = 'value-that-must-stay-private';

describe('agent source as the deploy reads it (G15)', () => {
  let root;
  let project;
  const config = () => ({ _projectRoot: project, packageDirectories: [{ path: 'force-app', default: true }] });
  const projectJson = () => JSON.parse(fs.readFileSync(path.join(project, 'sfdx-project.json'), 'utf8'));
  const setReplacements = (replacements) =>
    fs.writeFileSync(path.join(project, 'sfdx-project.json'), JSON.stringify({ ...projectJson(), replacements }));
  const original = fs.readFileSync(path.join(PROJECT, 'sfdx-project.json'), 'utf8');

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-agent-source-')));
    project = path.join(root, 'project');
    fs.cpSync(PROJECT, project, { recursive: true });
  });

  afterEach(() => {
    delete process.env.TARGET_AGENT_USER;
    delete process.env.AGENT_STAGE;
    delete process.env.OTHER_SECRET;
    fs.writeFileSync(path.join(project, 'sfdx-project.json'), original);
    fs.rmSync(path.join(project, '.forceignore'), { force: true });
  });

  afterAll(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  const modelOf = async () => readAgentDelta(ADDITIVE, (await readAgentSource({ additive: ADDITIVE, config: config() })).components);

  it('G15: reads the retrieved project: two Agent Script versions, their bundles by <target>, and the agent user', async () => {
    process.env.TARGET_AGENT_USER = 'agent.target@example.com';
    const model = await modelOf();
    expect(model.definitions).toEqual([
      { name: 'Good_Agent', component: 'AiAgentDefinition:Good_Agent', agentType: 'EinsteinServiceAgent', botUser: 'agent.target@example.com' },
    ]);
    expect(model.versions.map((v) => [v.agent, v.version, v.script])).toEqual([
      ['Good_Agent', 1, true],
      ['Good_Agent', 2, true],
    ]);
    expect(model.bundles.map((b) => [b.name, b.target, b.agent, b.version, b.agentUser, b.rawAgentUser])).toEqual([
      ['Good_Agent_1', 'Good_Agent.v1', 'Good_Agent', 1, 'agent.target@example.com', 'agent.source@example.com'],
      ['Good_Agent_2', 'Good_Agent.v2', 'Good_Agent', 2, 'agent.target@example.com', 'agent.source@example.com'],
    ]);
    expect(model.notSent).toEqual([]);
    expect(model.replacementErrors).toEqual([]);
  });

  it('G15: without replacements the files count as they are', async () => {
    setReplacements(undefined);
    const model = await modelOf();
    expect(model.definitions[0].botUser).toBe('agent.source@example.com');
    expect(model.bundles.map((b) => b.agentUser)).toEqual(['agent.source@example.com', 'agent.source@example.com']);
  });

  it('G15: an unset variable that makes the deploy fail is reported for each file it is used in, by name', async () => {
    process.env.OTHER_SECRET = SECRET;
    const read = await readAgentSource({ additive: ADDITIVE, config: config() });
    const model = readAgentDelta(ADDITIVE, read.components);
    expect([...new Set(model.replacementErrors.map((e) => e.component))].sort()).toEqual([
      'AiAgentDefinition:Good_Agent',
      'AiAgentDefinitionVersion:Good_Agent#1',
      'AiAgentDefinitionVersion:Good_Agent#2',
      'AiAuthoringBundle:Good_Agent_1',
      'AiAuthoringBundle:Good_Agent_2',
    ]);
    expect(model.replacementErrors.map((e) => path.basename(e.file)).sort()).toEqual([
      'Good_Agent#1.aiAgentDefinitionVersion-meta.xml',
      'Good_Agent#2.aiAgentDefinitionVersion-meta.xml',
      'Good_Agent.aiAgentDefinition-meta.xml',
      'Good_Agent_1.agent',
      'Good_Agent_1.bundle-meta.xml',
      'Good_Agent_2.agent',
      'Good_Agent_2.bundle-meta.xml',
    ]);
    for (const error of model.replacementErrors) expect(error.message).toContain('TARGET_AGENT_USER');
    expect(model.replacementErrors.map((e) => e.file)).toContain('force-app/main/default/aiAgents/Good_Agent.aiAgentDefinition-meta.xml');
    expect(JSON.stringify(read)).not.toContain(SECRET);
  });

  it('G15: allowUnsetEnvVariable replaces with nothing, and replaceWhenEnv switches a replacement off', async () => {
    const [meta, agent] = projectJson().replacements;
    setReplacements([{ ...meta, allowUnsetEnvVariable: true }, { ...agent, replaceWhenEnv: [{ env: 'AGENT_STAGE', value: 'target' }] }]);
    let model = await modelOf();
    expect(model.replacementErrors).toEqual([]);
    expect(model.definitions[0].botUser).toBe(null);
    expect(model.bundles[0].agentUser).toBe('agent.source@example.com');

    process.env.AGENT_STAGE = 'target';
    process.env.TARGET_AGENT_USER = 'agent.target@example.com';
    model = await modelOf();
    expect(model.definitions[0].botUser).toBe('agent.target@example.com');
    expect(model.bundles[0].agentUser).toBe('agent.target@example.com');
  });

  it('G15: filename, regexToReplace and replaceWithFile are applied as the CLI applies them', async () => {
    fs.writeFileSync(path.join(project, 'agent-user.txt'), 'agent.target@example.com\n');
    setReplacements([
      { filename: 'force-app/main/default/aiAgents/Good_Agent.aiAgentDefinition-meta.xml', regexToReplace: 'agent\\.[a-z]+@example\\.com', replaceWithFile: 'agent-user.txt' },
      { filename: 'force-app/main/default/aiAuthoringBundles/Good_Agent_2/Good_Agent_2.agent', stringToReplace: 'agent.source@example.com', replaceWithFile: 'no-such-file.txt' },
    ]);
    const model = await modelOf();
    expect(model.definitions[0].botUser).toBe('agent.target@example.com');
    expect(model.bundles[0].agentUser).toBe('agent.source@example.com');
    expect(model.replacementErrors.map((e) => e.component)).toEqual(['AiAuthoringBundle:Good_Agent_2']);
    expect(model.replacementErrors[0].message).toContain('no-such-file.txt');
  });

  it('G15: a component .forceignore keeps out of the deploy is not read as sent', async () => {
    process.env.TARGET_AGENT_USER = 'agent.target@example.com';
    fs.writeFileSync(path.join(project, '.forceignore'), '**/aiAuthoringBundles/Good_Agent_2\n');
    const model = await modelOf();
    expect(model.bundles.map((b) => b.name)).toEqual(['Good_Agent_1']);
    expect(model.notSent).toEqual(['AiAuthoringBundle:Good_Agent_2']);
  });
});
