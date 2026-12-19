import { readDeployResult } from './deploy-result.js';

const MAX_HEURISTIC_ERRORS = 20;

export const NO_MATCH_MESSAGE =
  'No known error patterns matched heuristically — AI analysis recommended.';

const HEURISTIC_PATTERNS = [
  {
    pattern: /No such column '([^']+)' on entity '([^']+)'/g,
    hint: (m) => `Missing field \`${m[1]}\` on \`${m[2]}\` — add the field to your manifest or create it.`,
  },
  {
    pattern: /Variable does not exist: (\w+)/g,
    hint: (m) => `Apex is referencing an unknown symbol \`${m[1]}\` — check imports and name.`,
  },
  {
    pattern: /Invalid type: (\w+)/g,
    hint: (m) => `Apex type \`${m[1]}\` is not defined in the target org.`,
  },
  {
    pattern: /Average test coverage across all Apex Classes and Triggers is (\d+)%/g,
    hint: (m) => `Overall coverage is ${m[1]}% — below the 75% org requirement.`,
  },
  {
    pattern: /Your organization must have at least \d+ percent code coverage/g,
    hint: () => 'Add tests or exclude low-coverage classes from this deployment.',
  },
  {
    pattern: /insufficient access rights on cross-reference id/gi,
    hint: () => 'A referenced record or metadata row is not visible to the deploying user.',
  },
  {
    pattern: /duplicate value found/gi,
    hint: () => 'A unique constraint (DeveloperName or external ID) collided — rename the component.',
  },
  {
    pattern: /Entity is not org-accessible/gi,
    hint: () => 'A referenced object/permission is not enabled in the target org.',
  },
  // Dependency ordering: the component refers to metadata that is neither in the org nor in
  // this deployment (Metadata API wording, for example from a permission set or layout).
  {
    pattern: /no (\w+) named (\S+?) found/g,
    hint: (m) =>
      `\`${m[1]} ${m[2]}\` is not in the org or in this deployment — deploy it first or in the same deployment (objects and fields before the permission sets, layouts and code that use them).`,
  },
  {
    pattern: /Entity of type '(\w+)' named '([^']+)' cannot be found/g,
    hint: (m) =>
      `\`${m[1]} ${m[2]}\` cannot be found — deploy it first or in the same deployment, or remove the reference.`,
  },
  {
    pattern: /INVALID_CROSS_REFERENCE_KEY/g,
    hint: () =>
      'INVALID_CROSS_REFERENCE_KEY: a reference points at a record or component the target org does not have — a missing dependency; include the referenced metadata first.',
  },
  // A record save failed inside a trigger, flow or validation rule, usually in a test.
  {
    pattern: /CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY(?:,\s*(\w+): execution of (\w+))?/g,
    hint: (m) =>
      m[1]
        ? `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: \`${m[1]}\` (${m[2]}) failed while saving a record — a trigger, flow or validation rule side effect; fix that automation or the test data that reaches it.`
        : 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: a trigger, flow or validation rule failed while saving a record — inspect the automation named in the message.',
  },
  // Test failures in a deploy (the `Test Failures [n]` block of `sf project deploy start|report`).
  {
    pattern: /^Test Failures \[(\d+)\]/gm,
    hint: (m) =>
      `${m[1]} Apex test${m[1] === '1' ? '' : 's'} failed during the deploy — rerun with \`sf apex run test --class-names <Class> --test-level RunSpecifiedTests\`, fix, and deploy again.`,
  },
  {
    pattern: /System\.AssertException: Assertion Failed(?::\s*([^\n]*))?/g,
    hint: (m) => `A test assertion failed${m[1] ? ` (${m[1].trim()})` : ''} — the code or the test's expectation changed.`,
  },
  // API version retirement (Salesforce CLI messages and the SOAP fault for a retired version).
  {
    pattern: /API versions up to (\d+) are deprecated/g,
    hint: (m) =>
      `API version ${m[1]} or lower is deprecated and being retired — raise sourceApiVersion and the apiVersion of the affected components.`,
  },
  {
    pattern: /The API version must be greater than (\d+)/g,
    hint: (m) => `API versions up to ${m[1]} are retired — use a supported API version.`,
  },
  {
    pattern: /UNSUPPORTED_API_VERSION/g,
    hint: () => 'UNSUPPORTED_API_VERSION: the call used a retired API version — raise the API version of the client, project or component.',
  },
];

/** Catalogue hints for one piece of text (a whole log, or one structured problem). */
function catalogueHints(text, limit = MAX_HEURISTIC_ERRORS) {
  const findings = [];
  for (const { pattern, hint } of HEURISTIC_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      findings.push(hint(match));
      if (findings.length >= limit) return findings;
    }
  }
  return findings;
}

function location(f) {
  if (!f.file) return '';
  const pos = f.line != null ? `:${f.line}${f.column != null ? `:${f.column}` : ''}` : '';
  return ` (${f.file}${pos})`;
}

/** Findings from a structured deploy result: every failure, then the catalogue hints on its text. */
function structuredFindings(result) {
  if (result.kind === 'error') {
    return [`sf reported ${result.name}: ${result.message}`, ...catalogueHints(result.message)];
  }
  const lines = [];
  const texts = [];
  for (const f of result.componentFailures) {
    const label = [f.type, f.name].filter(Boolean).join(' ') || 'Component';
    const warn = f.problemType === 'Warning' ? 'Warning: ' : '';
    lines.push(`${label}${location(f)}: ${warn}${f.problem}`);
    texts.push(f.problem);
  }
  for (const t of result.testFailures) {
    const where = t.stackTrace ? ` at ${t.stackTrace}` : '';
    lines.push(`Test ${[t.name, t.methodName].filter(Boolean).join('.')} failed: ${t.message}${where}`);
    texts.push(t.message);
  }
  for (const w of result.coverageWarnings) {
    lines.push(`Coverage: ${w}`);
    texts.push(w);
  }
  for (const n of result.notifications) {
    lines.push(`Notification${n.code ? ` ${n.code}` : ''}: ${n.text}`);
    texts.push(n.text);
  }
  if (result.errorMessage) {
    lines.push(`Deploy error: ${result.errorMessage}`);
    texts.push(result.errorMessage);
  }
  if (!lines.length && result.status) {
    lines.push(`Deploy ${result.status}: no component or test failures in the result.`);
  }
  const hints = catalogueHints(texts.join('\n'));
  return [...lines.slice(0, MAX_HEURISTIC_ERRORS), ...hints];
}

/**
 * The failures of a structured result, for the AI prompt: the summary without successes,
 * coverage data or file lists.
 */
export function formatStructuredForAi(result) {
  return JSON.stringify(result, null, 2);
}

/**
 * Offline analysis of a deploy log. A structured deploy result (`sf project deploy
 * start|validate|report|resume|quick --json`, or an sfdt deploy archive holding one) is read
 * first, from componentFailures and runTestResult; the regex catalogue runs on the text only
 * when there is no structured result (pasted terminal output), and otherwise on the problem
 * text of each structured failure.
 *
 * @param {string} logContent
 * @returns {{found: boolean, findings: string[], markdown: string, source: 'deploy-result'|'text', structured: object|null}}
 */
export function runHeuristicAnalysis(logContent) {
  const structured = readDeployResult(logContent);
  const findings = structured ? structuredFindings(structured) : catalogueHints(logContent);
  const source = structured ? 'deploy-result' : 'text';

  const deduped = [...new Set(findings)];

  if (deduped.length === 0) {
    return {
      found: false,
      findings: [],
      source,
      structured,
      markdown: [
        '## Heuristic Scan Results',
        '',
        NO_MATCH_MESSAGE,
        '',
        '> Enable AI analysis in `.sfdt/config.json` (`features.ai: true`) for deeper root cause analysis.',
      ].join('\n'),
    };
  }

  const bullets = deduped.map((h) => `- ${h}`).join('\n');
  return {
    found: true,
    findings: deduped,
    source,
    structured,
    markdown: [
      '## Heuristic Scan Results',
      '',
      structured
        ? 'Read from the structured deploy result (`sf project deploy ... --json`):'
        : 'The following issues were detected by pattern analysis:',
      '',
      bullets,
      '',
      '> Enable AI analysis in `.sfdt/config.json` (`features.ai: true`) for deeper root cause analysis.',
    ].join('\n'),
  };
}
