/**
 * Org-health finding rendering — shared across surfaces.
 *
 * `sfdt audit` / `sfdt monitor` emit findings as loosely-typed bags whose shape
 * depends on which check produced them (deprecated API versions, inactive
 * users, audit-trail entries, failed Apex jobs, license usage, governor limits,
 * the security health-check score, backup batch errors). This single function
 * turns any of those into a one-line description.
 *
 * It lives in flow-core (zero-dependency, browser-safe) so the CLI report, the
 * GUI dashboard, and the Chrome extension all render findings identically and
 * can never drift apart — historically each surface kept its own copy and they
 * diverged (e.g. licenses emit `total` while limits emit `max`).
 */

/** Coerce an unknown bag value to a string, or undefined when null/absent. */
function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : v == null ? undefined : String(v);
}

export function describeFinding(f: Record<string, unknown>): string {
  // GUARD(test: packages/flow-core/test/health-findings.test.ts::renders a burst of setup changes with both rates): the row also has a user and a name, which later branches read
  if (f.anomaly === 'velocity') {
    return `${str(f.user)}: ${str(f.observed)} setup changes in ${str(f.windowHours)}h ` +
      `(${str(f.observedPerDay)}/day vs a ${str(f.baselinePerDay)}/day baseline — ${str(f.ratio)}×)`;
  }
  // GUARD(test: packages/flow-core/test/permissions.test.ts::renders a permission finding as a permission line, NOT as an inactive user): the row has a username, which would read as a dormant login
  if (f.permission === 'granted') {
    const who = str(f.username) ?? str(f.parent);
    const what = f.field ? `${str(f.object)}.${str(f.field)}` : str(f.object);
    return `${who} grants ${str(f.grant)} on ${what}`;
  }
  if (f.name != null && f.apiVersion != null) {
    return `${f.type ? `${str(f.type)} ` : ''}${str(f.name)} (API ${str(f.apiVersion)})`;
  }
  if (f.username != null) {
    return `${str(f.name) ?? str(f.username)} <${str(f.username)}>${f.lastLogin ? ` — last login ${str(f.lastLogin)}` : ''}`;
  }
  // GUARD(test: packages/flow-core/test/health-findings.test.ts::renders a setup audit-trail entry): rows from older snapshots have no severity or category
  if (f.action != null) {
    const sev = f.severity ? `[${str(f.severity)}] ` : '';
    const what = f.category ? `${str(f.category)}: ` : '';
    return `${sev}${str(f.date)}: ${what}${str(f.action)} (${str(f.section)}) by ${str(f.user)}`;
  }
  if (f.job != null) {
    const detail = f.status ? ` — ${str(f.status)}` : '';
    return `${str(f.date)}: ${str(f.job)} (${str(f.type)}) — ${str(f.errors)} error(s)${detail}`;
  }
  // License usage emits `total`; governor limits emit `max` (with a `ratio`).
  // GUARD(test: packages/flow-core/test/health-findings.test.ts::renders license usage): license rows use total, limit rows use max
  const denom = f.max ?? f.total;
  if (f.name != null && denom != null) {
    const pct = f.ratio != null ? ` (${Math.round(Number(f.ratio) * 100)}%)` : '';
    return `${str(f.name)}: ${str(f.used)}/${str(denom)}${pct}`;
  }
  if (f.score != null) return `score ${str(f.score)}% (floor ${str(f.floor)}%)`;
  if (f.error != null) return String(f.error);
  if (f.name != null) return String(f.name);
  return JSON.stringify(f);
}
