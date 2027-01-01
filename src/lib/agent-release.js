import fs from 'fs-extra';
import { print as defaultPrint } from './output.js';
import { showControlChars } from './control-chars.js';
import {
  hasAgentMetadata,
  resolveAgentChecksMode,
  readAgentDelta,
  agentChecksApply,
  usesApi68Types,
  agentNamesOf,
  agentUsersOf,
  checkAgentRelease,
} from './agent-release-checks.js';
import { readAgentSource } from './agent-release-source.js';
import { readAgentOrgState } from './agent-release-org.js';
import { planAgentRelease, runAgentRelease } from './agent-release-actions.js';

export const AGENT_CHECKS_BLOCKED = 'Agent checks (block): deploy stopped, nothing was deployed.';

const firstLine = (err) => String(err?.message ?? err).split(/\r?\n/)[0];
const isPlanned = (entry) => entry.status === 'planned';

async function manifestApiVersion(manifestPath) {
  try {
    const version = parseFloat((await fs.readFile(manifestPath, 'utf8')).match(/<version>([^<]+)<\/version>/)?.[1]);
    return Number.isFinite(version) ? version : null;
  } catch {
    return null;
  }
}

const cleaned = (items) =>
  items.map(({ rule, component, message, fix }) => ({
    rule,
    component: showControlChars(component),
    message: showControlChars(message),
    ...(fix ? { fix: showControlChars(fix) } : {}),
  }));

function printChecks(checks, print) {
  const { mode, blocked, problems, warnings, notChecked } = checks;
  const line = (item) => `  ${item.component} [${item.rule}]: ${item.message}`;
  if (problems.length) {
    const loud = blocked ? print.error : print.warning;
    loud(`Agent checks (${mode}): ${problems.length} problem(s) in the agent metadata of this delta:`);
    for (const item of problems) {
      print.step(line(item));
      print.step(`    Fix: ${item.fix}`);
    }
  }
  if (warnings.length) {
    print.warning(`Agent checks: ${warnings.length} warning(s):`);
    for (const item of warnings) print.step(line(item));
  }
  if (notChecked.length) {
    print.warning(`Agent checks: ${notChecked.length} check(s) without an answer:`);
    for (const item of notChecked) print.step(line(item));
  }
  if (!problems.length) {
    print.info(`Agent checks (${mode}): no problem found${notChecked.length ? ' in what could be checked' : ''}.`);
  } else if (blocked) {
    print.error(`${AGENT_CHECKS_BLOCKED} Fix the problems above, or set deployment.smart.agentChecks to "warn" to deploy anyway.`);
  } else {
    print.warning('Agent checks (warn): deploying anyway. Set deployment.smart.agentChecks to "block" to stop instead.');
  }
}

function printPlan(plan, { dryRun }, print) {
  for (const entry of plan.publish.filter((p) => p.status === 'skipped')) {
    print.info(`Not publishing the bundle ${showControlChars(entry.bundle)}: ${showControlChars(entry.reason)}.`);
  }
  for (const entry of plan.activate.filter((a) => a.status === 'skipped')) {
    print.warning(`Not activating ${showControlChars(entry.agent)}: ${entry.reason}.`);
  }
  if (!dryRun) return;
  for (const entry of plan.publish.filter(isPlanned)) print.info(`Would publish the bundle ${entry.bundle} (agent ${entry.agent}).`);
  for (const entry of plan.activate.filter(isPlanned)) {
    if (entry.bundle) print.info(`Would activate the version of ${entry.agent} that the publish creates.`);
    else print.info(`Would activate version ${entry.version} of ${entry.agent}.`);
  }
}

export async function prepareAgentRelease({ config, org, prep, options = {}, print = defaultPrint }) {
  if (!hasAgentMetadata(prep.additive)) {
    if (options.publishAgents || options.activateAgents) print.info('No agent metadata in the delta: nothing to publish or activate.');
    return null;
  }
  const mode = resolveAgentChecksMode(config);
  if (mode === 'off' && !options.publishAgents && !options.activateAgents) return { blocked: false, checks: null, plan: planAgentRelease(readAgentDelta({}, []), {}) };

  let model = readAgentDelta({}, []);
  let sourceError = null;
  try {
    model = readAgentDelta(prep.additive, (await readAgentSource({ additive: prep.additive, config })).components);
  } catch (err) {
    sourceError = firstLine(err);
  }
  const plan = planAgentRelease(model, options);
  const publish = plan.publish.filter(isPlanned).map((entry) => entry.bundle);

  let checks = null;
  if (mode !== 'off') {
    const apiVersion = await manifestApiVersion(prep.manifestPath);
    let found = { problems: [], warnings: [], notChecked: [] };
    if (sourceError) {
      found.notChecked.push({ rule: 'source', component: 'agent metadata', message: `Not checked: the agent metadata could not be read from the project (${sourceError}).` });
    } else if (!agentChecksApply(model, apiVersion)) {
      found = checkAgentRelease({ model, org: null, manifestApiVersion: apiVersion, publish });
    } else {
      print.info(`Agent checks (${mode}): comparing the agent metadata of the delta with ${showControlChars(org)}...`);
      const orgState = await readAgentOrgState(org, {
        agents: agentNamesOf(model),
        usernames: agentUsersOf(model, publish),
        apiVersion: usesApi68Types(model),
      });
      found = checkAgentRelease({ model, org: orgState, manifestApiVersion: apiVersion, publish });
    }
    checks = {
      mode,
      blocked: mode === 'block' && found.problems.length > 0,
      problems: cleaned(found.problems),
      warnings: cleaned(found.warnings),
      notChecked: cleaned(found.notChecked),
    };
    printChecks(checks, print);
  }
  if (!checks?.blocked) printPlan(plan, { dryRun: !!options.dryRun }, print);
  return { blocked: !!checks?.blocked, checks, plan };
}

const notAttempted = (entries) => entries.map((entry) => (isPlanned(entry) ? { ...entry, status: 'not-attempted' } : entry));

const actionsOf = (published, activated, status) => [
  ...published.filter((p) => p.status === status).map((p) => `publish ${p.bundle}`),
  ...activated.filter((a) => a.status === status).map((a) => `activate ${a.agent}`),
];

export async function finishAgentRelease(release, { config, org, options = {}, deployed = false, gated = null, print = defaultPrint }) {
  if (!release) return null;
  const { checks, plan } = release;
  const planned = [...plan.publish, ...plan.activate].some(isPlanned);
  if (!deployed || !planned) {
    const gateAfterDeploy = !deployed && !options.dryRun && gated?.salesforceOk === true && !!gated.advisoryGate?.failed;
    if (planned && gateAfterDeploy) {
      const left = actionsOf(plan.publish, plan.activate, 'planned').join(', ');
      print.warning(`Agent actions not attempted (${left}): the advisory gate failed the run. Salesforce completed the deploy and the metadata is in the org.`);
    }
    return { checks, published: notAttempted(plan.publish), activated: notAttempted(plan.activate), failure: null };
  }
  if (options.dryRun) return { checks, published: plan.publish, activated: plan.activate, failure: null };

  const done = await runAgentRelease(plan, { org, cwd: config._projectRoot, print });
  if (done.failure) {
    const left = actionsOf(done.published, done.activated, 'not-attempted');
    print.error(showControlChars(done.failure));
    if (left.length) print.warning(`Not attempted after this failure: ${left.join(', ')}.`);
  }
  return { checks, published: done.published, activated: done.activated, failure: done.failure ? showControlChars(done.failure) : null };
}

export function agentReleaseSummary(agents) {
  if (!agents?.failure) return {};
  return { agentRelease: { failure: agents.failure, notAttempted: actionsOf(agents.published, agents.activated, 'not-attempted') } };
}
