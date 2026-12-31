import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { execa } from './exec.js';
import { query, safeParse } from './org-query.js';
import { containmentRoots, ensureDirContained, writeFileAtomicContained } from './safe-path.js';
import {
  DEFAULT_DEBUG_LEVEL,
  deleteTraceFlag,
  getDefaultUsername,
  getLog,
  listTraceFlags,
  resolveUserId,
  soqlQuote,
  startTrace,
  toApiDateTime,
} from './apex-runner.js';

export const CAPTURE_DIR = 'apex-capture';
const USER_LOG_TYPES = new Set(['USER_DEBUG', 'DEVELOPER_LOG']);
const LOG_FIELDS = 'Id, LogUserId, Operation, Request, Status, LogLength, DurationMilliseconds, StartTime';
const LOG_ID = /^[A-Za-z0-9]{15,18}$/;
const LIMIT_BLOCK = /\|LIMIT_USAGE_FOR_NS\|([^|\r\n]*)\|\r?\n((?:[ \t]+\S.*(?:\r?\n|$))+)/g;
const LIMIT_LINE = /^[ \t]+(.+?):\s+(\d+) out of (\d+)/;
const POLL_MS = 2000;
const ORG_CLOCK_TIMEOUT_MS = 30_000;

const sameId = (a, b) => !!a && !!b && String(a).slice(0, 15) === String(b).slice(0, 15);
const wholeSeconds = (ms) => Math.floor(ms / 1000) * 1000;
const boundedNumber = (value, fallback, min) => Math.max(Number.isFinite(Number(value)) ? Number(value) : fallback, min);

export function parseLimitUsage(logText) {
  const rows = [];
  for (const [, namespace, lines] of String(logText ?? '').matchAll(LIMIT_BLOCK)) {
    for (const line of lines.split(/\r?\n/)) {
      const found = LIMIT_LINE.exec(line);
      if (found) rows.push({ namespace, name: found[1], used: Number(found[2]), limit: Number(found[3]) });
    }
  }
  return rows;
}

export function peakLimits(logs) {
  const peaks = new Map();
  for (const { id, limits } of logs) {
    for (const row of limits) {
      const key = `${row.namespace}\n${row.name}`;
      const peak = peaks.get(key);
      if (!peak || row.used > peak.used) peaks.set(key, { ...row, logId: id });
    }
  }
  return [...peaks.values()];
}

async function readOrgClock(orgAlias) {
  try {
    const out = await execa('sf', ['api', 'request', 'rest', '/services/data', '--target-org', orgAlias, '--json'], {
      timeout: ORG_CLOCK_TIMEOUT_MS,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    });
    const time = Date.parse(safeParse(out.stdout)?.result?.headers?.date ?? '');
    return Number.isFinite(time) ? time : null;
  } catch {
    return null;
  }
}

async function findLogs(orgAlias, userId, since) {
  const records = await query(
    orgAlias,
    `SELECT ${LOG_FIELDS} FROM ApexLog WHERE LogUserId = '${soqlQuote(userId)}' AND StartTime >= ${toApiDateTime(since)} ORDER BY StartTime`,
  );
  return records.filter((r) => sameId(r.LogUserId, userId) && Date.parse(r.StartTime) >= wholeSeconds(since));
}

export function exitCodeOf(result) {
  if (Number.isInteger(result?.exitCode)) return result.exitCode;
  if (result?.signal) return 128 + (os.constants.signals[result.signal] ?? 0);
  if (result?.code === 'ENOENT') return 127;
  if (result?.code === 'EACCES') return 126;
  return 1;
}

function listenForSignals(source) {
  const state = { signal: null, forward: null };
  const handlers = ['SIGINT', 'SIGTERM'].map((name) => {
    const handler = () => {
      state.signal ??= name;
      state.forward?.(name);
    };
    source.on(name, handler);
    return [name, handler];
  });
  state.stop = () => handlers.forEach(([name, handler]) => source.off(name, handler));
  return state;
}

async function runCommand(command, { stdout, interrupt }) {
  const child = execa(command[0], command.slice(1), { stdin: 'inherit', stdout, stderr: 'inherit', reject: false });
  // GUARD(test: test/lib/apex-capture-cli.test.js::G21: a command that dies of the signal gives 128 plus the signal number, and the flag is deleted): a terminal sends Ctrl+C to the command itself; any other signal reaches only sfdt and must be passed on
  interrupt.forward = (name) => {
    if (name !== 'SIGINT' || !process.stdin.isTTY) child.kill(name);
  };
  try {
    return await child;
  } finally {
    interrupt.forward = null;
  }
}

async function waitForLogs(find, { waitMs, sleep, now }) {
  const deadline = now() + waitMs;
  let found = await find();
  while (now() < deadline) {
    await sleep(Math.max(Math.min(POLL_MS, deadline - now()), 0));
    const next = await find();
    const settled = next.length > 0 && next.length === found.length;
    found = next;
    if (settled) break;
  }
  return found;
}

async function prepareFolder(projectRoot, logDir, stamp) {
  const roots = containmentRoots(projectRoot, logDir);
  const root = path.join(logDir, CAPTURE_DIR);
  const dir = path.join(root, stamp);
  const label = `log folder ${dir} (its parent is \`logDir\` in .sfdt/config.json)`;
  await ensureDirContained(roots, logDir, { label });
  for (const folder of [root, dir]) {
    await ensureDirContained(roots, folder, { mode: 0o700, label });
    await fs.chmod(folder, 0o700);
  }
  await writeFileAtomicContained(roots, path.join(root, '.gitignore'), '*\n', { mode: 0o600, label });
  return { roots, dir, label };
}

async function saveLogs(orgAlias, records, { projectRoot, logDir, stamp, fetchLog, saved }) {
  if (records.length === 0) return null;
  const { roots, dir, label } = await prepareFolder(projectRoot, logDir, stamp);
  for (const record of records) {
    if (!LOG_ID.test(String(record.Id))) throw new Error(`The org returned a debug log id that is not an id: "${record.Id}".`);
    const { log } = await fetchLog(orgAlias, record.Id);
    const file = path.join(dir, `${record.Id}.log`);
    await writeFileAtomicContained(roots, file, log, { mode: 0o600, label });
    saved.push({
      id: record.Id,
      file,
      operation: record.Operation ?? null,
      request: record.Request ?? null,
      status: record.Status ?? null,
      durationMs: record.DurationMilliseconds ?? null,
      lengthBytes: record.LogLength ?? null,
      startTime: record.StartTime ?? null,
      limits: parseLimitUsage(log),
    });
  }
  return { roots, dir, label };
}

export async function captureApex(orgAlias, options = {}, deps = {}) {
  const {
    command,
    user,
    debugLevel = DEFAULT_DEBUG_LEVEL,
    durationMinutes = 60,
    waitSeconds = 10,
    maxLogs = 20,
    projectRoot,
    logDir,
    childStdout = 'inherit',
    onNote = () => {},
  } = options;
  if (!Array.isArray(command) || !command[0]) {
    throw new Error('Name the command to run after "--", for example: sfdt apex capture -- sf apex run --file script.apex');
  }
  const d = {
    readOrgClock,
    getDefaultUsername,
    resolveUserId,
    listTraceFlags,
    startTrace,
    deleteTraceFlag,
    findLogs,
    getLog,
    run: runCommand,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    signals: process,
    ...deps,
  };
  const warnings = [];
  const interrupt = listenForSignals(d.signals);
  let flag = null;
  let ran = null;
  let failure = null;
  let who = null;
  let orgNow = d.now;
  let startedAt = null;
  let endedAt = null;

  try {
    const [clock, identity, listed] = await Promise.all([
      d.readOrgClock(orgAlias).then((time) => ({ time, readAt: d.now() })),
      Promise.resolve(user ?? d.getDefaultUsername(orgAlias)).then(async (username) => ({
        username,
        userId: await d.resolveUserId(orgAlias, username),
      })),
      d.listTraceFlags(orgAlias),
    ]);
    who = identity;
    if (clock.time === null) {
      warnings.push('The clock of the org could not be read, so the logs are picked by the clock of this computer.');
    } else {
      const ahead = clock.time - clock.readAt;
      orgNow = () => d.now() + ahead;
    }
    const active = listed.traceFlags.find(
      (t) =>
        sameId(t.tracedEntityId, who.userId) &&
        USER_LOG_TYPES.has(t.logType) &&
        Date.parse(t.expirationDate) > orgNow() &&
        !(Date.parse(t.startDate) > orgNow()),
    );
    if (active) {
      flag = { id: active.id, created: false, deleted: false, debugLevel: active.debugLevel, expirationDate: active.expirationDate };
      onNote(`Using the active trace flag ${flag.id} of ${who.username} (debug level ${flag.debugLevel ?? 'unknown'}); it is left as it is.`);
    } else if (!interrupt.signal) {
      const made = await d.startTrace(orgAlias, { user: who.username, durationMinutes, debugLevel });
      flag = { id: made.traceFlagId, created: true, deleted: false, debugLevel: made.debugLevel, expirationDate: made.expirationDate };
      onNote(`Trace flag ${flag.id} created for ${who.username} (debug level ${flag.debugLevel}).`);
    }
    startedAt = orgNow();
    if (!interrupt.signal) ran = await d.run(command, { stdout: childStdout, interrupt });
    endedAt = orgNow();
  } catch (err) {
    failure = err;
  }

  if (flag?.created) {
    try {
      await d.deleteTraceFlag(orgAlias, flag.id);
      flag.deleted = true;
      onNote(`Trace flag ${flag.id} deleted.`);
    } catch (err) {
      warnings.push(
        `The trace flag ${flag.id} could not be deleted: ${err.message} Delete it with: sfdt apex trace stop --org ${orgAlias} --user ${who.username}`,
      );
    }
  }
  interrupt.stop();
  if (failure) {
    if (warnings.length > 0) failure.message = `${failure.message} ${warnings.join(' ')}`;
    throw failure;
  }

  const expiresAt = Date.parse(flag?.expirationDate ?? '');
  if (flag && expiresAt < endedAt) {
    const when = toApiDateTime(expiresAt);
    warnings.push(
      flag.created
        ? `The trace flag ran out at ${when}, before the command ended; what ran after that left no log. A longer --duration keeps it alive.`
        : `The trace flag ${flag.id} that was already active ran out at ${when}, before the command ended; what ran after that left no log. sfdt did not create it and left it as it is.`,
    );
  }

  const logs = [];
  let folder = null;
  let logsError = null;
  if (interrupt.signal) {
    warnings.push(`Interrupted by ${interrupt.signal}: no debug logs were collected.`);
  } else {
    try {
      const found = await waitForLogs(() => d.findLogs(orgAlias, who.userId, startedAt), {
        waitMs: boundedNumber(waitSeconds, 10, 0) * 1000,
        sleep: d.sleep,
        now: d.now,
      });
      const cap = boundedNumber(maxLogs, 20, 1);
      if (found.length > cap) {
        warnings.push(`${found.length} debug logs were found; the first ${cap} are saved (--max ${cap}).`);
      }
      folder = await saveLogs(orgAlias, found.slice(0, cap), {
        projectRoot,
        logDir,
        stamp: `${toApiDateTime(d.now()).replace(/[-:]/g, '')}-${process.pid}`,
        fetchLog: d.getLog,
        saved: logs,
      });
    } catch (err) {
      logsError = err.message;
      warnings.push(`The debug logs could not be read: ${err.message}`);
    }
  }

  const limits = peakLimits(logs);
  const result = {
    org: orgAlias,
    user: who.username,
    userId: who.userId,
    command,
    exitCode: ran ? exitCodeOf(ran) : 128 + (os.constants.signals[interrupt.signal] ?? 0),
    signal: ran?.signal ?? interrupt.signal ?? null,
    commandError: ran && !Number.isInteger(ran.exitCode) && !ran.signal ? (ran.shortMessage ?? ran.message ?? null) : null,
    traceFlag: flag,
    startedAt: toApiDateTime(startedAt),
    endedAt: toApiDateTime(endedAt),
    logDir: logs.length > 0 ? folder?.dir ?? null : null,
    logs,
    logsError,
    limits,
    limitsNote:
      logs.length === 0
        ? `No debug log of ${who.username} was found for the time the command ran.`
        : limits.length === 0
          ? 'No limits were in the log: the debug level needs Apex profiling at INFO or finer to write them.'
          : null,
  };
  if (folder && logs.length > 0) {
    try {
      await writeFileAtomicContained(folder.roots, path.join(folder.dir, 'summary.json'), `${JSON.stringify(result, null, 2)}\n`, {
        mode: 0o600,
        label: folder.label,
      });
    } catch (err) {
      warnings.push(`The summary could not be written: ${err.message}`);
    }
  }
  return { result, warnings };
}
