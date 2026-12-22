/**
 * The CI gate of `sfdt flow scan`: `--fail-on <severity>` and `--min-score <n>`.
 *
 * A flow fails the gate when one of its issue families is at or above the
 * `--fail-on` severity, or when its score is below `--min-score`.
 *
 * The gate fails closed: a flow the scan could not read is listed in
 * `unchecked` and fails the gate too, so a scan that read nothing (an expired
 * session, a missing permission) can never report a pass. A gate that silently
 * skips a flow is not a gate.
 */

export const FLOW_SCAN_SEVERITIES = ['info', 'low', 'medium', 'high'];

const RANK = Object.fromEntries(FLOW_SCAN_SEVERITIES.map((s, i) => [s, i]));

/**
 * Validate the raw Commander options. Returns `{ failOn, minScore }` with
 * null for an option that was not given; throws on a bad value.
 */
export function parseFlowScanGateOptions({ failOn, minScore } = {}) {
  let severity = null;
  if (failOn !== undefined && failOn !== null) {
    severity = String(failOn).toLowerCase();
    if (!(severity in RANK)) {
      throw new Error(`Invalid --fail-on: ${failOn} (use one of ${FLOW_SCAN_SEVERITIES.join(', ')})`);
    }
  }
  let floor = null;
  if (minScore !== undefined && minScore !== null) {
    floor = Number(minScore);
    if (String(minScore).trim() === '' || !Number.isFinite(floor) || floor < 0 || floor > 100) {
      throw new Error(`Invalid --min-score: ${minScore} (use a number from 0 to 100)`);
    }
  }
  return { failOn: severity, minScore: floor };
}

/**
 * Judge a flow-scan report against the gate. Returns null when neither
 * option is set, otherwise
 * `{ passed, failOn, minScore, checked, failures, unchecked }`: `checked` is
 * how many flows were read and judged, `unchecked` names the flows that could
 * not be read. `passed` is true only when no checked flow failed and every
 * flow was read.
 */
export function evaluateFlowScanGate(scan, { failOn = null, minScore = null } = {}) {
  if (failOn == null && minScore == null) return null;
  const failures = [];
  for (const report of scan?.reports ?? []) {
    const reasons = [];
    if (failOn != null) {
      const hits = (report.issueFamilies ?? []).filter(
        (family) => (RANK[family.severity] ?? -1) >= RANK[failOn],
      );
      for (const family of hits) reasons.push(`${family.severity}: ${family.title}`);
    }
    if (minScore != null) {
      if (typeof report.overallScore !== 'number' || !Number.isFinite(report.overallScore)) {
        reasons.push(`no score, so it cannot clear ${minScore}`);
      } else if (report.overallScore < minScore) {
        reasons.push(`score ${report.overallScore} is below ${minScore}`);
      }
    }
    if (reasons.length > 0) {
      failures.push({
        developerName: report.developerName,
        label: report.label ?? report.developerName,
        overallScore: report.overallScore,
        reasons,
      });
    }
  }
  const unchecked = (scan?.errors ?? [])
    .map((e) => e.developerName ?? e.flowDefinitionId ?? 'unknown flow')
    .sort((a, b) => a.localeCompare(b));
  return {
    passed: failures.length === 0 && unchecked.length === 0,
    failOn,
    minScore,
    checked: (scan?.reports ?? []).length,
    failures,
    unchecked,
  };
}

/**
 * One line per reason the gate failed, for the JSON envelope's `warnings`.
 * Empty when the gate passed or is off.
 */
export function flowScanGateWarnings(gate) {
  if (!gate || gate.passed) return [];
  const plural = (n) => (n === 1 ? '' : 's');
  const warnings = [];
  if (gate.failures.length > 0) {
    warnings.push(`${gate.failures.length} flow${plural(gate.failures.length)} failed the flow scan gate`);
  }
  if (gate.unchecked.length > 0) {
    const n = gate.unchecked.length;
    const what = gate.checked === 0 ? 'no flow was checked' : `${gate.checked} checked`;
    warnings.push(
      `${n} flow${plural(n)} could not be read, so the flow scan gate fails (${what}): ${gate.unchecked.join(', ')}`,
    );
  }
  return warnings;
}
