import path from 'path';
import { execa } from 'execa';
import fs from 'fs-extra';
import { isToolAvailable } from './tool-check.js';
import { getConfigDir, validateConfig, loadConfig } from './config.js';
import { isAiAvailable, aiUnavailableMessage } from './ai.js';
import { checkOrgInfo } from './monitor-runner.js';
import { maxStatus } from './check-status.js';

const NODE_FLOOR = [22, 19, 0]; // package.json engines: >=22.19.0

// Salesforce CLI's own Node.js floor, per release line (CLI 2.162.7: Node 22.20+, or 24.5+ on the
// 24 line; later lines are accepted). Checked against the npm package's `engines` on 2026-12-17.
// sfdt's own floor is NODE_FLOOR above (22.19: undici 8, a dependency of the Salesforce deploy
// library, requires it). The CLI's 22.20 floor stays a separate warning (DEC-05: sfdt's own floor
// moves to 22.20 in the next major release).
const SF_NODE_FLOORS = { 22: [22, 20, 0], 24: [24, 5, 0] };
const SF_NODE_FLOOR_TEXT = '22.20 (22 line) or 24.5 (24 line)';
const SF_FIX = 'update it with `sf update` (installer) or `npm install --global @salesforce/cli`';
const SF_DOCTOR_HINT = 'Run `sf doctor` to diagnose the Salesforce CLI install.';

function coreResult(name, status, detail) {
  return { name, status, detail };
}

function satisfiesFloor(versionString, floor) {
  const parts = String(versionString).replace(/^v/, '').split('.').map((n) => parseInt(n, 10));
  for (let i = 0; i < floor.length; i++) {
    // A missing or unparseable segment counts as 0 (conservatively "below") so a
    // malformed version like "22.x.0" can never silently fall through as satisfied.
    const got = Number.isInteger(parts[i]) ? parts[i] : 0;
    if (got > floor[i]) return true;
    if (got < floor[i]) return false;
  }
  return true;
}

export async function checkSf() {
  const { available, version } = await isToolAvailable('sf');
  if (!available) {
    return coreResult('sf CLI', 'fail', 'Salesforce CLI (`sf`) not found on PATH — install it: https://developer.salesforce.com/tools/salesforcecli');
  }
  if (!version) {
    return coreResult('sf CLI', 'warn', `Present, but \`sf --version\` output was unparseable — the binary on PATH may be broken. ${SF_DOCTOR_HINT}`);
  }
  return coreResult('sf CLI', 'ok', `Present — ${version}`);
}

function parseJsonList(stdout) {
  try {
    const parsed = JSON.parse(String(stdout ?? ''));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function listSf(args, timeoutMs) {
  const subprocess = execa('sf', [...args, '--json'], {
    reject: false,
    timeout: timeoutMs,
    env: { SF_DISABLE_AUTOUPDATE: 'true' },
  });
  const result = Promise.resolve(subprocess).then(({ exitCode, stdout, timedOut }) => ({
    list: exitCode === 0 ? parseJsonList(stdout) : null,
    timedOut: Boolean(timedOut),
  }));
  return { subprocess, result };
}

// Let go of a listing the probe no longer waits for, so it cannot hold sfdt's process open: kill
// the direct child, close our ends of its pipes (a grandchild that outlives the kill, as under a
// wrapper script, would otherwise keep them open for as long as it runs), and stop it counting as
// a reason for Node to stay alive. The grandchild itself is not hunted down: it is a read-only
// listing and ends on its own, at the latest when it writes to the closed pipe.
function abandonListing(subprocess) {
  try {
    subprocess?.kill?.('SIGKILL');
  } catch {
    // already gone
  }
  for (const stream of [subprocess?.stdin, subprocess?.stdout, subprocess?.stderr]) stream?.destroy?.();
  subprocess?.unref?.();
}

const PROBE_TIMED_OUT = Symbol('probe timed out');

/**
 * Probe the `sf` capabilities sfdt relies on. Read-only: `sf commands` and `sf plugins` list what
 * is available without running any command or installing a plugin. Every result is ok or warn,
 * never fail, and each warn names its fix. A CLI-level fault (the listing itself failing) points to
 * `sf doctor` rather than growing sfdt's own environment checks.
 *
 * Budget: the two listings run in parallel and race a `timeoutMs` timer (as checkOrg does), so the
 * result is delivered within `timeoutMs` whatever the `sf` process tree does — a wrapper whose child
 * outlives the kill signal, or a process that ignores SIGTERM. When the timer wins, the listings are
 * abandoned (see abandonListing), so they do not keep sfdt's process alive after the report either;
 * a grandchild of `sf` may outlive sfdt briefly as an orphan.
 */
export async function checkSfCapabilities(timeoutMs = 5000) {
  let commands = null;
  let plugins = null;
  let timedOut = false;
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(PROBE_TIMED_OUT), timeoutMs);
    timer.unref?.();
  });
  let listings = [];
  try {
    listings = [listSf(['commands'], timeoutMs), listSf(['plugins'], timeoutMs)];
    const settled = await Promise.race([Promise.all(listings.map((l) => l.result)), timeout]);
    if (settled === PROBE_TIMED_OUT) {
      timedOut = true;
      // The late result, if any, is ignored; the listings are let go so they cannot linger.
      for (const { subprocess } of listings) abandonListing(subprocess);
    } else {
      const [c, p] = settled;
      commands = c.list;
      plugins = p.list;
      timedOut = c.timedOut || p.timedOut;
    }
  } catch {
    // fall through: handled as an unreadable listing below
  } finally {
    clearTimeout(timer);
  }
  if (!commands || !plugins) {
    const why = timedOut ? `Listing the commands and plugins of \`sf\` timed out after ${timeoutMs}ms.` : 'Could not list the commands and plugins of `sf`.';
    return [coreResult('sf capabilities', 'warn', `${why} ${SF_DOCTOR_HINT}`)];
  }
  const ids = new Set(commands.map((c) => c?.id));
  const results = [];
  const commandCheck = (name, id, why) =>
    ids.has(id)
      ? coreResult(name, 'ok', 'Available.')
      : coreResult(name, 'warn', `Not available in this Salesforce CLI (${why}) — ${SF_FIX}.`);
  results.push(
    commandCheck('sf: org auth show-access-token', 'org:auth:show-access-token', 'used to obtain an access token'),
  );
  results.push(commandCheck('sf: agent test run', 'agent:test:run', 'used by `sfdt agent-test`'));

  const analyzer = plugins.find((p) => p?.name === '@salesforce/plugin-code-analyzer');
  const major = parseInt(String(analyzer?.version ?? '').split('.')[0], 10);
  const installFix = 'install it with `sf plugins install code-analyzer`';
  if (analyzer && major >= 5) {
    const note = analyzer.type === 'jit' ? ' (installs on first use)' : '';
    results.push(coreResult('sf: Code Analyzer v5', 'ok', `Plugin ${analyzer.version}${note}.`));
  } else if (analyzer) {
    results.push(
      coreResult('sf: Code Analyzer v5', 'warn', `Plugin ${analyzer.version} is older than v5 — ${installFix}.`),
    );
  } else {
    const legacy = plugins.some((p) => p?.name === '@salesforce/sfdx-scanner');
    const prefix = legacy ? 'Only the legacy v4 scanner (`sf scanner`) is installed' : 'Code Analyzer is not installed';
    results.push(coreResult('sf: Code Analyzer v5', 'warn', `${prefix} — ${installFix}.`));
  }
  return results;
}

/** Warn when the running Node.js is below the Salesforce CLI's own floor (never fails). */
export async function checkSfNodeFloor(nodeVersion = process.versions.node) {
  const name = 'node (Salesforce CLI floor)';
  const major = parseInt(String(nodeVersion).replace(/^v/, '').split('.')[0], 10);
  const floor = SF_NODE_FLOORS[major];
  const ok = floor ? satisfiesFloor(nodeVersion, floor) : major > 24;
  if (ok) {
    return coreResult(name, 'ok', `v${String(nodeVersion).replace(/^v/, '')} meets the Salesforce CLI floor (${SF_NODE_FLOOR_TEXT}).`);
  }
  const shown = `v${String(nodeVersion).replace(/^v/, '')}`;
  // Between the supported lines (for example 23.x) is outside the range, not below it.
  const below = !(major > 22 && major < 24);
  const lead = below
    ? `${shown} is below the Salesforce CLI's own floor, ${SF_NODE_FLOOR_TEXT}.`
    : `${shown} is outside the Salesforce CLI's supported range (${SF_NODE_FLOOR_TEXT}).`;
  return coreResult(
    name,
    'warn',
    `${lead} A Salesforce CLI installed through npm needs it; the Salesforce installers bundle their own Node.js. Upgrade Node.`,
  );
}

export async function checkNode(nodeVersion = process.versions.node) {
  const current = nodeVersion;
  if (satisfiesFloor(current, NODE_FLOOR)) {
    return coreResult('node', 'ok', `v${current} (satisfies >=${NODE_FLOOR.join('.')})`);
  }
  return coreResult('node', 'warn', `v${current} is below the supported floor >=${NODE_FLOOR.join('.')} — upgrade Node.`);
}

export async function checkGit() {
  const { available, version } = await isToolAvailable('git');
  if (!available) {
    return coreResult('git', 'fail', 'git not found on PATH — install git.');
  }
  const { exitCode } = await execa('git', ['rev-parse', '--is-inside-work-tree'], { reject: false });
  if (exitCode === 0) {
    return coreResult('git', 'ok', `Present (${version}) and inside a work tree.`);
  }
  return coreResult('git', 'warn', `Present (${version}) but the current directory is not a git repository.`);
}

export async function checkConfig(config, loadError) {
  let configDir;
  try {
    configDir = getConfigDir();
  } catch {
    return coreResult('config', 'warn', 'No .sfdt/ project found here — run `sfdt init` in your project root.');
  }
  const configPath = path.join(configDir, 'config.json'); // CONFIG_FILES.config in config.js
  if (!(await fs.pathExists(configPath))) {
    return coreResult('config', 'warn', `Not initialized (${configPath} absent) — run \`sfdt init\`.`);
  }
  if (loadError) {
    return coreResult('config', 'fail', `${configPath} present but failed to load: ${loadError.message}`);
  }
  try {
    validateConfig(config);
  } catch (err) {
    return coreResult('config', 'fail', `${configPath} is invalid: ${err.message}`);
  }
  return coreResult('config', 'ok', `Valid (${configPath}).`);
}

export async function checkAi(config) {
  if (!config) {
    return coreResult('AI provider', 'warn', 'Skipped — config could not be loaded.');
  }
  if (!config.features?.ai) {
    return coreResult('AI provider', 'warn', 'AI features are disabled (features.ai = false).');
  }
  if (await isAiAvailable(config)) {
    return coreResult('AI provider', 'ok', 'Configured provider is available.');
  }
  return coreResult('AI provider', 'warn', aiUnavailableMessage(config));
}

export async function checkOrg(orgAlias, timeoutMs = 5000) {
  if (!orgAlias) {
    return coreResult('org', 'warn', 'No default org configured — set config.defaultOrg or pass --org <alias> to check connectivity.');
  }
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ __timedOut: true }), timeoutMs);
    timer.unref?.();
  });
  let info;
  try {
    // checkOrgInfo makes two SEQUENTIAL sf calls (query + detectOrgRelease), each bounded by the
    // timeout we pass. Give each half the budget so their total wall-clock stays ≤ timeoutMs and
    // execa kills the loser's child before the outer race resolves — otherwise doctor prints its
    // result and then lingers (up to timeoutMs) on an orphaned subprocess, since bin/sfdt.js never
    // calls process.exit(). ponytail: split-budget, not an AbortController thread through org-query.
    const perCallTimeoutMs = Math.max(1, Math.floor(timeoutMs / 2));
    info = await Promise.race([checkOrgInfo(orgAlias, { timeoutMs: perCallTimeoutMs }), timeout]);
  } catch (err) {
    return coreResult('org', 'warn', `Could not reach org "${orgAlias}": ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
  if (info?.__timedOut) {
    return coreResult('org', 'warn', `Org "${orgAlias}" check timed out after ${timeoutMs}ms.`);
  }
  if (info?.status === 'ok') {
    return coreResult('org', 'ok', `Reachable — ${info.summary}`);
  }
  // Any non-ok (warn/error/fail) is reported as warn: this check never fails the run.
  return coreResult('org', 'warn', `Org "${orgAlias}": ${info?.summary ?? 'not reachable'}`);
}

export async function runCoreDoctor({ org, timeoutMs = 5000 } = {}) {
  let config = null;
  let loadError = null;
  try {
    config = await loadConfig();
  } catch (err) {
    loadError = err;
  }
  const orgAlias = org ?? config?.defaultOrg;
  const sfResult = checkSf();
  const capabilities = sfResult.then((r) => (r.status === 'fail' ? [] : checkSfCapabilities(timeoutMs)));
  const results = (await Promise.all([
    sfResult,
    capabilities,
    checkNode(),
    checkSfNodeFloor(),
    checkGit(),
    checkConfig(config, loadError),
    checkAi(config),
    checkOrg(orgAlias, timeoutMs),
  ])).flat();
  const ok = maxStatus(results) !== 'fail';
  return { results, ok };
}
