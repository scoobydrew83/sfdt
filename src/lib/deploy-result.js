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

function findJsonObject(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const whole = parseJsonObject(trimmed);
  if (whole) return whole;
  if (!trimmed.endsWith('}')) return null;
  for (let at = trimmed.indexOf('\n{'); at !== -1; at = trimmed.indexOf('\n{', at + 1)) {
    const found = parseJsonObject(trimmed.slice(at + 1));
    if (found) return found;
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
