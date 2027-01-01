import { execa } from './exec.js';
import { safeParse } from './org-query.js';
import { showControlCharsPerLine } from './control-chars.js';
import { AGENT_NAME } from './agent-release-checks.js';
import { readAgentVersionNumbers } from './agent-release-org.js';

const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const oneLine = (value) => showControlCharsPerLine(value, { trim: true }).join(' ');

export function agentFlagsUsageError(options = {}) {
  if (options.smart) return null;
  const flags = [options.publishAgents && '--publish-agents', options.activateAgents && '--activate-agents'].filter(Boolean);
  if (!flags.length) return null;
  const err = new Error(`${flags.join(' and ')} need${flags.length === 1 ? 's' : ''} --smart. Nothing was run.`);
  err.exitCode = 2;
  return err;
}

function apiName(value, what) {
  if (!AGENT_NAME.test(String(value))) throw new Error(`${oneLine(value)} is not an API name, so it is not used as ${what}.`);
  return String(value);
}

export function buildPublishArgs(bundle, org) {
  return ['agent', 'publish', 'authoring-bundle', '--api-name', apiName(bundle, 'a bundle name'), '--target-org', org, '--skip-retrieve', '--json'];
}

export function buildActivateArgs(agent, version, org) {
  if (!Number.isInteger(version) || version < 1) throw new Error(`${oneLine(version)} is not a version number.`);
  return ['agent', 'activate', '--api-name', apiName(agent, 'an agent name'), '--version', String(version), '--target-org', org, '--json'];
}

export function planAgentRelease(model, options = {}) {
  const plan = { publish: [], activate: [] };
  const hasCommittedVersion = (agent) =>
    model.versions.some((v) => sameName(v.agent, agent)) || model.bundles.some((b) => b.target && sameName(b.agent, agent));

  if (options.publishAgents) {
    for (const b of model.bundles.filter((bundle) => !bundle.target)) {
      const entry = { bundle: b.name, agent: b.agent };
      if (!AGENT_NAME.test(b.name) || !AGENT_NAME.test(b.agent)) {
        plan.publish.push({ ...entry, status: 'skipped', reason: 'the bundle or agent name is not an API name' });
      } else if (hasCommittedVersion(b.agent)) {
        plan.publish.push({
          ...entry,
          status: 'skipped',
          reason: `the delta carries a committed version of ${b.agent}, and publishing would add a duplicate version`,
        });
      } else {
        plan.publish.push({ ...entry, status: 'planned' });
      }
    }
  }

  if (options.activateAgents) {
    const highest = new Map();
    for (const v of model.versions.filter((version) => Number.isInteger(version.version))) {
      const key = v.agent.toLowerCase();
      if (!highest.has(key) || highest.get(key).version < v.version) highest.set(key, { agent: v.agent, version: v.version });
    }
    for (const entry of highest.values()) {
      if (AGENT_NAME.test(entry.agent)) plan.activate.push({ ...entry, status: 'planned' });
      else plan.activate.push({ ...entry, status: 'skipped', reason: 'the agent name is not an API name' });
    }
    for (const p of plan.publish.filter((entry) => entry.status === 'planned')) {
      plan.activate.push({ agent: p.agent, version: null, bundle: p.bundle, status: 'planned' });
    }
  }
  return plan;
}

async function runSf(args, cwd) {
  let res;
  try {
    res = await execa('sf', args, { cwd, reject: false });
  } catch (err) {
    res = err;
  }
  const reply = safeParse(res?.stdout) ?? safeParse(res?.stderr);
  if (!reply || typeof reply !== 'object') {
    const said = oneLine(res?.stderr || res?.shortMessage || res?.message || '');
    const ended = res?.exitCode === 0;
    return { ok: false, unknown: ended, message: ended || !said ? 'the answer of sf could not be read' : said };
  }
  if (res.exitCode === 0 && (reply.status ?? 0) === 0 && reply.result?.success === true) return { ok: true, result: reply.result };
  return { ok: false, message: oneLine(reply.message) || 'sf reported no success' };
}

async function newVersionOf(org, agent, publishedAs, before) {
  if (!sameName(agent, publishedAs)) {
    return { version: null, reason: `sf published it as ${publishedAs}, whose versions were not read before the publish` };
  }
  if (!before.known) return { version: null, reason: `the versions of ${agent} could not be read before the publish (${before.reason})` };
  const after = await readAgentVersionNumbers(org, agent);
  if (!after.known) return { version: null, reason: `the versions of ${agent} could not be read after the publish (${after.reason})` };
  const added = [...new Set(after.numbers)].filter((number) => !before.numbers.includes(number)).sort((a, b) => a - b);
  if (!added.length) return { version: null, reason: `the org shows no new version of ${agent}` };
  if (added.length > 1) {
    const listed = `${added.slice(0, -1).join(', ')} and ${added.at(-1)}`;
    return { version: null, reason: `the org shows the new versions ${listed} of ${agent}, and sfdt cannot tell which one this run published` };
  }
  return { version: added[0], reason: null };
}

export async function runAgentRelease(plan, { org, cwd, print }) {
  const published = plan.publish.map((entry) => ({ ...entry }));
  const activated = plan.activate.map((entry) => ({ ...entry }));
  const wantsActivation = (bundle) => activated.some((entry) => entry.bundle === bundle);
  let failure = null;

  for (const entry of published) {
    if (entry.status !== 'planned') continue;
    if (failure) {
      entry.status = 'not-attempted';
      continue;
    }
    const before = await readAgentVersionNumbers(org, entry.agent);
    print.info(`Publishing the bundle ${entry.bundle} to ${org}...`);
    const run = await runSf(buildPublishArgs(entry.bundle, org), cwd);
    if (!run.ok) {
      entry.status = run.unknown ? 'unknown' : 'failed';
      entry.reason = run.message;
      failure = run.unknown
        ? `The metadata was deployed. The bundle ${entry.bundle} may have been published: sf ended with exit code 0, and its answer could not be read. Check the versions of ${entry.agent} in ${org} before you run this again: a publish adds a version each time.`
        : `The metadata was deployed, but the bundle ${entry.bundle} was not published: ${run.message}`;
      continue;
    }
    const publishedAs = AGENT_NAME.test(String(run.result.botDeveloperName ?? '')) ? run.result.botDeveloperName : entry.agent;
    const learned = await newVersionOf(org, entry.agent, publishedAs, before);
    entry.agent = publishedAs;
    entry.version = learned.version;
    entry.status = 'published';
    if (learned.reason) entry.reason = learned.reason;
    if (learned.version !== null) print.success(`Published ${entry.bundle}: version ${learned.version} of ${publishedAs}.`);
    else if (!wantsActivation(entry.bundle)) print.warning(`Published ${entry.bundle}, but its new version number is not known: ${learned.reason}.`);
  }

  for (const entry of activated) {
    if (entry.status !== 'planned') continue;
    if (failure) {
      entry.status = 'not-attempted';
      continue;
    }
    if (entry.bundle) {
      const source = published.find((p) => p.bundle === entry.bundle);
      entry.agent = source.agent;
      entry.version = source.version;
      if (entry.version === null) {
        entry.status = 'skipped';
        entry.reason = 'the new version number is not known';
        failure = `The metadata was deployed and ${source.bundle} was published, but its new version number is not known (${source.reason}), so it was not activated.`;
        continue;
      }
    }
    print.info(`Activating version ${entry.version} of ${entry.agent} in ${org}...`);
    const run = await runSf(buildActivateArgs(entry.agent, entry.version, org), cwd);
    if (run.ok) {
      entry.status = 'activated';
      print.success(`Activated version ${entry.version} of ${entry.agent}.`);
    } else {
      entry.status = 'failed';
      entry.reason = run.message;
      failure = `The metadata was deployed, but version ${entry.version} of ${entry.agent} was not activated: ${run.message}`;
    }
  }

  return { published, activated, failure };
}
