import { escapeSoql } from '@sfdt/flow-core';
import { execa } from './exec.js';
import { query, safeParse } from './org-query.js';
import { showControlChars } from './control-chars.js';
import { AGENT_NAME } from './agent-release-checks.js';

const ORG_TIMEOUT_MS = 120_000;

const reasonOf = (err) => showControlChars(String(err?.message ?? err).split(/\r?\n/)[0]) || 'the org gave no answer';
const quoted = (values) => values.map((value) => `'${escapeSoql(value)}'`).join(',');
const isLookedUp = (name) => AGENT_NAME.test(name) && !name.includes('__');

export async function readOrgApiVersion(org) {
  try {
    const res = await execa('sf', ['org', 'display', '--target-org', org, '--json'], { timeout: ORG_TIMEOUT_MS });
    const value = parseFloat(safeParse(res.stdout)?.result?.apiVersion);
    if (!Number.isFinite(value)) return { known: false, value: null, reason: 'sf org display gave no API version' };
    return { known: true, value };
  } catch (err) {
    return { known: false, value: null, reason: reasonOf(err) };
  }
}

export async function readOrgAgents(org, names = []) {
  const asked = names.filter(isLookedUp);
  const notLookedUp = new Set(names.filter((name) => !isLookedUp(name)).map((name) => name.toLowerCase()));
  const byName = new Map();
  if (!asked.length) return { known: true, byName, notLookedUp };
  const wanted = new Set(asked.map((name) => name.toLowerCase()));
  try {
    const records = await query(
      org,
      `SELECT DeveloperName, (SELECT VersionNumber, Status FROM BotVersions) FROM BotDefinition WHERE DeveloperName IN (${quoted(asked)})`,
      { strict: true, timeoutMs: ORG_TIMEOUT_MS },
    );
    for (const record of records) {
      const name = String(record?.DeveloperName ?? '');
      if (!wanted.has(name.toLowerCase())) continue;
      const versions = (record.BotVersions?.records ?? []).map((v) => ({ number: Number(v.VersionNumber), status: String(v.Status ?? '') }));
      byName.set(name.toLowerCase(), { name, versions });
    }
    return { known: true, byName, notLookedUp };
  } catch (err) {
    return { known: false, reason: reasonOf(err), byName, notLookedUp };
  }
}

export async function readOrgUsers(org, usernames = []) {
  const active = new Set();
  const inactive = new Set();
  if (!usernames.length) return { known: true, active, inactive };
  try {
    const records = await query(org, `SELECT Username, IsActive FROM User WHERE Username IN (${quoted(usernames)})`, {
      strict: true,
      timeoutMs: ORG_TIMEOUT_MS,
    });
    for (const record of records) {
      if (typeof record?.Username !== 'string') continue;
      (record.IsActive === true ? active : inactive).add(record.Username);
    }
    return { known: true, active, inactive };
  } catch (err) {
    return { known: false, reason: reasonOf(err), active, inactive };
  }
}

export async function readAgentOrgState(org, { agents = [], usernames = [], apiVersion = true } = {}) {
  const [version, orgAgents, users] = await Promise.all([
    apiVersion ? readOrgApiVersion(org) : { known: false, value: null, reason: 'not asked' },
    readOrgAgents(org, agents),
    readOrgUsers(org, usernames),
  ]);
  return { apiVersion: version, agents: orgAgents, users };
}

export async function readAgentVersionNumbers(org, agent) {
  const read = await readOrgAgents(org, [agent]);
  if (!read.known) return { known: false, reason: read.reason, numbers: [] };
  if (read.notLookedUp.size) return { known: false, reason: `the name ${agent} is not looked up in the org`, numbers: [] };
  const numbers = (read.byName.get(agent.toLowerCase())?.versions ?? []).map((v) => v.number).filter(Number.isInteger);
  return { known: true, numbers };
}
