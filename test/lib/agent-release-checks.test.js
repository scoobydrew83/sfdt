import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  AGENT_NAME,
  AGENT_CHECK_MODES,
  hasAgentMetadata,
  resolveAgentChecksMode,
  readAgentDelta,
  agentChecksApply,
  checkAgentRelease,
} from '../../src/lib/agent-release-checks.js';
import { renderPackageXml } from '../../src/lib/metadata-mapper.js';
import { validateConfig } from '../../src/lib/config.js';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures', 'sf-2.161.16', 'agent-release');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
const refused = (name) => fixture(name).result.details.componentFailures.map((f) => `${f.componentType}:${f.fullName}`);

const versionXml = (script) =>
  `<AiAgentDefinitionVersion xmlns="http://soap.sforce.com/2006/04/metadata"><isScriptCompatibleAgent>${script}</isScriptCompatibleAgent></AiAgentDefinitionVersion>`;
const definitionXml = ({ user = 'agent.target@example.com', type = 'EinsteinServiceAgent' } = {}) =>
  `<AiAgentDefinition xmlns="http://soap.sforce.com/2006/04/metadata"><agentType>${type}</agentType>${user ? `<botUser>${user}</botUser>` : ''}</AiAgentDefinition>`;
const bundleXml = (target) =>
  `<AiAuthoringBundle xmlns="http://soap.sforce.com/2006/04/metadata"><bundleType>AGENT</bundleType>${target ? `<target>${target}</target>` : ''}</AiAuthoringBundle>`;
const agentFile = (agent, user = 'agent.target@example.com') =>
  `system:\n    instructions: "x"\n\nconfig:\n    developer_name: "${agent}"\n${user ? `    default_agent_user: "${user}"\n` : ''}    agent_label: "A"\n\nvariables:\n    developer_name: "Not_This"\n`;

const file = (name, text, raw = text) => ({ path: `/project/${name}`, raw, text, error: null });
const definition = (name, options) => ({ type: 'AiAgentDefinition', name, files: [file(`${name}.aiAgentDefinition-meta.xml`, definitionXml(options))] });
const version = (name, script = true) => ({ type: 'AiAgentDefinitionVersion', name, files: [file(`${name}.aiAgentDefinitionVersion-meta.xml`, versionXml(script))] });
const bundle = (name, { target = null, agent = name, user, rawUser = user } = {}) => ({
  type: 'AiAuthoringBundle',
  name,
  files: [file(`${name}.bundle-meta.xml`, bundleXml(target)), file(`${name}.agent`, agentFile(agent, user), agentFile(agent, rawUser))],
});

function deltaOf(components, legacy = {}) {
  const additive = { ...legacy };
  for (const c of components) additive[c.type] = [...(additive[c.type] ?? []), c.name];
  return readAgentDelta(additive, components);
}

const orgWith = ({ agents = {}, active = ['agent.target@example.com'], inactive = [], apiVersion = 68 } = {}) => ({
  apiVersion: { known: true, value: apiVersion },
  agents: {
    known: true,
    byName: new Map(Object.entries(agents).map(([name, versions]) => [name.toLowerCase(), { versions }])),
    notLookedUp: new Set(),
  },
  users: { known: true, active: new Set(active), inactive: new Set(inactive) },
});
const unansweredOrg = () => ({
  apiVersion: { known: false, reason: 'no answer' },
  agents: { known: false, reason: 'no answer', byName: new Map(), notLookedUp: new Set() },
  users: { known: false, reason: 'no answer', active: new Set(), inactive: new Set() },
});

const check = (model, org = orgWith(), more = {}) => checkAgentRelease({ model, org, manifestApiVersion: 68, ...more });
const named = (list) => list.map((p) => `${p.rule} ${p.component}`);

describe('agent release checks (G15)', () => {
  it('G15: a delta holds agent metadata when it names one of the three agent types', () => {
    expect(hasAgentMetadata({ ApexClass: ['A'] })).toBe(false);
    expect(hasAgentMetadata({})).toBe(false);
    expect(hasAgentMetadata({ AiAgentDefinition: [] })).toBe(false);
    expect(hasAgentMetadata({ Bot: ['A'], BotVersion: ['A.v1'] })).toBe(false);
    for (const type of ['AiAgentDefinition', 'AiAgentDefinitionVersion', 'AiAuthoringBundle']) {
      expect(hasAgentMetadata({ ApexClass: ['A'], [type]: ['X'] }), type).toBe(true);
    }
  });

  it('G15: deployment.smart.agentChecks is block by default, and an unknown mode is a usage error', () => {
    expect(AGENT_CHECK_MODES).toEqual(['block', 'warn', 'off']);
    expect(resolveAgentChecksMode({})).toBe('block');
    expect(resolveAgentChecksMode({ deployment: { smart: { agentChecks: 'warn' } } })).toBe('warn');
    expect(resolveAgentChecksMode({ deployment: { smart: { agentChecks: 'off' } } })).toBe('off');
    let thrown;
    try {
      resolveAgentChecksMode({ deployment: { smart: { agentChecks: 'loud\nmode' } } });
    } catch (err) {
      thrown = err;
    }
    expect(thrown.exitCode).toBe(2);
    expect(thrown.message).toBe('Unknown agent checks mode "loud mode": use one of block, warn, off.');
  });

  it('G15: the config schema accepts the three modes and the template ships block', () => {
    const base = { defaultOrg: 'dev', features: {} };
    for (const mode of AGENT_CHECK_MODES) {
      expect(() => validateConfig({ ...base, deployment: { smart: { agentChecks: mode } } }), mode).not.toThrow();
    }
    expect(() => validateConfig({ ...base, deployment: { smart: { agentChecks: 'sometimes' } } })).toThrow(/agentChecks/);
    const template = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'src', 'templates', 'sfdt.config.json'), 'utf8'));
    expect(template.deployment.smart.agentChecks).toBe('block');
  });

  it('G15: the rendered manifest lists the definition, then its versions, then the bundles', () => {
    const xml = renderPackageXml(
      { AiAuthoringBundle: ['Good_Agent_1'], ApexClass: ['A'], AiAgentDefinitionVersion: ['Good_Agent#1'], AiAgentDefinition: ['Good_Agent'] },
      '68.0',
    );
    const names = [...xml.matchAll(/<name>([^<]+)<\/name>/g)].map((m) => m[1]);
    expect(names).toEqual(['AiAgentDefinition', 'AiAgentDefinitionVersion', 'AiAuthoringBundle', 'ApexClass']);
  });

  it('G15: the delta is read from the files: Agent Script from the version file, the version of a bundle from its <target>', () => {
    const model = deltaOf([
      definition('Good_Agent'),
      version('Good_Agent#2'),
      version('Plain_Agent#1', false),
      bundle('Renamed_Bundle', { target: 'Good_Agent.v2', agent: 'Good_Agent', user: 'agent.target@example.com', rawUser: 'agent.source@example.com' }),
      bundle('Draft_Agent_7', { agent: 'Draft_Agent', user: null }),
    ]);
    expect(model.definitions).toEqual([
      { name: 'Good_Agent', component: 'AiAgentDefinition:Good_Agent', agentType: 'EinsteinServiceAgent', botUser: 'agent.target@example.com' },
    ]);
    expect(model.versions).toEqual([
      { agent: 'Good_Agent', version: 2, component: 'AiAgentDefinitionVersion:Good_Agent#2', script: true },
      { agent: 'Plain_Agent', version: 1, component: 'AiAgentDefinitionVersion:Plain_Agent#1', script: false },
    ]);
    expect(model.bundles).toEqual([
      {
        name: 'Renamed_Bundle',
        component: 'AiAuthoringBundle:Renamed_Bundle',
        target: 'Good_Agent.v2',
        agent: 'Good_Agent',
        version: 2,
        agentUser: 'agent.target@example.com',
        rawAgentUser: 'agent.source@example.com',
        userLineUnread: false,
      },
      {
        name: 'Draft_Agent_7',
        component: 'AiAuthoringBundle:Draft_Agent_7',
        target: null,
        agent: 'Draft_Agent',
        version: null,
        agentUser: null,
        rawAgentUser: null,
        userLineUnread: false,
      },
    ]);
  });

  it('G15: a member the deploy does not read from the project is not counted as sent', () => {
    const model = readAgentDelta({ AiAgentDefinition: ['Good_Agent'], AiAgentDefinitionVersion: ['Good_Agent#1'] }, [version('Good_Agent#1', false)]);
    expect(model.definitions).toEqual([]);
    expect(model.notSent).toEqual(['AiAgentDefinition:Good_Agent']);
    const result = check(model, orgWith());
    expect(named(result.problems)).toEqual(['version-needs-definition AiAgentDefinitionVersion:Good_Agent#1']);
    expect(named(result.notChecked)).toContain('source AiAgentDefinition:Good_Agent');
  });

  it('G15: a complete move of a new agent with the right user passes', () => {
    const model = deltaOf([
      definition('Good_Agent'),
      version('Good_Agent#1'),
      version('Good_Agent#2'),
      bundle('Good_Agent_1', { target: 'Good_Agent.v1', agent: 'Good_Agent', user: 'agent.target@example.com' }),
      bundle('Good_Agent_2', { target: 'Good_Agent.v2', agent: 'Good_Agent', user: 'Agent.Target@Example.com' }),
    ]);
    expect(check(model)).toEqual({ problems: [], warnings: [], notChecked: [] });
  });

  it('G15: a definition alone is a problem when the agent is not in the target, as Salesforce refused it', () => {
    const model = deltaOf([definition('Check_Agent')]);
    const result = check(model);
    expect(named(result.problems)).toEqual(['definition-needs-version AiAgentDefinition:Check_Agent']);
    expect(refused('deploy-definition-alone.json')).toEqual(['AiAgentDefinition:Check_Agent']);
    expect(result.problems[0].message).toContain('AiAgentDefinitionVersion');
    expect(result.problems[0].fix).toContain('AiAgentDefinitionVersion:Check_Agent#');
    expect(check(model, orgWith({ agents: { Check_Agent: [{ number: 1, status: 'Inactive' }] } })).problems).toEqual([]);
  });

  it('G15: a version without its definition is a problem when the agent is not in the target, and passes when it is', () => {
    const parts = [version('Check_Agent#1'), bundle('Check_Agent_1', { target: 'Check_Agent.v1', agent: 'Check_Agent' })];
    const result = check(deltaOf(parts));
    expect(named(result.problems)).toEqual(['version-needs-definition AiAgentDefinitionVersion:Check_Agent#1']);
    expect(refused('deploy-version-alone.json')).toEqual(['AiAgentDefinitionVersion:Check_Agent#1']);
    expect(result.problems[0].fix).toContain('AiAgentDefinition:Check_Agent');
    const inTarget = orgWith({ agents: { check_agent: [{ number: 2, status: 'Active' }] } });
    expect(check(deltaOf(parts), inTarget).problems).toEqual([]);
  });

  it('G15: an Agent Script version without its committed bundle is a problem; a version that is not Agent Script needs none', () => {
    const script = check(deltaOf([definition('Check_Agent'), version('Check_Agent#1')]));
    expect(named(script.problems)).toEqual(['script-needs-bundle AiAgentDefinitionVersion:Check_Agent#1']);
    expect(script.problems[0].fix).toContain('<target>Check_Agent.v1</target>');
    const otherVersion = check(deltaOf([definition('Check_Agent'), version('Check_Agent#1'), bundle('Check_Agent_1', { target: 'Check_Agent.v2', agent: 'Check_Agent' })]));
    expect(named(otherVersion.problems)).toContain('script-needs-bundle AiAgentDefinitionVersion:Check_Agent#1');
    expect(check(deltaOf([definition('Check_Agent'), version('Check_Agent#1', false)])).problems).toEqual([]);
  });

  it('G15: the bundle of a version is found by its <target>, whatever its folder is called', () => {
    const model = deltaOf([definition('Check_Agent'), version('Check_Agent#1'), bundle('Anything', { target: 'Check_Agent.v1', agent: 'Check_Agent' })]);
    expect(check(model).problems).toEqual([]);
    const wrongFolder = deltaOf([definition('Check_Agent'), version('Check_Agent#1'), bundle('Check_Agent_1', { agent: 'Check_Agent' })]);
    expect(named(check(wrongFolder).problems)).toContain('script-needs-bundle AiAgentDefinitionVersion:Check_Agent#1');
  });

  it('G15: a draft bundle with the definition of an agent that is new in the target is a problem, as Salesforce refused it', () => {
    const parts = [definition('Check_Agent'), version('Check_Agent#1'), bundle('Check_Agent')];
    const result = check(deltaOf(parts));
    expect(named(result.problems)).toEqual([
      'script-needs-bundle AiAgentDefinitionVersion:Check_Agent#1',
      'draft-bundle-with-new-agent AiAuthoringBundle:Check_Agent',
    ]);
    const failed = refused('deploy-draft-with-definition.json');
    for (const problem of result.problems) expect(failed).toContain(problem.component);
    const existing = orgWith({ agents: { Check_Agent: [{ number: 1, status: 'Inactive' }] } });
    expect(named(check(deltaOf(parts), existing).problems)).not.toContain('draft-bundle-with-new-agent AiAuthoringBundle:Check_Agent');
  });

  it('G15: a draft bundle alone is valid, whether or not the agent is in the target', () => {
    const model = deltaOf([bundle('Draft_Agent')]);
    expect(check(model).problems).toEqual([]);
    expect(check(model, orgWith({ agents: { Draft_Agent: [{ number: 1, status: 'Active' }] } })).problems).toEqual([]);
  });

  it('G15: a committed bundle without its version is a problem unless the target has that version', () => {
    const model = deltaOf([bundle('Check_Agent_1', { target: 'Check_Agent.v1', agent: 'Check_Agent' })]);
    const result = check(model);
    expect(named(result.problems)).toEqual(['bundle-needs-version AiAuthoringBundle:Check_Agent_1']);
    expect(refused('deploy-bundle-alone.json')).toEqual(['AiAuthoringBundle:Check_Agent_1']);
    expect(result.problems[0].fix).toContain('AiAgentDefinitionVersion:Check_Agent#1');
    expect(check(model, orgWith({ agents: { Check_Agent: [{ number: 2, status: 'Inactive' }] } })).problems).toHaveLength(1);
    expect(check(model, orgWith({ agents: { Check_Agent: [{ number: 1, status: 'Inactive' }] } })).problems).toEqual([]);
  });

  it('G15: the legacy Bot or BotVersion of the same agent in the delta is a problem, as Salesforce refused it', () => {
    const parts = [definition('Check_Agent'), version('Check_Agent#1'), bundle('Check_Agent_1', { target: 'Check_Agent.v1', agent: 'Check_Agent' })];
    const withBot = check(deltaOf(parts, { Bot: ['Check_Agent', 'Other_Bot'] }));
    expect(named(withBot.problems)).toEqual(['legacy-mix Bot:Check_Agent']);
    expect(refused('deploy-legacy-mix.json')).toContain('Bot:Check_Agent');
    const withVersion = check(deltaOf(parts, { BotVersion: ['Check_Agent.v1', 'Other_Bot.v1'] }));
    expect(named(withVersion.problems)).toEqual(['legacy-mix BotVersion:Check_Agent.v1']);
    expect(check(deltaOf(parts, { GenAiPlannerBundle: ['Check_Agent'] })).problems).toEqual([]);
  });

  it('G15: a manifest below API 68 and a target org below API 68 are two separate problems', () => {
    const model = deltaOf([definition('Check_Agent'), version('Check_Agent#1', false)]);
    const manifest = check(model, orgWith(), { manifestApiVersion: 67 });
    expect(named(manifest.problems)).toEqual(['manifest-api-version package.xml']);
    const org = check(model, orgWith({ apiVersion: 67 }));
    expect(named(org.problems)).toEqual(['org-api-version target org']);
    const both = check(model, orgWith({ apiVersion: 67 }), { manifestApiVersion: 67 });
    expect(named(both.problems)).toEqual(['manifest-api-version package.xml', 'org-api-version target org']);
  });

  it('G15: API 67 agent projects are left alone: bundles below API 68 without an API 68 type are not checked', () => {
    const model = deltaOf([bundle('Old_Agent_1', { target: 'Old_Agent.v1', agent: 'Old_Agent', user: 'nobody@example.com' })], { Bot: ['Old_Agent'] });
    expect(agentChecksApply(model, 67)).toBe(false);
    expect(agentChecksApply(model, 68)).toBe(true);
    expect(agentChecksApply(deltaOf([definition('Check_Agent')]), 67)).toBe(true);
    expect(check(model, orgWith(), { manifestApiVersion: 67 })).toMatchObject({ problems: [], warnings: [] });
  });

  it('G15: a version that is active in the target is a problem, as Salesforce refused it', () => {
    const model = deltaOf([
      definition('Good_Agent'),
      version('Good_Agent#1'),
      bundle('Good_Agent_1', { target: 'Good_Agent.v1', agent: 'Good_Agent' }),
    ]);
    const org = orgWith({ agents: { Good_Agent: [{ number: 1, status: 'Active' }, { number: 2, status: 'Inactive' }] } });
    const result = check(model, org);
    expect(named(result.problems)).toEqual(['active-version AiAgentDefinitionVersion:Good_Agent#1']);
    expect(refused('deploy-active-version.json')).toEqual(['AiAgentDefinitionVersion:Good_Agent#1']);
    const inactive = orgWith({ agents: { Good_Agent: [{ number: 1, status: 'Inactive' }, { number: 2, status: 'Active' }] } });
    expect(check(model, inactive).problems).toEqual([]);
  });

  it('G15: the agent user is compared after the replacements, in the definition and in the bundle', () => {
    const parts = (user) => [
      definition('Good_Agent', { user }),
      version('Good_Agent#1'),
      bundle('Good_Agent_1', { target: 'Good_Agent.v1', agent: 'Good_Agent', user, rawUser: 'agent.source@example.com' }),
    ];
    const wrong = check(deltaOf(parts('agent.source@example.com')));
    expect(named(wrong.problems)).toEqual(['agent-user AiAgentDefinition:Good_Agent', 'agent-user AiAuthoringBundle:Good_Agent_1']);
    expect(wrong.problems[0].message).toContain('"agent.source@example.com"');
    expect(wrong.problems[0].message).toContain('botUser');
    expect(wrong.problems[1].message).toContain('default_agent_user');
    expect(check(deltaOf(parts('agent.target@example.com'))).problems).toEqual([]);
    const inactive = check(deltaOf(parts('agent.target@example.com')), orgWith({ active: [], inactive: ['agent.target@example.com'] }));
    expect(inactive.problems.map((p) => p.rule)).toEqual(['agent-user', 'agent-user']);
    expect(inactive.problems[0].message).toContain('inactive');
  });

  it('G15: an EinsteinServiceAgent without botUser is a warning, not a problem, and other agent types need no user', () => {
    const service = check(deltaOf([definition('Good_Agent', { user: null }), version('Good_Agent#1', false)]));
    expect(service.problems).toEqual([]);
    expect(named(service.warnings)).toEqual(['no-agent-user AiAgentDefinition:Good_Agent']);
    const employee = check(deltaOf([definition('Good_Agent', { user: null, type: 'AgentforceEmployeeAgent' }), version('Good_Agent#1', false)]));
    expect(employee).toEqual({ problems: [], warnings: [], notChecked: [] });
  });

  it('G15: a replacement that makes the deploy fail is a problem, and names the variable but no value', () => {
    const broken = {
      type: 'AiAgentDefinition',
      name: 'Good_Agent',
      files: [{ path: '/project/Good_Agent.aiAgentDefinition-meta.xml', raw: definitionXml(), text: null, error: '"TARGET_AGENT_USER" is not set in your environment.' }],
    };
    const result = check(deltaOf([broken, version('Good_Agent#1', false)]));
    expect(named(result.problems)).toEqual(['replacement AiAgentDefinition:Good_Agent']);
    expect(result.problems[0].message).toContain('TARGET_AGENT_USER');
  });

  it('G15: a raw default_agent_user that is not active is a warning for a bundle that will be published', () => {
    const model = deltaOf([bundle('Draft_Agent', { user: 'agent.target@example.com', rawUser: 'agent.source@example.com' })]);
    expect(check(model)).toEqual({ problems: [], warnings: [], notChecked: [] });
    const result = check(model, orgWith(), { publish: ['Draft_Agent'] });
    expect(result.problems).toEqual([]);
    expect(named(result.warnings)).toEqual(['publish-agent-user AiAuthoringBundle:Draft_Agent']);
    expect(result.warnings[0].message).toContain('"agent.source@example.com"');
  });

  it('G15: a question the org did not answer is reported as not checked, never as passed', () => {
    const model = deltaOf([
      definition('Good_Agent'),
      version('Good_Agent#1'),
      bundle('Good_Agent_1', { target: 'Good_Agent.v1', agent: 'Good_Agent' }),
      definition('Lone_Agent', { user: null, type: 'AgentforceEmployeeAgent' }),
      version('Late_Agent#3', false),
      bundle('Late_Agent_2', { target: 'Late_Agent.v2', agent: 'Late_Agent', user: null }),
      bundle('Lone_Agent', { user: null }),
    ]);
    const result = check(model, unansweredOrg());
    expect(result.problems).toEqual([]);
    expect(named(result.notChecked).sort()).toEqual([
      'active-version AiAgentDefinitionVersion:Good_Agent#1',
      'active-version AiAgentDefinitionVersion:Late_Agent#3',
      'agent-user AiAgentDefinition:Good_Agent',
      'agent-user AiAuthoringBundle:Good_Agent_1',
      'bundle-needs-version AiAuthoringBundle:Late_Agent_2',
      'definition-needs-version AiAgentDefinition:Lone_Agent',
      'draft-bundle-with-new-agent AiAuthoringBundle:Lone_Agent',
      'org-api-version target org',
      'version-needs-definition AiAgentDefinitionVersion:Late_Agent#3',
    ]);
    for (const item of result.notChecked) expect(item.message, item.rule).toContain('no answer');
  });

  it('G15: an agent whose name is not looked up in the org is reported as not checked', () => {
    const model = deltaOf([definition('ns__Agent', { user: null, type: 'AgentforceEmployeeAgent' })]);
    const org = orgWith();
    org.agents.notLookedUp.add('ns__agent');
    const result = check(model, org);
    expect(result.problems).toEqual([]);
    expect(named(result.notChecked)).toEqual(['definition-needs-version AiAgentDefinition:ns__Agent']);
  });

  it('G15: an agent name is an API name, so nothing else reaches sf or a query', () => {
    for (const ok of ['Good_Agent', 'A', 'ns__Agent_2']) expect(AGENT_NAME.test(ok), ok).toBe(true);
    for (const bad of ['', '1Agent', 'Good Agent', "Good'Agent", 'Good-Agent', '--json', 'A#1', 'Ä', `A${'b'.repeat(80)}`, 'Good\nAgent']) {
      expect(AGENT_NAME.test(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('G15: an Agent Script version without its bundle is accepted for an agent that is in the target, as Salesforce accepted it', () => {
    const accepted = fixture('deploy-new-version-alone-existing-agent.json');
    expect(accepted.result.success).toBe(true);
    expect([...new Set(accepted.result.files.map((f) => `${f.type}:${f.fullName}`))]).toEqual(['AiAgentDefinitionVersion:Live_Agent#3']);

    const alone = deltaOf([version('Live_Agent#3')]);
    const newVersion = check(alone, orgWith({ agents: { Live_Agent: [{ number: 1, status: 'Inactive' }, { number: 2, status: 'Active' }] } }));
    expect(newVersion.problems).toEqual([]);
    expect(named(newVersion.warnings)).toEqual(['script-needs-bundle AiAgentDefinitionVersion:Live_Agent#3']);
    expect(newVersion.warnings[0].message).toContain('without its Agent Script source');
    expect(newVersion.warnings[0].message).toContain('<target>Live_Agent.v3</target>');

    const knownVersion = check(alone, orgWith({ agents: { Live_Agent: [{ number: 3, status: 'Inactive' }] } }));
    expect(knownVersion).toEqual({ problems: [], warnings: [], notChecked: [] });

    const withDefinition = check(deltaOf([definition('Live_Agent'), version('Live_Agent#3')]), orgWith({ agents: { Live_Agent: [{ number: 2, status: 'Active' }] } }));
    expect(withDefinition.problems).toEqual([]);
  });

  it('G15: an Agent Script version without its bundle is a problem only for an agent that is not in the target, and not checked when the org gave no answer', () => {
    const alone = deltaOf([definition('Live_Agent'), version('Live_Agent#3')]);
    const fresh = check(alone);
    expect(named(fresh.problems)).toEqual(['script-needs-bundle AiAgentDefinitionVersion:Live_Agent#3']);
    expect(fresh.problems[0].message).toContain('is not in the target org');

    const unknown = check(alone, unansweredOrg());
    expect(unknown.problems).toEqual([]);
    expect(named(unknown.notChecked)).toContain('script-needs-bundle AiAgentDefinitionVersion:Live_Agent#3');

    const complete = deltaOf([definition('Live_Agent'), version('Live_Agent#3'), bundle('Live_Agent_3', { target: 'Live_Agent.v3', agent: 'Live_Agent' })]);
    expect(named(check(complete, unansweredOrg()).notChecked)).not.toContain('script-needs-bundle AiAgentDefinitionVersion:Live_Agent#3');
  });

  const REAL_SCRIPT = fs.readFileSync(
    path.join(FIXTURES, 'project', 'force-app', 'main', 'default', 'aiAuthoringBundles', 'Good_Agent_1', 'Good_Agent_1.agent'),
    'utf8',
  );
  const NAME_LINE = '    developer_name: "Good_Agent"';
  const USER_LINE = '    default_agent_user: "agent.source@example.com"';
  const scripted = (edit) => {
    const script = edit(REAL_SCRIPT);
    expect(script).not.toBe(REAL_SCRIPT);
    return readAgentDelta({ AiAuthoringBundle: ['Good_Agent_1'] }, [
      { type: 'AiAuthoringBundle', name: 'Good_Agent_1', files: [file('Good_Agent_1.bundle-meta.xml', bundleXml(null)), file('Good_Agent_1.agent', script)] },
    ]).bundles[0];
  };

  it('G15: the Agent Script reader takes comments and a space before the colon, which are valid Agent Script', () => {
    const forms = {
      'a comment behind the quoted user': (s) => s.replace(USER_LINE, `${USER_LINE}  # the user of the source org`),
      'a comment right behind the quoted user': (s) => s.replace(USER_LINE, `${USER_LINE}# the user`),
      'a comment behind config:': (s) => s.replace('\nconfig:\n', '\nconfig:   # who the agent is\n'),
      'a comment line at column 0 inside the block': (s) => s.replace(NAME_LINE, `# a note\n${NAME_LINE}\n# default_agent_user: "nobody@example.com"`),
      'a space before the colon': (s) =>
        s.replace('\nconfig:\n', '\nconfig :\n').replace(NAME_LINE, NAME_LINE.replace(':', ' :')).replace(USER_LINE, USER_LINE.replace(':', ' :')),
      'all of them': (s) =>
        s
          .replace('\nconfig:\n', '\nconfig : # who\n# a note\n')
          .replace(NAME_LINE, `${NAME_LINE.replace(':', ' :')} # name`)
          .replace(USER_LINE, `${USER_LINE.replace(':', ' :')}   # user`),
      'Windows line ends': (s) => s.replaceAll('\n', '\r\n'),
    };
    for (const [form, edit] of Object.entries(forms)) {
      const read = scripted(edit);
      expect(read.agent, form).toBe('Good_Agent');
      expect(read.agentUser, form).toBe('agent.source@example.com');
      expect(read.rawAgentUser, form).toBe('agent.source@example.com');
      expect(read.userLineUnread, form).toBe(false);
    }
    const hash = scripted((s) => s.replace(USER_LINE, '    default_agent_user: "agent#1@example.com" # x'));
    expect(hash.agentUser).toBe('agent#1@example.com');
    const none = scripted((s) => s.replace(`${USER_LINE}\n`, ''));
    expect(none).toMatchObject({ agentUser: null, userLineUnread: false });
    const empty = scripted((s) => s.replace(USER_LINE, '    default_agent_user: ""  # none yet'));
    expect(empty).toMatchObject({ agentUser: null, userLineUnread: false });
  });

  it('G15: a user line that is there and cannot be read is reported as not checked, never as passed', () => {
    const unread = {
      'single quotes': (s) => s.replace(USER_LINE, "    default_agent_user: 'agent.source@example.com'"),
      'a quote that does not end': (s) => s.replace(USER_LINE, '    default_agent_user: "agent.source@example.com'),
      'text behind the quoted user': (s) => s.replace(USER_LINE, `${USER_LINE} and more`),
      'a byte order mark before config:': (s) => `\uFEFF${s.slice(s.indexOf('config:'))}`,
    };
    for (const [form, edit] of Object.entries(unread)) {
      const read = scripted(edit);
      expect(read.agentUser, form).toBe(null);
      expect(read.userLineUnread, form).toBe(true);
      const model = { ...deltaOf([]), bundles: [read] };
      const result = check(model, orgWith({ active: [] }));
      expect(result.problems, form).toEqual([]);
      expect(named(result.notChecked), form).toEqual(['agent-user AiAuthoringBundle:Good_Agent_1']);
      expect(result.notChecked[0].message, form).toBe('Not checked: the default_agent_user line of its Agent Script file could not be read.');
    }
  });

  it('G15: a version number is digits only', () => {
    const read = (member) => readAgentDelta({ AiAgentDefinitionVersion: [member] }, [version(member)]).versions[0];
    expect(read('Good_Agent#12')).toMatchObject({ agent: 'Good_Agent', version: 12 });
    for (const member of ['Good_Agent#1e3', 'Good_Agent#0x10', 'Good_Agent#1.0', 'Good_Agent# 1', 'Good_Agent#-1', 'Good_Agent#', 'Good_Agent#1 ', 'Good_Agent']) {
      expect(read(member), member).toMatchObject({ agent: member, version: null });
    }
  });

  it('G15: bundles in a manifest below API 68 are reported as not checked, with the reason', () => {
    const model = deltaOf([bundle('Old_Agent_1', { target: 'Old_Agent.v1', agent: 'Old_Agent', user: 'nobody@example.com' })], { Bot: ['Old_Agent'] });
    const result = checkAgentRelease({ model, org: null, manifestApiVersion: 67 });
    expect(result.problems).toEqual([]);
    expect(result.notChecked).toEqual([
      {
        rule: 'manifest-api-version',
        component: 'AiAuthoringBundle:Old_Agent_1',
        message: 'Not checked: the manifest is at API version 67.0, and sfdt checks agent bundles from API version 68.0.',
      },
    ]);
  });

  it('G15: a member that is not found in the project is reported as not checked, also when nothing else is left to check', () => {
    const model = readAgentDelta({ AiAgentDefinition: ['Gone_Agent'], AiAuthoringBundle: ['Gone_Agent_1'] }, []);
    const result = checkAgentRelease({ model, org: null, manifestApiVersion: 68 });
    expect(result.problems).toEqual([]);
    expect(named(result.notChecked)).toEqual(['source AiAgentDefinition:Gone_Agent', 'source AiAuthoringBundle:Gone_Agent_1']);
    for (const item of result.notChecked) {
      expect(item.message).toBe("Not checked: sfdt did not find it in the project's package directories (.forceignore can leave it out), so its rules were not checked.");
    }
  });
});
