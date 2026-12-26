export const PROTOCOL_VERSION = '1.5';

// GUARD(test: packages/flow-core/test/bridge-contract-org-id.test.ts::the protocol that carries): older bridges ignore orgId and act on their own org
export const ORG_CHECK_MIN_PROTOCOL = '1.5';

// GUARD(test: packages/flow-core/test/bridge-contract-org-id.test.ts::are the org-bound kinds): a client must confirm the bridge version before it sends these
export const ORG_BOUND_KINDS: readonly SfdtRequestKind[] = ['deploy', 'rollback'];
export function isOrgBoundKind(kind: unknown): boolean {
  return typeof kind === 'string' && (ORG_BOUND_KINDS as readonly string[]).includes(kind);
}

export type SfdtRequestKind =
  | 'ping'
  | 'version'
  | 'deploy'
  | 'rollback'
  | 'quality'
  | 'quality.results'
  | 'ai'
  | 'drift'
  | 'scan'
  | 'compare'
  | 'org-health'
  | 'telemetry.snapshot'
  | 'manifest.discover'
  | 'manifest.render';

export interface RequestEnvelope {
  requestId: string;
}

export interface PingRequest extends RequestEnvelope {
  kind: 'ping';
}

export interface VersionRequest extends RequestEnvelope {
  kind: 'version';
}

export interface DeployRequest extends RequestEnvelope {
  kind: 'deploy';
  flowApiName?: string;
  // GUARD(test: packages/flow-core/test/bridge-contract.test.ts::deploy requires flowId): older extensions send only flowId
  flowId?: string;
  targetOrg?: string;
  orgId: string;
  validateOnly?: boolean;
}

export interface RollbackRequest extends RequestEnvelope {
  kind: 'rollback';
  flowApiName?: string;
  // GUARD(test: packages/flow-core/test/bridge-contract.test.ts::rollback requires a flow identifier): older extensions send only flowId
  flowId?: string;
  toVersion: number;
  targetOrg?: string;
  orgId: string;
}

export interface QualityRequest extends RequestEnvelope {
  kind: 'quality';
  flowXml: string;
}

/**
 * Read the latest `sfdt quality` run recorded in `logs/quality-latest.json`
 * (written when the command runs through `sfdt ui`). No request fields — the
 * bridge reads whatever is on disk for the active project, exactly like
 * `org-health`. Read-only by design: a Code Analyzer sweep is minutes of work
 * and must not be triggered by a browser click.
 */
export interface QualityResultsRequest extends RequestEnvelope {
  kind: 'quality.results';
}

export interface AiRequest extends RequestEnvelope {
  kind: 'ai';
  prompt: string;
  context?: Record<string, unknown>;
}

export interface DriftRequest extends RequestEnvelope {
  kind: 'drift';
  component: string;
  /** When true, run drift live (heavy) before returning; otherwise return the
   *  latest snapshot. Defaults to false. */
  refresh?: boolean;
}

export interface ScanRequest extends RequestEnvelope {
  kind: 'scan';
  scanType: 'scheduled' | 'all';
}

export interface CompareRequest extends RequestEnvelope {
  kind: 'compare';
  left: string;
  right: string;
}

/**
 * Read the latest org diagnose/audit and monitoring snapshots that the
 * `sfdt audit` / `sfdt monitor` commands wrote to `logs/audit-latest.json` and
 * `logs/monitor-latest.json`. No request fields — the bridge reads whatever is
 * on disk for the active project. Used by the extension's Org Health panel.
 */
export interface OrgHealthRequest extends RequestEnvelope {
  kind: 'org-health';
}

/**
 * Push the extension's local telemetry counters to the bridge so the CLI
 * (`sfdt extension stats`) can show them. The extension calls this from the
 * options page on load when telemetry is opted in. The bridge writes the
 * payload to <project>/.sfdt/telemetry-snapshot.json.
 */
export interface TelemetrySnapshotRequest extends RequestEnvelope {
  kind: 'telemetry.snapshot';
  monthKey: string;
  counters: Record<
    string,
    {
      activated: number;
      errored: number;
      disabled_remote: number;
    }
  >;
}

/**
 * Read-only org metadata discovery for the manifest builder. Two shapes,
 * discriminated by the presence of `type`:
 *   - no `type`  → list the org's metadata type names
 *                  (`sf org list metadata-types` via org-inventory).
 *   - with `type` → list the members of that one metadata type
 *                  (`sf org list metadata` via org-inventory).
 * A listMetadata failure surfaces as an error response — never a fabricated
 * empty tree.
 */
export interface ManifestDiscoverRequest extends RequestEnvelope {
  kind: 'manifest.discover';
  org?: string;
  type?: string;
}

/**
 * Render selected components into manifest XML — pure, no org round-trip.
 * Every surface renders through the CLI's single writer
 * (`renderPackageXml` in src/lib/metadata-mapper.js), so bridge output is
 * byte-identical to what `sfdt manifest` and the GUI builder produce.
 * Destructive mode returns the pair `{destructiveChangesXml, emptyPackageXml}`
 * expected by `sf project deploy`.
 */
export interface ManifestRenderRequest extends RequestEnvelope {
  kind: 'manifest.render';
  items: Array<{ type: string; member: string }>;
  mode?: 'additive' | 'destructive';
  apiVersion?: string;
}

export type SfdtRequest =
  | PingRequest
  | VersionRequest
  | DeployRequest
  | RollbackRequest
  | QualityRequest
  | QualityResultsRequest
  | AiRequest
  | DriftRequest
  | ScanRequest
  | CompareRequest
  | OrgHealthRequest
  | TelemetrySnapshotRequest
  | ManifestDiscoverRequest
  | ManifestRenderRequest;

export interface SfdtSuccessResponse<T = unknown> {
  ok: true;
  requestId: string;
  data: T;
}

export interface SfdtErrorResponse {
  ok: false;
  requestId: string;
  error: string;
  code?:
    | 'BRIDGE_OFFLINE'
    | 'BRIDGE_UNAUTHORIZED'
    | 'BRIDGE_FORBIDDEN'
    | 'REQUEST_INVALID'
    | 'NOT_IMPLEMENTED'
    | 'NOT_FOUND'
    | 'ORG_MISMATCH'
    | 'ORG_UNVERIFIED'
    | 'INTERNAL_ERROR';
}

export type SfdtResponse<T = unknown> = SfdtSuccessResponse<T> | SfdtErrorResponse;

export interface PingResponseData {
  pong: true;
  serverVersion: string;
  protocolVersion?: string;
  transport: 'localhost' | 'native' | 'unknown';
  /**
   * Feature ids the user (or CI) has disabled remotely via
   * .sfdt/feature-flags.json. Optional for back-compat with older bridge
   * servers that don't return the field — consumers treat undefined as [].
   */
  disabledFeatures?: readonly string[];
}

export type ProtocolNegotiation =
  | { ok: true; severity: 'ok' }
  | { ok: true; severity: 'warn'; message: string }
  | { ok: false; severity: 'error'; message: string };

/**
 * Compare a server-reported protocolVersion against the client's expected
 * version. Returns an explicit negotiation result so the client can decide
 * whether to log a warning, refuse to send requests, or proceed silently.
 *
 *   same major + same minor   → ok
 *   same major + diff minor   → warn (backward-compatible per semver)
 *   different major           → error (refuse)
 *   unparseable               → error (refuse, defensive)
 *
 * Treats a missing serverVersion as the legacy "0.0" so old bridge servers
 * which never sent the field surface as a major mismatch that prompts the
 * user to upgrade.
 */
export function negotiateProtocolVersion(
  serverVersion: string | undefined,
  clientVersion: string = PROTOCOL_VERSION,
): ProtocolNegotiation {
  const effectiveServer = serverVersion ?? '0.0';
  const parse = (v: string): { major: number; minor: number } | null => {
    const m = /^(\d+)\.(\d+)(?:\..*)?$/.exec(v);
    if (!m) return null;
    return { major: Number(m[1]), minor: Number(m[2]) };
  };
  const s = parse(effectiveServer);
  const c = parse(clientVersion);
  if (!s || !c) {
    return {
      ok: false,
      severity: 'error',
      message: `Could not parse protocol version: server="${effectiveServer}", client="${clientVersion}".`,
    };
  }
  if (s.major !== c.major) {
    const direction = s.major > c.major ? 'extension' : 'sfdt CLI';
    return {
      ok: false,
      severity: 'error',
      message: `Bridge protocol major version mismatch: server ${effectiveServer}, client ${clientVersion}. Upgrade the ${direction} to continue.`,
    };
  }
  if (s.minor !== c.minor) {
    return {
      ok: true,
      severity: 'warn',
      message: `Bridge protocol minor mismatch: server ${effectiveServer}, client ${clientVersion}. Compatible, but newer fields/kinds may be unavailable on the older side.`,
    };
  }
  return { ok: true, severity: 'ok' };
}

/**
 * Does a bridge that reports this protocol version verify `orgId` on deploy
 * and rollback? False for anything older than ORG_CHECK_MIN_PROTOCOL and for
 * a version that is missing or unreadable: when in doubt the client must not
 * send a request that could change the wrong org.
 */
export function bridgeChecksOrg(serverVersion: string | undefined): boolean {
  const parse = (v: string | undefined): [number, number] | null => {
    const m = /^(\d+)\.(\d+)(?:\..*)?$/.exec(v ?? '');
    return m ? [Number(m[1]), Number(m[2])] : null;
  };
  const server = parse(serverVersion);
  const min = parse(ORG_CHECK_MIN_PROTOCOL);
  if (!server || !min) return false;
  return server[0] > min[0] || (server[0] === min[0] && server[1] >= min[1]);
}

export interface VersionResponseData {
  version: string;
}

export interface QualityResponseData {
  overallScore: number;
  rating: string;
  severityCounts: Record<string, number>;
  categoryCounts: Record<string, number>;
  issueFamilyCount: number;
}

/**
 * A single org-health snapshot as written by `sfdt audit` / `sfdt monitor`.
 * `data` is the `{ timestamp, org, orgId?, checks, summary }` payload; it is left
 * as an open record so the contract doesn't have to track every check field.
 * `orgId` (added with the AI-Readiness Index) lets a consumer refuse a snapshot
 * taken against a different org; older CLIs omit it.
 */
export interface OrgHealthSnapshot {
  timestamp: string;
  data: Record<string, unknown>;
}

export interface OrgHealthResponseData {
  audit: OrgHealthSnapshot | null;
  monitor: OrgHealthSnapshot | null;
}

/**
 * One Code Analyzer violation, already flattened by the CLI's
 * `parseQualityLines` (which absorbs the v5 / legacy-v4 output-shape split, so
 * every consumer sees this one shape). `severity` is the analyzer's 1–5 scale:
 * 1 = critical, 2 = high, 3 = medium, 4+ = low.
 */
export interface QualityViolation {
  file: string;
  line: number;
  rule: string;
  /** Analyzer engine attribution (pmd, eslint, …). Absent on legacy v4 output. */
  engine?: string;
  severity: number;
  message: string;
}

/**
 * quality.results success payload.
 *
 * `available: false` means no run has been recorded yet — `hint` says how to
 * record one. When available, `status` is the CLI's own verdict and carries a
 * third state beyond PASS/FAIL: **SKIPPED**, meaning Code Analyzer never ran.
 * A skipped scan MUST NOT be presented as a pass by any consumer; that is the
 * whole reason the marker exists (see scripts/quality/code-analyzer.sh).
 */
export interface QualityResultsResponseData {
  available: boolean;
  /** Present only when `available` is false. */
  hint?: string;
  timestamp?: string | null;
  status?: 'PASS' | 'FAIL' | 'SKIPPED' | null;
  summary?: { critical: number; high: number; medium: number; low: number };
  violations?: QualityViolation[];
  /** Why the scan was skipped. Non-null only when `status` is SKIPPED. */
  unavailableMessage?: string | null;
}

/**
 * manifest.discover success payload. Exactly one of `types` / `members` is
 * present, matching the request shape: type-less requests return `types`,
 * typed requests return `type` + `members`.
 */
export interface ManifestDiscoverResponseData {
  org: string;
  types?: string[];
  type?: string;
  members?: string[];
}

/** manifest.render success payload — additive mode. */
export interface ManifestRenderAdditiveData {
  mode: 'additive';
  xml: string;
}

/** manifest.render success payload — destructive mode (the paired files). */
export interface ManifestRenderDestructiveData {
  mode: 'destructive';
  destructiveChangesXml: string;
  emptyPackageXml: string;
}

export type ManifestRenderResponseData =
  | ManifestRenderAdditiveData
  | ManifestRenderDestructiveData;

export interface ValidationError {
  field: string;
  reason: string;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

// GUARD(test: packages/flow-core/test/bridge-contract.test.ts::rejects a requestId longer than 256 characters): the id is echoed in every reply, and native replies are limited to 1 MB
const REQUEST_ID_MAX_LEN = 256;
function isValidRequestId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= REQUEST_ID_MAX_LEN;
}

// GUARD(test: packages/flow-core/test/bridge-contract.test.ts::rejects telemetry.snapshot with more than 500 counter keys): any number of counters would fill the disk
const COUNTERS_MAX_KEYS = 500;

// GUARD(test: packages/flow-core/test/bridge-contract.test.ts::deploy: accepts a valid targetOrg): an alias that starts with a hyphen would be read as an sf option
export const ORG_ALIAS_RE = /^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/;
export const ORG_ALIAS_MAX_LEN = 80;
export function isValidOrgAlias(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= ORG_ALIAS_MAX_LEN &&
    ORG_ALIAS_RE.test(v)
  );
}

// GUARD(test: packages/flow-core/test/bridge-contract-org-id.test.ts::takes 15- and 18-character): Setup shows 15 characters, the APIs return 18
export const ORG_ID_RE = /^00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
export function isValidOrgId(v: unknown): v is string {
  return typeof v === 'string' && ORG_ID_RE.test(v);
}

/**
 * Do two org ids name the same org? Compares the 15-character id (the three
 * extra characters of the 18-character form are derived from it), case
 * sensitively. Anything that is not an org id matches nothing, so a missing
 * value on both sides is never a match.
 */
export function sameOrgId(a: unknown, b: unknown): boolean {
  return isValidOrgId(a) && isValidOrgId(b) && a.slice(0, 15) === b.slice(0, 15);
}

const ORG_ID_REASON =
  'must be the 15- or 18-character id of the org open in the browser (00D…). ' +
  'sfdt checks it against the org it is about to change. ' +
  'A request without it comes from an older extension: update the sfdt browser extension';

// GUARD(test: packages/flow-core/test/bridge-contract.test.ts::deploy: rejects a malformed flowApiName): the name becomes an argument of sf
export const DEVELOPER_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
function isValidDeveloperName(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && DEVELOPER_NAME_RE.test(v);
}

// GUARD(test: packages/flow-core/test/bridge-contract.test.ts::manifest.discover rejects a flag-injection org and a malformed type): the type becomes an argument of sf
export const METADATA_TYPE_RE = /^[A-Za-z][A-Za-z0-9]*$/;
function isValidMetadataType(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && METADATA_TYPE_RE.test(v);
}

// GUARD(test: packages/flow-core/test/bridge-contract.test.ts::manifest.render caps items at 20000 entries): the server refuses more items than this
export const MANIFEST_ITEMS_MAX = 20_000;

export const API_VERSION_RE = /^\d+\.\d+$/;

/**
 * Collapse `[{type, member}]` manifest items into the `{type: members[]}`
 * map that renderPackageXml consumes. Shared by the HTTP bridge, the native
 * host, and any other transport so the filtering semantics cannot drift
 * (mirrors the gui-server's collectManifestItems):
 *   - entries with a malformed type or empty member are skipped;
 *   - members containing XML-special or control characters are skipped so a
 *     request payload cannot inject markup into the rendered manifest;
 *   - a `*` member collapses the whole type to the wildcard.
 */
export function collapseManifestItems(
  items: Array<{ type: string; member: string }>,
): Record<string, string[]> {
  const metaMap = new Map<string, Set<string>>();
  for (const { type, member } of items) {
    if (typeof type !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(type)) continue;
    if (typeof member !== 'string' || !member.trim()) continue;
    if (/[<>&"']/.test(member) || [...member].some((c) => c.charCodeAt(0) < 0x20)) continue;
    if (!metaMap.has(type)) metaMap.set(type, new Set());
    metaMap.get(type)!.add(member.trim());
  }
  const out: Record<string, string[]> = {};
  for (const [type, members] of metaMap) {
    out[type] = members.has('*') ? ['*'] : [...members];
  }
  return out;
}

export const KNOWN_KINDS: readonly SfdtRequestKind[] = [
  'ping',
  'version',
  'deploy',
  'rollback',
  'quality',
  'quality.results',
  'ai',
  'drift',
  'scan',
  'compare',
  'org-health',
  'telemetry.snapshot',
  'manifest.discover',
  'manifest.render',
];

export function validateSfdtRequest(input: unknown): {
  ok: true;
  request: SfdtRequest;
} | {
  ok: false;
  errors: ValidationError[];
} {
  const errors: ValidationError[] = [];
  if (!isObject(input)) {
    return { ok: false, errors: [{ field: '(root)', reason: 'must be an object' }] };
  }
  if (!isValidRequestId(input.requestId)) {
    errors.push({
      field: 'requestId',
      reason: `must be a non-empty string of at most ${REQUEST_ID_MAX_LEN} characters`,
    });
  }
  if (!isNonEmptyString(input.kind) || !KNOWN_KINDS.includes(input.kind as SfdtRequestKind)) {
    errors.push({
      field: 'kind',
      reason: `must be one of: ${KNOWN_KINDS.join(', ')}`,
    });
    return { ok: false, errors };
  }
  const kind = input.kind as SfdtRequestKind;

  switch (kind) {
    case 'ping':
    case 'version':
      break;
    case 'deploy':
      if (!isNonEmptyString(input.flowApiName) && !isNonEmptyString(input.flowId)) {
        errors.push({
          field: 'flowApiName',
          reason: 'must be a non-empty string (or set flowId for legacy compatibility)',
        });
      }
      if (input.flowApiName !== undefined && !isValidDeveloperName(input.flowApiName)) {
        errors.push({
          field: 'flowApiName',
          reason: 'must match /^[A-Za-z][A-Za-z0-9_]*$/ if present',
        });
      }
      if (input.flowId !== undefined && !isNonEmptyString(input.flowId)) {
        errors.push({ field: 'flowId', reason: 'must be a non-empty string if present' });
      }
      if (input.targetOrg !== undefined && !isValidOrgAlias(input.targetOrg)) {
        errors.push({
          field: 'targetOrg',
          reason: 'must match /^[A-Za-z0-9@][A-Za-z0-9_.\\-@]*$/ if present (first char alphanumeric or @)',
        });
      }
      if (!isValidOrgId(input.orgId)) {
        errors.push({ field: 'orgId', reason: ORG_ID_REASON });
      }
      if (input.validateOnly !== undefined && typeof input.validateOnly !== 'boolean') {
        errors.push({ field: 'validateOnly', reason: 'must be a boolean if present' });
      }
      break;
    case 'rollback': {
      const hasApiName = isNonEmptyString(input.flowApiName);
      const hasFlowId = isNonEmptyString(input.flowId);
      if (!hasApiName && !hasFlowId) {
        errors.push({ field: 'flowApiName', reason: 'must be a non-empty string (or pass flowId)' });
      }
      if (hasApiName && !isValidDeveloperName(input.flowApiName)) {
        errors.push({
          field: 'flowApiName',
          reason: 'must match /^[A-Za-z][A-Za-z0-9_]*$/',
        });
      }
      if (typeof input.toVersion !== 'number' || !Number.isInteger(input.toVersion) || input.toVersion < 0) {
        errors.push({ field: 'toVersion', reason: 'must be a non-negative integer (0 deactivates)' });
      }
      if (input.targetOrg !== undefined && !isValidOrgAlias(input.targetOrg)) {
        errors.push({
          field: 'targetOrg',
          reason: 'must match /^[A-Za-z0-9@][A-Za-z0-9_.\\-@]*$/ if present (first char alphanumeric or @)',
        });
      }
      if (!isValidOrgId(input.orgId)) {
        errors.push({ field: 'orgId', reason: ORG_ID_REASON });
      }
      break;
    }
    case 'quality':
      if (!isNonEmptyString(input.flowXml)) errors.push({ field: 'flowXml', reason: 'must be a non-empty string' });
      break;
    case 'quality.results':
      break;
    case 'ai':
      if (!isNonEmptyString(input.prompt)) errors.push({ field: 'prompt', reason: 'must be a non-empty string' });
      if (input.context !== undefined && !isObject(input.context)) {
        errors.push({ field: 'context', reason: 'must be an object if present' });
      }
      break;
    case 'drift':
      if (!isNonEmptyString(input.component)) errors.push({ field: 'component', reason: 'must be a non-empty string' });
      if (input.refresh !== undefined && typeof input.refresh !== 'boolean') {
        errors.push({ field: 'refresh', reason: 'must be a boolean when present' });
      }
      break;
    case 'scan':
      if (input.scanType !== 'scheduled' && input.scanType !== 'all') {
        errors.push({ field: 'scanType', reason: "must be 'scheduled' or 'all'" });
      }
      break;
    case 'compare':
      // GUARD(test: packages/flow-core/test/bridge-contract.test.ts::compare refuses an org alias that would be read as an option): both aliases become arguments of sf
      if (!isValidOrgAlias(input.left)) {
        errors.push({ field: 'left', reason: 'must match /^[A-Za-z0-9@][A-Za-z0-9_.\\-@]*$/' });
      }
      if (!isValidOrgAlias(input.right)) {
        errors.push({ field: 'right', reason: 'must match /^[A-Za-z0-9@][A-Za-z0-9_.\\-@]*$/' });
      }
      break;
    case 'org-health':
      break;
    case 'telemetry.snapshot':
      if (!isNonEmptyString(input.monthKey)) {
        errors.push({ field: 'monthKey', reason: "must be a non-empty string like '2026-05'" });
      } else if (!/^\d{4}-\d{2}$/.test(input.monthKey)) {
        errors.push({ field: 'monthKey', reason: "must match 'YYYY-MM'" });
      }
      if (!isObject(input.counters)) {
        errors.push({ field: 'counters', reason: 'must be an object keyed by featureId' });
      } else if (Object.keys(input.counters).length > COUNTERS_MAX_KEYS) {
        errors.push({
          field: 'counters',
          reason: `must have at most ${COUNTERS_MAX_KEYS} keys`,
        });
      } else {
        for (const [id, counter] of Object.entries(input.counters)) {
          if (!isObject(counter)) {
            errors.push({ field: `counters.${id}`, reason: 'must be an object' });
            continue;
          }
          for (const k of ['activated', 'errored', 'disabled_remote']) {
            if (typeof counter[k] !== 'number' || !Number.isFinite(counter[k])) {
              errors.push({ field: `counters.${id}.${k}`, reason: 'must be a finite number' });
            }
          }
        }
      }
      break;
    case 'manifest.discover':
      if (input.org !== undefined && !isValidOrgAlias(input.org)) {
        errors.push({
          field: 'org',
          reason: 'must match /^[A-Za-z0-9@][A-Za-z0-9_.\\-@]*$/ if present (first char alphanumeric or @)',
        });
      }
      if (input.type !== undefined && !isValidMetadataType(input.type)) {
        errors.push({ field: 'type', reason: 'must match /^[A-Za-z][A-Za-z0-9]*$/ if present' });
      }
      break;
    case 'manifest.render': {
      if (!Array.isArray(input.items) || input.items.length === 0) {
        errors.push({ field: 'items', reason: 'must be a non-empty array of {type, member}' });
      } else if (input.items.length > MANIFEST_ITEMS_MAX) {
        errors.push({ field: 'items', reason: `must have at most ${MANIFEST_ITEMS_MAX} entries` });
      } else if (!input.items.every((it: unknown) => isObject(it))) {
        errors.push({ field: 'items', reason: 'every entry must be an object' });
      }
      if (input.mode !== undefined && input.mode !== 'additive' && input.mode !== 'destructive') {
        errors.push({ field: 'mode', reason: "must be 'additive' or 'destructive' if present" });
      }
      if (input.apiVersion !== undefined) {
        if (typeof input.apiVersion !== 'string' || !API_VERSION_RE.test(input.apiVersion)) {
          errors.push({ field: 'apiVersion', reason: "must match /^\\d+\\.\\d+$/ if present (e.g. '63.0')" });
        }
      }
      break;
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, request: input as unknown as SfdtRequest };
}

export function makeErrorResponse(
  requestId: string,
  error: string,
  code?: SfdtErrorResponse['code'],
): SfdtErrorResponse {
  return code !== undefined
    ? { ok: false, requestId, error, code }
    : { ok: false, requestId, error };
}

export function makeSuccessResponse<T>(requestId: string, data: T): SfdtSuccessResponse<T> {
  return { ok: true, requestId, data };
}
