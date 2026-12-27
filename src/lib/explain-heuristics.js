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
  {
    pattern: /CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY(?:,\s*(\w+): execution of (\w+))?/g,
    hint: (m) =>
      m[1]
        ? `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: \`${m[1]}\` (${m[2]}) failed while saving a record — a trigger, flow or validation rule side effect; fix that automation or the test data that reaches it.`
        : 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: a trigger, flow or validation rule failed while saving a record — inspect the automation named in the message.',
  },
  {
    pattern: /^Test Failures \[(\d+)\]/gm,
    hint: (m) =>
      `${m[1]} Apex test${m[1] === '1' ? '' : 's'} failed during the deploy — rerun with \`sf apex run test --class-names <Class> --test-level RunSpecifiedTests\`, fix, and deploy again.`,
  },
  {
    pattern: /System\.AssertException: Assertion Failed(?::\s*([^\n]*))?/g,
    hint: (m) => `A test assertion failed${m[1] ? ` (${m[1].trim()})` : ''} — the code or the test's expectation changed.`,
  },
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

export function formatStructuredForAi(result) {
  return JSON.stringify(result, null, 2);
}

const FAILURE_LISTS = ['componentFailures', 'testFailures', 'coverageWarnings', 'notifications'];
const MAX_CUT_TEXT_CHARS = 1000;
const MIN_BYTES_PER_ENTRY = 40;

const cutText = (value) =>
  typeof value === 'string' && value.length > MAX_CUT_TEXT_CHARS ? `${value.slice(0, MAX_CUT_TEXT_CHARS)}… (cut)` : value;

function cutEntry(value) {
  if (!value || typeof value !== 'object') return cutText(value);
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, cutText(field)]));
}

function cutStructured(result, perList) {
  const cut = cutEntry(result);
  const omitted = {};
  for (const list of FAILURE_LISTS) {
    if (!Array.isArray(result[list])) continue;
    cut[list] = result[list].slice(0, perList).map(cutEntry);
    if (result[list].length > perList) omitted[list] = result[list].length - perList;
  }
  if (Object.keys(omitted).length) cut.omittedToFit = omitted;
  return { cut, omitted };
}

export function fitStructuredForAi(result, { limitBytes, promptBytes }) {
  const whole = formatStructuredForAi(result);
  if (!limitBytes) return { text: whole, cut: false, omitted: {} };
  if (Buffer.byteLength(whole) <= limitBytes && promptBytes(whole) <= limitBytes) {
    return { text: whole, cut: false, omitted: {} };
  }
  const longest = Math.max(0, ...FAILURE_LISTS.map((list) => result[list]?.length ?? 0));
  let low = 0;
  let high = Math.min(longest, Math.ceil(limitBytes / MIN_BYTES_PER_ENTRY));
  let best = null;
  while (low <= high) {
    const perList = Math.floor((low + high) / 2);
    const { cut, omitted } = cutStructured(result, perList);
    const text = formatStructuredForAi(cut);
    if (promptBytes(text) <= limitBytes) {
      best = { text, cut: true, omitted };
      low = perList + 1;
    } else {
      high = perList - 1;
    }
  }
  if (!best) {
    throw new Error(
      `The deploy result does not fit in the ${Math.floor(limitBytes / 1024)} KB the AI provider takes as one command-line argument.`,
    );
  }
  return best;
}

export function runHeuristicAnalysis(logContent, { plainText = logContent } = {}) {
  const structured = readDeployResult(logContent);
  const findings = structured ? structuredFindings(structured) : catalogueHints(plainText);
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
