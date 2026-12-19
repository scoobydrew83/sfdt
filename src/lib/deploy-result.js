// Read the structured result of `sf project deploy start|validate|report|resume|quick --json`.
//
// Shapes (Salesforce CLI 2.161.16, plugin-deploy-retrieve 4.4.7):
//   - success or failed deploy: `{ status, result: DeployResultJson, warnings }`, where
//     `result.details.componentFailures` and `result.details.runTestResult.failures` are an
//     object or an array (the Metadata API returns a bare object for one entry);
//   - a command error: `{ name, message, exitCode, status, ... }`, sometimes with `data`;
//   - an sfdt deploy archive (logs/deploy-results/*.json): `{ schemaVersion: 'raw-1', rawOutput }`.
// Text that is not JSON (pasted terminal output) is not a structured result.

const toArray = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const toInt = (v) => {
  const n = parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) ? n : null;
};

function parseJsonObject(text) {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** The JSON object in `text`: the whole text, or from the first line that opens one. */
function findJsonObject(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const whole = parseJsonObject(trimmed);
  if (whole) return whole;
  const lines = trimmed.split('\n');
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].startsWith('{')) {
      const found = parseJsonObject(lines.slice(i).join('\n'));
      if (found) return found;
    }
  }
  return null;
}

function looksLikeDeployResult(r) {
  return (
    !!r &&
    typeof r === 'object' &&
    (r.details !== undefined || r.numberComponentErrors !== undefined || (typeof r.status === 'string' && Array.isArray(r.files)))
  );
}

function summarizeResult(r) {
  const details = r.details ?? {};
  let componentFailures = toArray(details.componentFailures).map((f) => ({
    type: f.componentType ?? null,
    name: f.fullName ?? null,
    file: f.fileName ?? null,
    line: toInt(f.lineNumber),
    column: toInt(f.columnNumber),
    problem: String(f.problem ?? ''),
    problemType: f.problemType ?? 'Error',
  }));
  if (!componentFailures.length) {
    // Without details (for example a trimmed report), the failed file responses carry the error.
    componentFailures = toArray(r.files)
      .filter((f) => f?.state === 'Failed')
      .map((f) => ({
        type: f.type ?? null,
        name: f.fullName ?? null,
        file: f.filePath ?? null,
        line: toInt(f.lineNumber),
        column: toInt(f.columnNumber),
        problem: String(f.error ?? ''),
        problemType: f.problemType ?? 'Error',
      }));
  }
  const tests = details.runTestResult ?? {};
  return {
    kind: 'deploy',
    id: r.id ?? null,
    status: r.status ?? null,
    success: r.success ?? null,
    checkOnly: r.checkOnly ?? null,
    errorMessage: r.errorMessage ?? null,
    componentFailures,
    testFailures: toArray(tests.failures).map((t) => ({
      name: t.name ?? null,
      methodName: t.methodName ?? null,
      message: String(t.message ?? ''),
      stackTrace: t.stackTrace ?? null,
    })),
    coverageWarnings: toArray(tests.codeCoverageWarnings).map((w) => String(w.message ?? '')).filter(Boolean),
    notifications: toArray(r.notifications).map((n) => ({ code: n.messageCode ?? null, text: String(n.messageText ?? '') })),
    counts: {
      componentErrors: r.numberComponentErrors ?? componentFailures.length,
      testErrors: r.numberTestErrors ?? null,
      testsRun: toInt(tests.numTestsRun) ?? r.numberTestsCompleted ?? null,
    },
  };
}

/**
 * Read a structured deploy result from `text`, or return null when the text holds none.
 *
 * @param {string} text
 * @param {number} [depth] - internal: unwrapping an sfdt archive
 * @returns {object|null} `{ kind: 'deploy', ... }` or `{ kind: 'error', name, message }`
 */
export function readDeployResult(text, depth = 0) {
  const obj = findJsonObject(text);
  if (!obj) return null;
  if (obj.schemaVersion === 'raw-1' && typeof obj.rawOutput === 'string' && depth === 0) {
    return readDeployResult(obj.rawOutput, 1);
  }
  if (looksLikeDeployResult(obj.result)) return summarizeResult(obj.result);
  if (looksLikeDeployResult(obj.data)) return summarizeResult(obj.data);
  if (looksLikeDeployResult(obj)) return summarizeResult(obj);
  if (typeof obj.name === 'string' && typeof obj.message === 'string') {
    return { kind: 'error', name: obj.name, message: obj.message };
  }
  return null;
}
