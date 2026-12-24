/**
 * Read what `sf project deploy validate|start --json` printed for a smart deploy,
 * and describe the outcome as one object: the `sfdt deploy --smart --json`
 * envelope's result, and the source of the human summary lines.
 *
 * The validation job id comes from the sf JSON (`result.id`, or `data.deployId`
 * when the validation failed), never from sf's human output. The reasons and
 * results sf would have printed (the validated and deleted files, component
 * failures, test failures with their stack traces, coverage warnings, the test
 * summary, pre- and post-deploy operations, notifications, deploy extensions,
 * sf's warnings and "Try this" suggestions, the deploy URL) are read from the
 * same JSON. Shapes: the fixtures in test/fixtures/sf-2.161.16/project-deploy-*.json.
 *
 * What is read (`details`) stays as sf sent it: every text in it is a text of
 * sf's JSON. Two are derived, for the lines, and each has sf's own text beside
 * it: `problem` of a failure read from `files` (with `error`), and `name` of a
 * test failure (with `className` and `methodName`). Every line built from the
 * details for a reader (`report`, `failure`, the lines of sf's message) is
 * cleaned: see reportLines below.
 */

import path from 'path';
import { showControlChars, showControlCharsPerLine } from './control-chars.js';

/** A Salesforce deploy request id (key prefix 0Af), 15 or 18 characters. */
export const VALIDATION_JOB_ID = /^0Af[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?$/;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** The Metadata API sends one element as an object and several as an array. */
const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const text = (v) => (typeof v === 'string' && v.trim() ? v : null);
/** A count sf sends as a number or as a numeric string. */
function count(v) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * One component failure: from `details.componentFailures`, or else the failed `files`.
 * In the first, `problem` is sf's text. In the second it is derived (sf's `error`
 * without the location it ends with), and `error` keeps the text as sf sent it.
 */
function componentFailures(src) {
  const fromDetails = list(src?.details?.componentFailures)
    .filter(isObject)
    .map((f) => ({
      type: text(f.componentType),
      name: text(f.fullName),
      problem: text(f.problem),
      problemType: text(f.problemType),
      line: count(f.lineNumber),
      column: count(f.columnNumber),
    }));
  if (fromDetails.length) return fromDetails;
  return list(src?.files)
    .filter((f) => isObject(f) && f.state === 'Failed')
    .map((f) => {
      const line = count(f.lineNumber);
      const column = count(f.columnNumber);
      let problem = text(f.error);
      // source-deploy-retrieve appends "(line:column)" to the file error.
      if (problem && line !== null) problem = problem.replace(new RegExp(` \\(${line}:${column ?? ''}\\)$`), '');
      return { type: text(f.type), name: text(f.fullName), problem, error: text(f.error), problemType: text(f.problemType), line, column };
    });
}

/**
 * Every file sf reports that did not fail (`result.files`: Created, Changed,
 * Unchanged, Deleted), in sf's order: the rows of its "Validated Source" (or
 * "Deployed Source") and "Deleted Source" tables. Each value is as sf sent it;
 * `state` is null when sf sent none (or one that is not a text): such a file
 * did not fail either, and sf lists it too.
 */
function sourceFiles(src) {
  return list(src?.files)
    .filter((f) => isObject(f) && f.state !== 'Failed')
    .map((f) => ({ state: text(f.state) ? f.state : null, type: text(f.type), name: text(f.fullName), path: text(f.filePath) }));
}

/**
 * The details of one sf deploy JSON envelope (a result, or an error envelope's
 * `data`): what sf would have printed for it. Every field is empty when sf sent
 * nothing for it.
 */
export function readSfDeployDetails(envelope) {
  const src = isObject(envelope?.result) ? envelope.result : isObject(envelope?.data) ? envelope.data : null;
  const run = isObject(src?.details?.runTestResult) ? src.details.runTestResult : null;
  const testsRan = src?.runTestsEnabled === true || (count(src?.numberTestsTotal) ?? 0) > 0;
  const message = (w) => (typeof w === 'string' ? text(w) : isObject(w) ? text(w.message) : null);
  return {
    errorMessage: text(src?.errorMessage),
    files: sourceFiles(src),
    componentFailures: componentFailures(src),
    testFailures: list(run?.failures)
      .filter(isObject)
      .map((f) => ({
        // Derived: class.method, as sf prints a failed test. The two as sf sent them follow.
        name: [text(f.name), text(f.methodName)].filter(Boolean).join('.') || null,
        className: text(f.name),
        methodName: text(f.methodName),
        message: text(f.message),
        stackTrace: text(f.stackTrace),
      })),
    coverageWarnings: list(run?.codeCoverageWarnings)
      .filter(isObject)
      .map((w) => ({ name: text(w.name), message: text(w.message) }))
      .filter((w) => w.message),
    tests: testsRan
      ? {
          passing: count(src.numberTestsCompleted) ?? 0,
          failing: count(src.numberTestErrors) ?? 0,
          total: count(src.numberTestsTotal) ?? 0,
          timeMs: count(run?.totalTime),
        }
      : null,
    // sf's "Pre- and Post-Deploy Operations", "Notifications" and "Deploy Extensions" tables.
    operations: list(src?.transportOperations)
      .filter(isObject)
      .map((o) => ({ provider: text(o.transportLabel), operation: text(o.operation), status: text(o.status), message: text(o.message) })),
    notifications: list(src?.notifications)
      .filter(isObject)
      .map((n) => ({ code: text(n.messageCode), message: text(n.messageText) })),
    extensions: list(src?.deployExtensionResults)
      .filter((e) => isObject(e) && text(e.type))
      .map((e) => ({ type: e.type, status: text(e.status), message: text(e.message) })),
    warnings: list(envelope?.warnings).map(message).filter(Boolean),
    actions: list(envelope?.actions).map(message).filter(Boolean),
    deployUrl: text(src?.deployUrl),
  };
}

/**
 * Parse the JSON sf printed on stdout. Returns null when there is none (an older
 * sfdt mock, an sf that crashed before printing).
 *
 * @param {string} stdout
 * @returns {{ jobId: string|null, sfStatus: string|null, success: boolean, message: string|null, name: string|null, details: ReturnType<typeof readSfDeployDetails> } | null}
 */
export function readSfDeployJson(stdout) {
  const raw = String(stdout ?? '').trim();
  if (!raw) return null;
  let envelope = null;
  for (const candidate of [raw, raw.slice(raw.indexOf('{'))]) {
    try {
      envelope = JSON.parse(candidate);
      break;
    } catch {
      // try the next candidate
    }
  }
  if (!isObject(envelope)) return null;

  const result = isObject(envelope.result) ? envelope.result : null;
  const ids = [result?.id, envelope.data?.deployId];
  const jobId = ids.find((id) => typeof id === 'string' && VALIDATION_JOB_ID.test(id)) ?? null;
  return {
    jobId,
    sfStatus: typeof result?.status === 'string' ? result.status : null,
    success: result?.success === true && (envelope.status ?? 0) === 0,
    message: typeof envelope.message === 'string' ? envelope.message : null,
    name: typeof envelope.name === 'string' ? envelope.name : null,
    details: readSfDeployDetails(envelope),
  };
}

const location = (f) => (f.line !== null ? ` (line ${f.line}${f.column !== null ? `:${f.column}` : ''})` : '');
/** Who a component failure is about: "Warning: " for a warning, then its type and name. */
const componentLabel = (f) =>
  `${f.problemType === 'Warning' ? 'Warning: ' : ''}${[f.type, f.name].filter(Boolean).join(' ') || 'Unknown component'}`;
const describeComponent = (f) => `${componentLabel(f)}: ${f.problem ?? 'no problem text'}${location(f)}`;

/**
 * The indent of every line after the first of a text sf sent in several lines (a
 * message, a problem, a stack trace). sfdt writes its own lines (a section title,
 * the test summary, a list item) with none or two spaces before their text, never
 * four. A list item goes on with a value sf sent (a state, a type, a name, a
 * provider, a code), kept as sent: unless that value starts with two spaces or
 * more, a line this deep is the rest of the text above it.
 */
const CONTINUATION = '    ';

/**
 * What stands before the first line of a text of sf's that has no line of sfdt's
 * own to stand under (its message and error message, a warning, a coverage
 * warning). Without it the line would start with sf's words at the depth of
 * sfdt's own lines, and could read as one of them ("Validation job: ...").
 */
const SF_LABEL = 'sf: ';
const SF_WARNING_LABEL = 'sf warning: ';
const SF_COVERAGE_WARNING_LABEL = 'sf coverage warning: ';

/** A text sf sent, as its lines: the space around each and the empty ones dropped, each cleaned. */
const cleanLines = (v) => showControlCharsPerLine(v, { trim: true });

/**
 * A list of report lines, and the only two ways to add to it. Nothing sf sent
 * reaches a line any other way, so no line holds a raw control character:
 *
 * - `add` takes one line. Every control character in it is made visible, a line
 *   break included, so a field that holds one value (a state, a type, a name, a
 *   path, a status, a code) stays on its line whatever it holds.
 * - `addText` takes a text that may have several lines (a message, a problem, a
 *   stack trace): its first line follows `first`, each later line is a line of
 *   its own behind CONTINUATION, and each goes through `add`.
 */
function reportLines() {
  const lines = [];
  const add = (level, line) => lines.push({ level, text: showControlChars(line) });
  const addText = (level, first, value, after = '') => {
    const [head = '', ...rest] = cleanLines(value);
    add(level, `${first}${head}${after}`);
    for (const line of rest) add(level, `${CONTINUATION}${line}`);
  };
  return { lines, add, addText };
}

/**
 * sf's own message (the `message` of its error envelope), as the lines a smart
 * deploy prints: cleaned, the first behind SF_LABEL, each later one behind CONTINUATION.
 *
 * @returns {{ level: 'error', text: string }[]}
 */
export function sfMessageLines(sf) {
  const { lines, addText } = reportLines();
  if (text(sf?.message)) addText('error', SF_LABEL, sf.message);
  return lines;
}

/**
 * Why a deploy or validation failed: sf's message, or else its errorMessage (each
 * with its own line breaks), or else the component and test failures it reported,
 * in one line. A failed `sf project deploy start` carries no message, only the
 * failures. Cleaned as the report lines are: no raw control character.
 */
export function sfDeployFailureReason(sf) {
  if (!sf) return null;
  const message = cleanLines(sf.message).join('\n');
  if (message) return message;
  const d = sf.details;
  if (!d) return null;
  const errorMessage = cleanLines(d.errorMessage).join('\n');
  if (errorMessage) return errorMessage;
  if (d.componentFailures.length) {
    return showControlChars(
      `Deploy failed with ${d.componentFailures.length} component error(s): ${d.componentFailures.map(describeComponent).join('; ')}`,
    );
  }
  if (d.testFailures.length) {
    return showControlChars(
      `Deploy failed with ${d.testFailures.length} test failure(s): ${d.testFailures.map((t) => `${t.name}: ${t.message ?? ''}`).join('; ')}`,
    );
  }
  return null;
}

/** One file of a source list: type, name and its path relative to `cwd`, as sf prints it. */
function describeFile(f, cwd) {
  const shown = f.path && path.isAbsolute(f.path) ? path.relative(cwd, f.path) || f.path : f.path;
  return `${[f.type, f.name].filter(Boolean).join(' ') || 'Unknown component'}${shown ? ` (${shown})` : ''}`;
}

/**
 * The lines a smart deploy prints for what sf reported, each with the print level
 * it uses. Also the input `--ai-fix` reads, and what the VS Code results show.
 *
 * The file lists follow sf's tables: every file that did not fail, one line
 * each and never capped, unless the job failed ("Validated Source", or
 * "Deployed Source" for a real deploy), and the deleted files in their own
 * list, which sf prints for a failed job too. A file sf sent without a state is
 * listed with the others, as `Unknown`. The failures come first, so a reader
 * that cuts a long text keeps them.
 *
 * Every line is built by reportLines: no raw control character, one line per
 * one-value field, and the later lines of a message behind CONTINUATION. A text
 * of sf's that stands under no section title starts behind a label (SF_LABEL,
 * SF_WARNING_LABEL, SF_COVERAGE_WARNING_LABEL, "Try this: ").
 *
 * @param {{ details: ReturnType<typeof readSfDeployDetails>|null, validation: boolean, ok: boolean, sfStatus?: string|null, jobId: string|null, org: string, cwd?: string }} outcome
 *   `sfStatus` is sf's `result.status`; `cwd` is the folder sf ran in (its paths are printed relative to it).
 * @returns {{ level: 'error'|'warning'|'info', text: string }[]}
 */
export function smartDeployDetailLines({ details, validation, ok, sfStatus = null, jobId, org, cwd = process.cwd() }) {
  const { lines, add, addText } = reportLines();
  if (!details) return lines;
  if (!ok && details.errorMessage) addText('error', SF_LABEL, details.errorMessage);
  if (details.componentFailures.length) {
    add('error', `Component failures [${details.componentFailures.length}]:`);
    for (const f of details.componentFailures) {
      addText(f.problemType === 'Warning' ? 'warning' : 'error', `  ${componentLabel(f)}: `, f.problem ?? 'no problem text', location(f));
    }
  }
  if (details.testFailures.length) {
    add('error', `Test failures [${details.testFailures.length}]:`);
    for (const t of details.testFailures) {
      addText('error', `  ${t.name ?? 'Unknown test'}: `, t.message);
      for (const frame of cleanLines(t.stackTrace)) add('error', `${CONTINUATION}${frame}`);
    }
  }
  const operations = details.operations ?? [];
  if (operations.length) {
    add('info', `Pre- and post-deploy operations [${operations.length}]:`);
    for (const o of operations) add('info', `  ${o.provider ?? 'Unknown provider'}: ${[o.operation, o.status].filter(Boolean).join(' ')}`);
    for (const note of new Set(operations.map((o) => o.message).filter(Boolean))) addText('info', '  ', note);
  }
  const files = details.files ?? [];
  const deleted = files.filter((f) => f.state === 'Deleted');
  const kept = files.filter((f) => f.state !== 'Deleted');
  if (kept.length && (sfStatus ? sfStatus !== 'Failed' : ok)) {
    add('info', `${validation ? 'Validated' : 'Deployed'} Source [${kept.length}]:`);
    for (const f of kept) add('info', `  ${f.state ?? 'Unknown'} ${describeFile(f, cwd)}`);
  }
  if (deleted.length) {
    add('info', `Deleted Source [${deleted.length}]:`);
    for (const f of deleted) add('info', `  ${describeFile(f, cwd)}`);
  }
  for (const w of details.coverageWarnings) addText('warning', `${SF_COVERAGE_WARNING_LABEL}${w.name ? `${w.name} - ` : ''}`, w.message);
  if (details.tests) {
    const t = details.tests;
    add('info', `Tests: ${t.passing} passing, ${t.failing} failing, ${t.total} total${t.timeMs ? ` (${t.timeMs} ms)` : ''}`);
  }
  const notifications = details.notifications ?? [];
  if (notifications.length) {
    add('info', `Notifications [${notifications.length}]:`);
    for (const n of notifications) addText('info', `  ${n.code && n.message ? `${n.code}: ` : n.code ?? ''}`, n.message);
  }
  const extensions = details.extensions ?? [];
  if (extensions.length) {
    add('info', `Deploy extensions [${extensions.length}]:`);
    for (const e of extensions) {
      const failed = e.status === 'Failed';
      const label = `  ${[e.type, e.status].filter(Boolean).join(': ')}`;
      if (failed && e.message) addText('error', `${label}: `, e.message);
      else add(failed ? 'error' : 'info', label);
    }
  }
  for (const w of details.warnings) addText('warning', SF_WARNING_LABEL, w);
  for (const a of details.actions) addText('info', 'Try this: ', a);
  if (details.deployUrl) add('info', `Deploy URL: ${details.deployUrl}`);
  // A failed `sf project deploy validate` throws: its JSON has the job id and a
  // message, not the per-component table or the stack traces. sf keeps them.
  if (validation && !ok && jobId && org && !details.componentFailures.length && !details.testFailures.length) {
    add('info', `For each component and test failure with its stack trace: sf ${buildReportArgs(jobId, org).map(shellWord).join(' ')}`);
  }
  return lines;
}

/** How many characters of a deploy output one AI prompt is given. */
export const AI_DEPLOY_OUTPUT_MAX_CHARS = 12000;

/**
 * The deploy output as an AI prompt takes it: whole when it fits, else its first
 * part and a last line that says how many characters were left out.
 */
export function clipDeployOutputForAi(output, max = AI_DEPLOY_OUTPUT_MAX_CHARS) {
  const full = String(output ?? '');
  if (full.length <= max) return full;
  return `${full.slice(0, max)}\n[${full.length - max} more characters of the deploy output are not included]`;
}

/** How many characters of an error's first line the warning about a failed AI step keeps. */
export const AI_STEP_ERROR_MAX_CHARS = 120;

/**
 * The one line a smart deploy prints (and a `--json` run carries in `warnings`)
 * when the AI step of `--ai-fix` throws: what failed, never the prompt.
 *
 * The prompt is an argument of the AI CLI's command line, and an error from
 * running a command quotes that line. So: execa's own cause is used where it
 * names one (`originalMessage`), its refusal of a NUL in an argument is cut
 * before the argument it quotes, and any other message gives its first line,
 * cut at AI_STEP_ERROR_MAX_CHARS. The line is cleaned like every line built
 * from another program's text.
 */
export function aiStepFailureWarning(err) {
  const message = text(err?.originalMessage) ?? String(err?.message ?? err ?? '');
  let cause = message.split(/\r?\n/)[0];
  const refusedArgument = /^Arguments cannot contain null bytes[^:]*/.exec(cause);
  if (refusedArgument) cause = refusedArgument[0];
  else if ([...cause].length > AI_STEP_ERROR_MAX_CHARS) cause = `${[...cause].slice(0, AI_STEP_ERROR_MAX_CHARS).join('')}…`;
  const what = [text(err?.name), cause].filter(Boolean).join(': ') || 'unknown error';
  return showControlChars(`The AI step of --ai-fix failed (${what}); the deploy result is unchanged.`);
}

/** The argv that shows a finished deploy or validation in full: `sf project deploy report`. */
export function buildReportArgs(jobId, org) {
  return ['project', 'deploy', 'report', '--job-id', jobId, '--target-org', org];
}

/** The argv that promotes a validated job: `sf project deploy quick --job-id <id> --target-org <org>`. */
export function buildQuickDeployArgs(jobId, org) {
  return ['project', 'deploy', 'quick', '--job-id', jobId, '--target-org', org];
}

/** Quote one shell word only when it needs it (display only; nothing is run through a shell). */
function shellWord(word) {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${String(word).replace(/'/g, `'\\''`)}'`;
}

/**
 * Whether the validated job can be promoted with `sf project deploy quick`, and how.
 * Only a passed `sf project deploy validate` against production qualifies: a
 * NoTestRun check runs `sf project deploy start --dry-run`, which Salesforce does not
 * quick-deploy, and the CLI's help says not to quick-deploy to sandboxes (they run
 * no tests on deploy by default; `sfdt deploy --smart` is the way there).
 */
export function quickDeployFor({ validation, ok, gateFailed = false, production, testLevel, jobId, org }) {
  let reason = null;
  if (!validation) reason = 'not a validation';
  else if (!ok) reason = 'the validation did not pass';
  else if (gateFailed) reason = 'the advisory gate (deployment.advisories.failOn) failed';
  else if (!production) reason = 'quick deploy is for production orgs; deploy to a sandbox with sfdt deploy --smart';
  else if (testLevel === 'NoTestRun') {
    reason = 'a NoTestRun check runs sf project deploy start --dry-run, which cannot be quick-deployed';
  } else if (!jobId) reason = 'sf returned no validation job id';
  if (reason) return { eligible: false, reason, args: null, command: null };
  const args = buildQuickDeployArgs(jobId, org);
  return { eligible: true, reason: null, args, command: ['sf', ...args].map(shellWord).join(' ') };
}

/**
 * The flags a smart deploy ignores, as one warning (null when none was passed):
 * printed by a human run and carried in the `--json` envelope's `warnings`.
 */
export function smartInertFlagsWarning(options) {
  const inert = [options?.tag && '--tag', options?.createPr && '--create-pr'].filter(Boolean);
  if (!inert.length) return null;
  return `${inert.join(', ')} only appl${inert.length === 1 ? 'ies' : 'y'} to the standard manifest deploy — ignored with --smart.`;
}

/**
 * The smart deploy outcome: the `--json` envelope result and the human summary.
 * `cwd` is the folder sf ran in (see smartDeployDetailLines).
 *
 * `ok` is how Salesforce completed the run. A run that read its advisories passes
 * `advisories` (evaluateAdvisoryGate) and `gated` (deployOutcome) too: a failed
 * gate then makes the outcome `ok: false`, with its message as `failure` when
 * Salesforce completed the run, and the advisories, `salesforceOk` and
 * `advisoryGate` are part of the outcome.
 */
export function smartDeployOutcome({
  options, org, isProd, base, head, prep, sfArgs = null, sf = null, ok, failure = null, advisories = null, gated = null, cwd,
}) {
  const validation = !!options.dryRun;
  const jobId = sf?.jobId ?? null;
  const details = sf?.details ?? null;
  const gateFailed = !!gated?.advisoryGate;
  return {
    validation,
    ok: ok && !gateFailed,
    ...(advisories
      ? {
          salesforceOk: ok,
          advisoryGate: gated?.advisoryGate ?? null,
          advisories: advisories.readable ? advisories.advisories : null,
        }
      : {}),
    org,
    production: !!isProd,
    base,
    head,
    noChanges: !!prep && prep.addCount === 0 && prep.delCount === 0,
    addCount: prep?.addCount ?? 0,
    delCount: prep?.delCount ?? 0,
    overwriteProtected: prep?.removed?.length ?? 0,
    unmapped: prep?.unknown?.length ?? 0,
    // Removed components that are not deleted, each with the reason.
    notDeleted: prep?.notDeleted ?? [],
    testLevel: prep?.testLevel ?? null,
    tests: prep?.tests ?? [],
    testReason: prep?.testReason ?? null,
    sfCommand: sfArgs,
    jobId,
    sfStatus: sf?.sfStatus ?? null,
    failure: failure ?? (gateFailed ? advisories?.message ?? null : null),
    // What sf reported, read from its JSON; `report` is the same as the lines a
    // human run prints (the VS Code results show these).
    details,
    report: smartDeployDetailLines({ details, validation, ok, sfStatus: sf?.sfStatus ?? null, jobId, org, cwd }),
    quickDeploy: quickDeployFor({ validation, ok, gateFailed, production: !!isProd, testLevel: prep?.testLevel, jobId, org }),
  };
}
