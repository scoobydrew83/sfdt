export const AGENT_TYPES = ['AiAgentDefinition', 'AiAgentDefinitionVersion', 'AiAuthoringBundle'];
export const AGENT_CHECK_MODES = ['block', 'warn', 'off'];
export const DEFAULT_AGENT_CHECK_MODE = 'block';
export const AGENT_API_VERSION = 68;
export const AGENT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

const SERVICE_AGENT = 'EinsteinServiceAgent';
const MANIFEST = 'package.xml';
const TARGET_ORG = 'target org';
const AGENT_USER_KEY = 'default_agent_user';

const membersOf = (additive, type) => Array.from(additive?.[type] ?? []);
const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

export function hasAgentMetadata(additive) {
  return AGENT_TYPES.some((type) => membersOf(additive, type).length > 0);
}

export function resolveAgentChecksMode(config) {
  const raw = config?.deployment?.smart?.agentChecks ?? DEFAULT_AGENT_CHECK_MODE;
  if (!AGENT_CHECK_MODES.includes(raw)) {
    const err = new Error(`Unknown agent checks mode "${String(raw).replace(/[\r\n]+/g, ' ')}": use one of ${AGENT_CHECK_MODES.join(', ')}.`);
    err.exitCode = 2;
    throw err;
  }
  return raw;
}

const fromXmlText = (text) =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&');

function xmlValue(xml, tag) {
  if (typeof xml !== 'string') return null;
  const match = xml.replace(/<!--[\s\S]*?-->/g, '').match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  const value = match ? fromXmlText(match[1]).trim() : '';
  return value || null;
}

const SCRIPT_VALUE = /^\s*(?:"([^"]*)"\s*|([^\s"'#][^\s"']*)(?:\s+|$))?(?:#.*)?$/;

function agentScriptConfig(script, key) {
  if (typeof script !== 'string') return { value: null, unread: false };
  const lines = script.split(/\r?\n/);
  const entry = new RegExp(`^\\s+${key}\\s*:(.*)$`);
  const start = lines.findIndex((line) => /^config\s*:\s*(?:#.*)?$/.test(line));
  for (const line of start < 0 ? [] : lines.slice(start + 1)) {
    if (line.startsWith('#')) continue;
    if (/^\S/.test(line)) break;
    const match = line.match(entry);
    if (!match) continue;
    const value = SCRIPT_VALUE.exec(match[1]);
    return value ? { value: (value[1] ?? value[2] ?? '').trim() || null, unread: false } : { value: null, unread: true };
  }
  return { value: null, unread: new RegExp(`^\\s*${key}\\s*:`, 'm').test(script) };
}

function versionMember(member) {
  const match = /^(.+)#(\d+)$/.exec(member);
  return match ? { agent: match[1], version: Number(match[2]) } : { agent: member, version: null };
}

function botVersionMember(member) {
  const match = /^(.+)\.v(\d+)$/.exec(member);
  return match ? { agent: match[1], version: Number(match[2]) } : { agent: member, version: null };
}

const fileEnding = (component, ending) => component.files.find((f) => f.path.endsWith(ending)) ?? null;

export function readAgentDelta(additive, components = []) {
  const model = { definitions: [], versions: [], bundles: [], bots: membersOf(additive, 'Bot'), botVersions: [], notSent: [], replacementErrors: [] };
  for (const member of membersOf(additive, 'BotVersion')) model.botVersions.push({ member, ...botVersionMember(member) });

  const inSource = (type, name) => components.find((c) => c.type === type && sameName(c.name, name)) ?? null;
  for (const type of AGENT_TYPES) {
    for (const name of membersOf(additive, type)) {
      const label = `${type}:${name}`;
      const component = inSource(type, name);
      if (!component) {
        model.notSent.push(label);
        continue;
      }
      for (const f of component.files) if (f.error) model.replacementErrors.push({ component: label, file: f.path, message: f.error });
      const xml = fileEnding(component, '-meta.xml');
      if (type === 'AiAgentDefinition') {
        model.definitions.push({ name, component: label, agentType: xmlValue(xml?.raw, 'agentType'), botUser: xmlValue(xml?.text, 'botUser') });
      } else if (type === 'AiAgentDefinitionVersion') {
        model.versions.push({ ...versionMember(name), component: label, script: xmlValue(xml?.raw, 'isScriptCompatibleAgent') === 'true' });
      } else {
        const script = fileEnding(component, '.agent');
        const target = xmlValue(xml?.raw, 'target');
        const committed = target ? botVersionMember(target) : null;
        const user = agentScriptConfig(script?.text, AGENT_USER_KEY);
        model.bundles.push({
          name,
          component: label,
          target,
          agent: committed?.agent ?? agentScriptConfig(script?.raw, 'developer_name').value ?? name,
          version: committed?.version ?? null,
          agentUser: user.value,
          rawAgentUser: agentScriptConfig(script?.raw, AGENT_USER_KEY).value,
          userLineUnread: user.unread,
        });
      }
    }
  }
  return model;
}

export const usesApi68Types = (model) => model.definitions.length > 0 || model.versions.length > 0;

export function agentChecksApply(model, manifestApiVersion) {
  if (usesApi68Types(model)) return true;
  if (!model.bundles.length) return false;
  return !(Number.isFinite(manifestApiVersion) && manifestApiVersion < AGENT_API_VERSION);
}

export function agentNamesOf(model) {
  const names = new Map();
  for (const name of [...model.definitions.map((d) => d.name), ...model.versions.map((v) => v.agent), ...model.bundles.map((b) => b.agent)]) {
    if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  return [...names.values()];
}

export function agentUsersOf(model, publish = []) {
  const users = [
    ...model.definitions.map((d) => d.botUser),
    ...model.bundles.map((b) => b.agentUser),
    ...model.bundles.filter((b) => publish.includes(b.name)).map((b) => b.rawAgentUser),
  ];
  return [...new Set(users.filter(Boolean))];
}

function lookUp(org, agent) {
  const key = agent.toLowerCase();
  if (!org.agents.known) return { known: false, reason: org.agents.reason };
  if (org.agents.notLookedUp?.has(key)) return { known: false, reason: `the name ${agent} is not looked up in the org` };
  const found = org.agents.byName.get(key);
  return { known: true, exists: !!found, versions: found?.versions ?? [] };
}

function userState(org, username) {
  if (!org.users.known) return { known: false, reason: org.users.reason };
  const key = username.toLowerCase();
  const has = (set) => [...set].some((u) => u.toLowerCase() === key);
  return { known: true, active: has(org.users.active), inactive: has(org.users.inactive) };
}

const API_VERSION_TEXT = `${AGENT_API_VERSION}.0`;

export function checkAgentRelease({ model, org, manifestApiVersion = null, publish = [] }) {
  const problems = [];
  const warnings = [];
  const notChecked = [];
  const problem = (rule, component, message, fix) => problems.push({ rule, component, message, fix });
  const unanswered = (rule, component, reason) => notChecked.push({ rule, component, message: `Not checked: ${reason}.` });
  const definitionOf = (agent) => model.definitions.find((d) => sameName(d.name, agent));
  const versionsOf = (agent) => model.versions.filter((v) => sameName(v.agent, agent));

  for (const label of model.notSent) {
    unanswered('source', label, "sfdt did not find it in the project's package directories (.forceignore can leave it out), so its rules were not checked");
  }
  if (!agentChecksApply(model, manifestApiVersion)) {
    for (const b of model.bundles) {
      unanswered(
        'manifest-api-version',
        b.component,
        `the manifest is at API version ${manifestApiVersion.toFixed(1)}, and sfdt checks agent bundles from API version ${API_VERSION_TEXT}`,
      );
    }
    return { problems, warnings, notChecked };
  }
  for (const e of model.replacementErrors) {
    problem(
      'replacement',
      e.component,
      `A replacement of sfdx-project.json cannot be applied to ${e.file}: ${e.message} The deploy fails on it.`,
      'Set the variable or restore the file the replacement names, or add allowUnsetEnvVariable to the replacement.',
    );
  }

  if (usesApi68Types(model)) {
    if (!Number.isFinite(manifestApiVersion)) {
      unanswered('manifest-api-version', MANIFEST, 'the API version of the manifest could not be read');
    } else if (manifestApiVersion < AGENT_API_VERSION) {
      problem(
        'manifest-api-version',
        MANIFEST,
        `The manifest is at API version ${manifestApiVersion.toFixed(1)}. AiAgentDefinition and AiAgentDefinitionVersion deploy from API version ${API_VERSION_TEXT}.`,
        `Set sourceApiVersion to ${API_VERSION_TEXT} or later in sfdx-project.json.`,
      );
    }
    if (!org.apiVersion.known) {
      unanswered('org-api-version', TARGET_ORG, org.apiVersion.reason);
    } else if (org.apiVersion.value < AGENT_API_VERSION) {
      problem(
        'org-api-version',
        TARGET_ORG,
        `The target org is at API version ${org.apiVersion.value.toFixed(1)}. AiAgentDefinition and AiAgentDefinitionVersion need an org at ${API_VERSION_TEXT} or later.`,
        `Deploy the agent to an org on API ${API_VERSION_TEXT} or later.`,
      );
    }
  }

  for (const d of model.definitions) {
    if (versionsOf(d.name).length) continue;
    const target = lookUp(org, d.name);
    if (!target.known) unanswered('definition-needs-version', d.component, target.reason);
    else if (!target.exists) {
      problem(
        'definition-needs-version',
        d.component,
        `The agent ${d.name} is not in the target org and the delta holds none of its versions. Salesforce refuses a new AiAgentDefinition without at least one AiAgentDefinitionVersion.`,
        `Add a version of the agent (AiAgentDefinitionVersion:${d.name}#<n>) to the same deploy.`,
      );
    }
  }

  for (const v of model.versions) {
    const target = lookUp(org, v.agent);
    if (!definitionOf(v.agent)) {
      if (!target.known) unanswered('version-needs-definition', v.component, target.reason);
      else if (!target.exists) {
        problem(
          'version-needs-definition',
          v.component,
          `The agent ${v.agent} is not in the target org and its definition is not in the delta. Salesforce refuses a version whose AiAgentDefinition does not exist.`,
          `Add AiAgentDefinition:${v.agent} to the same deploy.`,
        );
      }
    }
    if (v.script && !model.bundles.some((b) => b.target && sameName(b.agent, v.agent) && b.version === v.version)) {
      const bundleFix = `Add the AiAuthoringBundle with <target>${v.agent}.v${v.version}</target> to the same deploy.`;
      if (!target.known) unanswered('script-needs-bundle', v.component, target.reason);
      else if (!target.exists) {
        problem(
          'script-needs-bundle',
          v.component,
          `${v.agent}#${v.version} is built with Agent Script, the delta does not hold its committed bundle, and the agent ${v.agent} is not in the target org. Salesforce refuses the version of a new agent without its Agent Script source.`,
          bundleFix,
        );
      } else if (!target.versions.some((t) => t.number === v.version)) {
        warnings.push({
          rule: 'script-needs-bundle',
          component: v.component,
          message: `${v.agent}#${v.version} is built with Agent Script and the delta does not hold its committed bundle. Salesforce accepts it, because the agent is in the target org, and the version is then there without its Agent Script source. ${bundleFix}`,
        });
      }
    }
    if (!target.known) unanswered('active-version', v.component, target.reason);
    else if (target.versions.some((t) => t.number === v.version && String(t.status).toLowerCase() === 'active')) {
      problem(
        'active-version',
        v.component,
        `Version ${v.version} of ${v.agent} is active in the target org. Salesforce refuses a change to an active version.`,
        'Deploy the change as a new version of the agent.',
      );
    }
  }

  for (const b of model.bundles) {
    const target = lookUp(org, b.agent);
    if (!b.target) {
      if (!definitionOf(b.agent)) continue;
      if (!target.known) unanswered('draft-bundle-with-new-agent', b.component, target.reason);
      else if (!target.exists) {
        problem(
          'draft-bundle-with-new-agent',
          b.component,
          `The bundle ${b.name} has no <target>, so it is a draft, and the delta creates the agent ${b.agent} in the target org. Salesforce refuses the two together: the draft is not the source of a version, and the agent takes its name.`,
          `Deploy the committed bundle of each version (<target>${b.agent}.v<n></target>) and leave the draft out of this deploy.`,
        );
      }
      continue;
    }
    const sent =
      versionsOf(b.agent).some((v) => v.version === b.version) ||
      model.bots.some((bot) => sameName(bot, b.agent)) ||
      model.botVersions.some((bv) => sameName(bv.agent, b.agent) && bv.version === b.version);
    if (sent) continue;
    if (!target.known) unanswered('bundle-needs-version', b.component, target.reason);
    else if (!target.versions.some((t) => t.number === b.version)) {
      problem(
        'bundle-needs-version',
        b.component,
        `The bundle ${b.name} is the Agent Script source of ${b.target}, and that version is neither in the delta nor in the target org.`,
        `Add AiAgentDefinitionVersion:${b.agent}#${b.version} to the same deploy.`,
      );
    }
  }

  const api68Agent = (agent) => !!definitionOf(agent) || versionsOf(agent).length > 0;
  const legacyFix = 'Deploy the agent as AiAgentDefinition and AiAgentDefinitionVersion or as Bot and BotVersion, not both in one deploy.';
  for (const bot of model.bots.filter(api68Agent)) {
    problem('legacy-mix', `Bot:${bot}`, `Bot:${bot} and the AiAgentDefinition metadata of ${bot} define the same agent. Salesforce refuses both in one deploy.`, legacyFix);
  }
  for (const bv of model.botVersions.filter((v) => api68Agent(v.agent))) {
    problem(
      'legacy-mix',
      `BotVersion:${bv.member}`,
      `BotVersion:${bv.member} and the AiAgentDefinition metadata of ${bv.agent} define the same agent. Salesforce refuses both in one deploy.`,
      legacyFix,
    );
  }

  const checkUser = (component, field, username) => {
    const state = userState(org, username);
    if (!state.known) unanswered('agent-user', component, state.reason);
    else if (!state.active) {
      problem(
        'agent-user',
        component,
        `The agent user "${username}" (${field}) is ${state.inactive ? 'inactive' : 'not a user'} in the target org. Salesforce accepts the deploy, and the agent then has no user and cannot be activated.`,
        "Set the target org's agent user before the deploy, for example with a replacement in sfdx-project.json.",
      );
    }
  };
  for (const d of model.definitions) {
    if (d.botUser) checkUser(d.component, 'botUser', d.botUser);
    else if (d.agentType === SERVICE_AGENT && !model.replacementErrors.some((e) => e.component === d.component)) {
      warnings.push({
        rule: 'no-agent-user',
        component: d.component,
        message: `${d.name} is an ${SERVICE_AGENT} without a botUser. Assign an agent user in Setup before the agent is activated.`,
      });
    }
  }
  for (const b of model.bundles) {
    if (b.userLineUnread) unanswered('agent-user', b.component, `the ${AGENT_USER_KEY} line of its Agent Script file could not be read`);
    if (b.agentUser) checkUser(b.component, AGENT_USER_KEY, b.agentUser);
    if (!publish.includes(b.name) || !b.rawAgentUser || sameName(b.rawAgentUser, b.agentUser ?? '')) continue;
    const state = userState(org, b.rawAgentUser);
    if (state.known && !state.active) {
      warnings.push({
        rule: 'publish-agent-user',
        component: b.component,
        message: `Publishing reads ${b.name} as the file is, without the replacements of sfdx-project.json, and its default_agent_user "${b.rawAgentUser}" is not an active user in the target org.`,
      });
    }
  }

  return { problems, warnings, notChecked };
}
