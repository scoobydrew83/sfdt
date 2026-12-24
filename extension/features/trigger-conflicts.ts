// Portions derived from SF Flow Utility Toolkit (c) 2026 Mark Jones,
// MIT License. See THIRD_PARTY_NOTICES.md.

// Trigger Conflicts — one panel over the org's active record-triggered flows,
// with two views:
//
// - All triggered flows: every one of them, grouped by object, with timing,
//   event, trigger order, description and a Flow Builder link. Salesforce's own
//   Flow Trigger Explorer shows one object at a time. It renders from a single
//   `FlowDefinitionView` query, needs no per-flow request and no bridge.
// - Conflicts: the flows that share object + timing + event, in the sequence
//   Salesforce documents. Opening it reads the definition of those flows only.
//   Detection and wording are in @sfdt/flow-core, shared with the CLI.
//
// Activation routes through the sfdt bridge's `rollback` handler:
// activate-vN → toVersion: N, deactivate → toVersion: 0. Both flip
// FlowDefinition.Metadata.activeVersionNumber non-destructively.
//
// Which org: the request carries the id of the org this tab is signed in to
// and the bridge refuses it when its target org is a different org
// (lib/bridge-org.ts). Deactivate stops a flow for every user of the org, so
// it asks first.

import {
  compareTriggerOrder,
  describeFlowOrder,
  describeGroupOrder,
  detectTriggerConflicts,
  flowApiName,
  flowsSharingATrigger,
  placeUnreadFlows,
  readTriggerOrder,
  type FlowConflictCandidate,
  type FlowDefinitionViewRow,
  type OrderedConflictFlow,
  type OrderedFlowConflictGroup,
  type RawFlowMetadata,
} from '@sfdt/flow-core';
import type { SfdtResponse } from '@sfdt/flow-core/bridge-contract';
import type { Feature } from '../lib/feature-registry.js';
import { CONTEXTS } from '../lib/context-detector.js';
import { escapeSoql } from '../lib/escape.js';
import { getSalesforceApi, type SalesforceApiClient } from '../lib/salesforce-api.js';
import { callForBrowserOrg, type OrgBoundBridgeFactory } from '../lib/bridge-org.js';
import { confirmDialog } from '../ui/confirm-dialog.js';
import { showToast } from '../ui/toast.js';
import { presentView, type ViewHandle } from '../ui/present-view.js';
import { setTone, button, setLabel, toolbar } from '../lib/ui-controls.js';
import { renderSfError } from '../ui/panels.js';

// FlowDefinitionView is a standard, read-only object queryable via the Data API.
// Only record-triggered flows carry these TriggerType values.
const RECORD_TRIGGER_TYPES = ['RecordBeforeSave', 'RecordAfterSave', 'RecordBeforeDelete'] as const;

export interface TriggeredFlowRow extends FlowDefinitionViewRow {
  ApiName: string;
  ProcessType?: string | null;
  Description?: string | null;
}

export type TriggerTiming = 'BeforeSave' | 'AfterSave' | 'BeforeDelete' | 'Other';

// Native Trigger Explorer order: everything that runs before the save, then
// after-save automation, then before-delete. Keeps the panel scannable.
const TIMING_RANK: Record<TriggerTiming, number> = {
  BeforeSave: 0,
  AfterSave: 1,
  BeforeDelete: 2,
  Other: 3,
};

const TIMING_LABEL: Record<TriggerTiming, string> = {
  BeforeSave: 'Before Save',
  AfterSave: 'After Save',
  BeforeDelete: 'Before Delete',
  Other: 'Other',
};

const TIMING_COLOUR: Record<TriggerTiming, string> = {
  BeforeSave: 'var(--sfdt-color-brand)',
  AfterSave: 'var(--sfdt-color-success)',
  BeforeDelete: 'var(--sfdt-color-error)',
  Other: 'var(--sfdt-color-text-muted)',
};

export function triggerTiming(triggerType: string | null | undefined): TriggerTiming {
  const t = (triggerType ?? '').toLowerCase();
  if (t.includes('before') && t.includes('delete')) return 'BeforeDelete';
  if (t.includes('before')) return 'BeforeSave';
  if (t.includes('after')) return 'AfterSave';
  return 'Other';
}

function eventLabel(recordTriggerType: string | null | undefined): string {
  switch ((recordTriggerType ?? '').toLowerCase()) {
    case 'create':
      return 'on Create';
    case 'update':
      return 'on Update';
    case 'createandupdate':
    case 'createorupdate':
      return 'on Create or Update';
    case 'delete':
      return 'on Delete';
    default:
      return recordTriggerType ? `on ${recordTriggerType}` : '';
  }
}

export interface TriggeredFlow {
  apiName: string;
  label: string;
  timing: TriggerTiming;
  timingLabel: string;
  event: string;
  triggerOrder: number | null;
  orderReadable: boolean;
  processType: string;
  description: string;
  activeVersionId: string | null;
}

export interface ObjectGroup {
  object: string;
  flows: TriggeredFlow[];
}

/**
 * The heading of a flow's object, which also keeps objects apart: two of them
 * can share a label, so a heading that differs from the API name includes it.
 */
function objectHeading(row: TriggeredFlowRow): string {
  const label = (row.TriggerObjectOrEventLabel ?? '').trim();
  const apiName = row.TriggerObjectOrEvent?.QualifiedApiName;
  if (!apiName) return label ? `${label} (API name unknown)` : 'Unknown object';
  return !label || label === apiName ? apiName : `${label} (${apiName})`;
}

/** Group active record-triggered flows by object, sorted by timing, then trigger order. */
export function shapeTriggeredFlows(rows: readonly TriggeredFlowRow[]): ObjectGroup[] {
  const byObject = new Map<string, TriggeredFlow[]>();
  for (const r of rows) {
    const timing = triggerTiming(r.TriggerType);
    const object = objectHeading(r);
    const apiName = flowApiName(r.ApiName, r.NamespacePrefix);
    const order = readTriggerOrder(r.TriggerOrder);
    const flow: TriggeredFlow = {
      apiName,
      label: (r.Label ?? '').trim() || apiName,
      timing,
      timingLabel: TIMING_LABEL[timing],
      event: eventLabel(r.RecordTriggerType),
      triggerOrder: order.triggerOrder,
      orderReadable: order.readable,
      processType: r.ProcessType ?? '',
      description: (r.Description ?? '').trim(),
      activeVersionId: r.ActiveVersionId ?? null,
    };
    const list = byObject.get(object);
    if (list) list.push(flow);
    else byObject.set(object, [flow]);
  }

  const orderable = (f: TriggeredFlow) => ({
    name: f.apiName,
    triggerOrder: f.triggerOrder,
    readable: f.orderReadable,
  });
  const groups: ObjectGroup[] = [...byObject.entries()].map(([object, flows]) => ({
    object,
    flows: flows.sort(
      (a, b) =>
        TIMING_RANK[a.timing] - TIMING_RANK[b.timing] || compareTriggerOrder(orderable(a), orderable(b)),
    ),
  }));
  return groups.sort((a, b) => a.object.localeCompare(b.object));
}

/** Flow Builder deep link for a specific active version (301… id). */
export function flowBuilderUrl(origin: string, activeVersionId: string): string {
  return `${origin}/builder_platform_interaction/flowBuilder.app?flowId=${encodeURIComponent(activeVersionId)}`;
}

export async function queryTriggeredFlows(api: SalesforceApiClient): Promise<TriggeredFlowRow[]> {
  const inClause = RECORD_TRIGGER_TYPES.map((t) => `'${t}'`).join(', ');
  const soql =
    'SELECT ApiName, NamespacePrefix, Label, TriggerType, RecordTriggerType, TriggerOrder, ' +
    'TriggerObjectOrEvent.QualifiedApiName, TriggerObjectOrEventLabel, ActiveVersionId, ProcessType, Description ' +
    'FROM FlowDefinitionView ' +
    `WHERE IsActive = true AND TriggerType IN (${inClause}) ` +
    'ORDER BY TriggerObjectOrEventLabel NULLS LAST, Label';
  return (await api.query<TriggeredFlowRow>(soql)).records;
}

/** The view's own TriggerOrder. Salesforce documents none for before-delete flows. */
function listedOrder(flow: TriggeredFlow): string {
  if (flow.timing !== 'BeforeSave' && flow.timing !== 'AfterSave') return '';
  return describeFlowOrder({
    triggerOrder: flow.triggerOrder,
    orderIssue: flow.orderReadable ? null : 'unreadable',
  });
}

function renderGroups(doc: Document, results: HTMLElement, groups: ObjectGroup[], origin: string): void {
  for (const group of groups) {
    const section = doc.createElement('div');
    section.style.cssText = 'margin-bottom: 16px;';

    const header = doc.createElement('div');
    header.style.cssText =
      'font-weight: 700; font-size: 13px; padding: 6px 0; border-bottom: 2px solid var(--sfdt-color-border); margin-bottom: 8px;';
    header.textContent = `${group.object} · ${group.flows.length} flow${group.flows.length === 1 ? '' : 's'}`;
    section.appendChild(header);

    for (const flow of group.flows) {
      const row = doc.createElement('div');
      row.style.cssText =
        'border: 1px solid var(--sfdt-color-border); border-radius: 4px; padding: 8px 10px; margin-bottom: 6px; display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap;';

      const badge = doc.createElement('span');
      badge.style.cssText = `flex: 0 0 auto; font-size: 10px; font-weight: 700; color: var(--sfdt-color-on-accent); background: ${TIMING_COLOUR[flow.timing]}; border-radius: 3px; padding: 2px 6px;`;
      badge.textContent = flow.timingLabel;

      const name = doc.createElement('span');
      name.className = 'sfdt-subhead';
      name.textContent = flow.label;

      const meta = doc.createElement('span');
      meta.className = 'sfdt-muted';
      meta.textContent = [flow.event, listedOrder(flow), flow.processType].filter(Boolean).join(' · ');

      row.append(badge, name, meta);

      if (flow.activeVersionId) {
        const link = doc.createElement('a');
        link.href = flowBuilderUrl(origin, flow.activeVersionId);
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = 'Open in Builder ↗';
        link.style.cssText = 'margin-left: auto; font-size: 11px; color: var(--sfdt-color-brand-text); text-decoration: none;';
        row.appendChild(link);
      }

      if (flow.description) {
        const desc = doc.createElement('div');
        desc.style.cssText = 'flex: 1 0 100%; color: var(--sfdt-color-text); font-size: 11px; margin-top: 2px;';
        desc.textContent = flow.description;
        row.appendChild(desc);
      }

      section.appendChild(row);
    }
    results.appendChild(section);
  }
}

interface FlowDefinitionRecord {
  DeveloperName: string;
  NamespacePrefix?: string | null;
  ActiveVersionId: string | null;
  LatestVersion?: { VersionNumber: number | null } | null;
}

interface FlowVersionRecord {
  Id: string;
  MasterLabel?: string;
  Metadata?: RawFlowMetadata;
}

export interface ConflictFlowExtra {
  /** What the rollback handler looks the flow up by; the API name without a namespace. */
  developerName: string;
  // FlowDefinition.LatestVersion.VersionNumber — what an Activate button
  // should set Metadata.activeVersionNumber to. Null when the org did not
  // return it.
  latestVersionNumber: number | null;
  // Snapshot of whether the flow is currently active. The panel flips
  // this in-place after a successful bridge round-trip so the user sees
  // the new state without re-running the scan.
  active: boolean;
}

export interface ConflictScan {
  groups: OrderedFlowConflictGroup[];
  extras: Record<string, ConflictFlowExtra>;
  /** Flows that could not be compared at all, so a group may be missing one. */
  unplaced: string[];
}

/** The 15-character form, which is the same for both spellings of a record id. */
const shortId = (id: string | null | undefined): string => (id ?? '').slice(0, 15);

export async function scanConflicts(
  api: SalesforceApiClient,
  rows: readonly TriggeredFlowRow[],
): Promise<ConflictScan> {
  const shared = flowsSharingATrigger(rows);
  if (shared.length === 0) return { groups: [], extras: {}, unplaced: [] };

  const defs = await api.toolingQuery<FlowDefinitionRecord>(
    'SELECT Id, DeveloperName, NamespacePrefix, ActiveVersionId, LatestVersion.VersionNumber ' +
      'FROM FlowDefinition WHERE ActiveVersionId != null ORDER BY DeveloperName ASC',
  );
  const defOfVersion = new Map(defs.records.map((d) => [shortId(d.ActiveVersionId), d]));
  const defOfName = new Map(defs.records.map((d) => [flowApiName(d.DeveloperName, d.NamespacePrefix), d]));

  const read: FlowConflictCandidate[] = [];
  const unread: Array<{ flowId: string; activeVersionId: string | null }> = [];
  const extras: ConflictScan['extras'] = {};

  // Modest concurrency — the scan is mostly waiting on Tooling API round-trips.
  const queue = [...shared];
  await Promise.all(
    Array.from({ length: Math.min(5, queue.length) }, async () => {
      for (let row = queue.shift(); row; row = queue.shift()) {
        const flowId = flowApiName(row.ApiName, row.NamespacePrefix);
        const def = defOfVersion.get(shortId(row.ActiveVersionId)) ?? defOfName.get(flowId);
        const activeVersionId = row.ActiveVersionId ?? def?.ActiveVersionId ?? null;
        extras[flowId] = {
          developerName: def?.DeveloperName ?? flowId,
          latestVersionNumber: def?.LatestVersion?.VersionNumber ?? null,
          active: true, // Only active flows were queried.
        };
        let record: FlowVersionRecord | undefined;
        try {
          if (activeVersionId) {
            const result = await api.toolingQuery<FlowVersionRecord>(
              `SELECT Id, MasterLabel, Metadata FROM Flow WHERE Id = '${escapeSoql(activeVersionId)}'`,
            );
            record = result.records[0];
          }
        } catch {
          // The flow is placed from its FlowDefinitionView row below.
        }
        if (record?.Metadata) {
          read.push({
            flowId,
            label: record.MasterLabel ?? row.Label ?? flowId,
            metadata: record.Metadata,
          });
        } else {
          unread.push({ flowId, activeVersionId });
        }
      }
    }),
  );
  const { candidates, unplaced } = placeUnreadFlows(unread, rows);
  return { groups: detectTriggerConflicts([...read, ...candidates]), extras, unplaced };
}

export interface ConflictActions {
  // Returns a structured response — { ok: true } on success, { ok: false,
  // error } on failure. The row uses ok to decide whether to flip its
  // state to "active=false" / "active=true" in-place.
  onActivate?(flowApiName: string, toVersion: number): Promise<{ ok: boolean; error?: string }>;
  onDeactivate?(flowApiName: string): Promise<{ ok: boolean; error?: string }>;
}

function renderConflicts(
  doc: Document,
  results: HTMLElement,
  scan: ConflictScan,
  actions: ConflictActions = {},
): void {
  const line = (text: string, ...classes: string[]): HTMLDivElement => {
    const el = doc.createElement('div');
    el.classList.add(...classes);
    el.textContent = text;
    return el;
  };

  if (scan.groups.length === 0) {
    results.appendChild(
      line(
        scan.unplaced.length > 0
          ? 'Among the flows that could be read, none share the same object, timing and event.'
          : 'No record-triggered flows in this org share the same object, timing and event.',
        'sfdt-muted',
      ),
    );
  } else {
    results.appendChild(
      line(
        'These record-triggered flows run on the same object, timing and event. Deactivate silences a flow without deleting it; Activate restores the latest version. Both need `sfdt ui`.',
        'sfdt-muted',
      ),
    );
  }
  if (scan.unplaced.length > 0) {
    const missing = line(
      `Could not be compared, so a group may be missing one: ${scan.unplaced.join(', ')}`,
      'sfdt-below',
    );
    setTone(missing, 'bad');
    results.appendChild(missing);
  }

  for (const group of scan.groups) {
    const box = doc.createElement('div');
    box.classList.add('sfdt-panel', 'sfdt-below');
    box.appendChild(
      line(`${group.objectApiName} · ${group.triggerTiming} · ${group.triggerEvent}`, 'sfdt-subhead'),
    );
    const order = line(describeGroupOrder(group));
    setTone(order, group.flagged ? 'bad' : 'muted');
    box.appendChild(order);
    for (const flow of group.flows) {
      box.appendChild(buildFlowRow(doc, flow, scan.extras[flow.flowId], actions));
    }
    results.appendChild(box);
  }
}

function buildFlowRow(
  doc: Document,
  flow: OrderedConflictFlow,
  extra: ConflictFlowExtra | undefined,
  actions: ConflictActions,
): HTMLDivElement {
  const row = doc.createElement('div');
  row.style.cssText =
    'display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 0; border-top: 1px solid var(--sfdt-color-bg);';

  const left = doc.createElement('div');
  left.style.cssText = 'min-width: 0; flex: 1;';
  const labelLine = doc.createElement('div');
  labelLine.style.cssText = 'font-size: 13px;';
  const labelSpan = doc.createElement('span');
  labelSpan.textContent = flow.label;
  labelSpan.classList.add('sfdt-strong');
  const stateBadge = doc.createElement('span');
  stateBadge.style.cssText =
    'margin-left: 8px; padding: 1px 6px; border-radius: 8px; font-size: 11px;';
  setBadgeState(stateBadge, extra?.active ?? true);
  labelLine.appendChild(labelSpan);
  labelLine.appendChild(stateBadge);
  const criteria = doc.createElement('div');
  criteria.classList.add('sfdt-faint');
  criteria.textContent = [
    flow.apiName,
    describeFlowOrder(flow),
    flow.entryCriteriaSummary ?? (flow.entryCriteriaRead ? 'no entry criteria' : 'entry criteria not read'),
  ].join(' · ');
  left.appendChild(labelLine);
  left.appendChild(criteria);
  row.appendChild(left);

  const right = doc.createElement('div');
  right.classList.add('sfdt-row', 'sfdt-tight');
  const statusSpan = doc.createElement('span');
  statusSpan.style.cssText = 'font-size: 11px; color: var(--sfdt-color-text-icon); min-width: 18px;';
  right.appendChild(statusSpan);

  const activateBtn = button({ label: 'Activate', iconName: 'check', small: true, doc });
  const deactivateBtn = button({ label: 'Deactivate', iconName: 'close', small: true, doc });

  const bridgeName = extra?.developerName ?? flow.flowId;
  const latest = extra?.latestVersionNumber ?? null;
  // setLabel, not textContent: the latter wipes the button's glyph along with
  // its text (lib/ui-controls.ts).
  if (latest) setLabel(activateBtn, `Activate v${latest}`);
  setTone(deactivateBtn, 'bad');

  const refresh = () => {
    const active = extra?.active ?? true;
    setBadgeState(stateBadge, active);
    activateBtn.disabled = active || !actions.onActivate || latest === null;
    deactivateBtn.disabled = !active || !actions.onDeactivate;
    activateBtn.style.opacity = activateBtn.disabled ? '0.5' : '1';
    deactivateBtn.style.opacity = deactivateBtn.disabled ? '0.5' : '1';
    // '.sfdt-btn[disabled]' already sets the cursor — declaring it per-state
    // here just meant two places could disagree.
  };
  refresh();

  const setPending = (label: string) => {
    statusSpan.textContent = label;
    setTone(statusSpan, 'muted');
    activateBtn.disabled = true;
    deactivateBtn.disabled = true;
  };
  const setError = (msg: string) => {
    // "Failed", not a state word: a refused or failed Deactivate leaves the
    // flow active, and this label sits beside the Active / Inactive badge.
    statusSpan.textContent = 'Failed';
    setTone(statusSpan, 'bad');
    statusSpan.title = msg;
    refresh();
  };
  const setOk = () => {
    statusSpan.textContent = 'Active';
    setTone(statusSpan, 'ok');
    statusSpan.title = '';
    refresh();
  };

  if (actions.onActivate && latest !== null) {
    activateBtn.addEventListener('click', async () => {
      if (!actions.onActivate) return;
      setPending('…');
      const result = await actions.onActivate(bridgeName, latest);
      if (result.ok) {
        if (extra) extra.active = true;
        setOk();
      } else {
        setError(result.error ?? 'failed');
      }
    });
  }
  if (actions.onDeactivate) {
    // Re-entrancy guard for the time the dialog is open. Not `disabled`: the
    // dialog returns focus to this button when it closes, and a disabled
    // button cannot take it (ui/confirm-dialog.ts, caller contract).
    let asking = false;
    deactivateBtn.addEventListener('click', async () => {
      if (!actions.onDeactivate || asking) return;
      asking = true;
      let confirmed = false;
      try {
        confirmed = await confirmDialog({
          title: 'Deactivate this flow?',
          message:
            `"${flow.label}" stops running for everyone in this org as soon as it is deactivated. ` +
            'Records saved after that are not processed by it. You can activate it again from this list.',
          details: [`Flow: ${flow.flowId}`],
          confirmLabel: 'Deactivate',
          confirmIcon: 'close',
          doc,
        });
      } finally {
        asking = false;
      }
      if (!confirmed) return;
      setPending('…');
      const result = await actions.onDeactivate(bridgeName);
      if (result.ok) {
        if (extra) extra.active = false;
        setOk();
      } else {
        setError(result.error ?? 'failed');
      }
    });
  }

  right.appendChild(activateBtn);
  right.appendChild(deactivateBtn);
  row.appendChild(right);
  return row;
}

function setBadgeState(badge: HTMLSpanElement, active: boolean): void {
  if (active) {
    badge.textContent = 'Active';
    badge.classList.add('sfdt-fill-ok');
    setTone(badge, 'ok');
  } else {
    badge.textContent = 'Inactive';
    setTone(badge, 'muted');
  }
}

function describeBridgeError(response: SfdtResponse): string {
  if (response.ok) return 'OK';
  const code = response.code ?? 'BRIDGE_OFFLINE';
  switch (code) {
    case 'BRIDGE_UNAUTHORIZED':
      return 'Bridge bearer token is missing or invalid — open extension settings to pair with sfdt.';
    case 'BRIDGE_FORBIDDEN':
      return 'sfdt bridge rejected this origin.';
    case 'NOT_IMPLEMENTED':
      return 'Bridge does not support this action yet.';
    case 'BRIDGE_OFFLINE':
      // A bridge on another major protocol version did answer; say that.
      if (/protocol negotiation failed/i.test(response.error)) return response.error;
      // These requests go to `sfdt ui` on localhost only (lib/sfdt-bridge.ts):
      // the native messaging host does not run them, so it is not advice here.
      return 'sfdt is not running. Start `sfdt ui` in your Salesforce project and try again.';
    case 'NOT_FOUND':
      return response.error;
    case 'ORG_MISMATCH':
    case 'ORG_UNVERIFIED':
      // The org open in this tab is not (or could not be shown to be) the org
      // sfdt would change. The message names both; nothing was changed.
      return response.error;
    default:
      return response.error;
  }
}

async function setActiveVersion(
  doc: Document,
  send: (flowApiName: string, toVersion: number) => Promise<SfdtResponse>,
  flowApiName: string,
  toVersion: number,
): Promise<{ ok: boolean; error?: string }> {
  const response = await send(flowApiName, toVersion);
  if (response.ok) {
    showToast(toVersion === 0 ? `Deactivated "${flowApiName}"` : `Activated v${toVersion} of "${flowApiName}"`, {
      kind: 'success',
      doc,
    });
    return { ok: true };
  }
  const error = describeBridgeError(response);
  showToast(`${toVersion === 0 ? 'Deactivate' : 'Activate'} failed: ${error}`, { kind: 'error', doc });
  return { ok: false, error };
}

export interface TriggerConflictsFeatureOptions {
  doc?: Document;
  win?: Window;
  api?: SalesforceApiClient;
  /** Injected in tests; defaults to the bridge the user's settings point at. */
  bridgeFactory?: OrgBoundBridgeFactory;
}

type PanelView = 'list' | 'conflicts';

export function createTriggerConflictsFeature(
  options: TriggerConflictsFeatureOptions = {},
): Feature {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const api = options.api ?? getSalesforceApi();
  // Activate / deactivate in the org this tab is signed in to, and only there.
  const sendToBrowserOrg = (flowApiName: string, toVersion: number): Promise<SfdtResponse> =>
    callForBrowserOrg(
      { kind: 'rollback', flowApiName, toVersion },
      { api, bridgeFactory: options.bridgeFactory },
    );

  let view: ViewHandle | null = null;

  async function open(): Promise<void> {
    view?.close();

    const body = doc.createElement('div');
    body.className = 'sfdt-view-body';
    const bar = toolbar(doc);
    const toggle = doc.createElement('div');
    toggle.className = 'sfdt-segment';
    const tab = (label: string, target: PanelView): HTMLButtonElement => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        active = target;
        void render();
      });
      toggle.appendChild(btn);
      return btn;
    };
    const tabs = {
      list: tab('All triggered flows', 'list'),
      conflicts: tab('Conflicts', 'conflicts'),
    };
    const status = doc.createElement('span');
    status.className = 'sfdt-muted';
    const refreshBtn = button({ label: 'Refresh', iconName: 'refresh', small: true, doc });
    refreshBtn.classList.add('sfdt-toolbar-end');
    bar.append(toggle, status, refreshBtn);
    const main = doc.createElement('div');
    main.className = 'sfdt-view-main';
    const results = doc.createElement('div');
    main.appendChild(results);
    body.append(bar, main);

    let active: PanelView = 'list';
    let rows = queryTriggeredFlows(api);
    let scan: Promise<ConflictScan> | null = null;
    let latestRender = 0;

    // Reads what the active view needs, once per Refresh, and draws it. Only the
    // newest call may draw: the user can switch views while a scan is running.
    async function render(): Promise<void> {
      const id = ++latestRender;
      const shown = active;
      tabs.list.setAttribute('aria-pressed', String(shown === 'list'));
      tabs.conflicts.setAttribute('aria-pressed', String(shown === 'conflicts'));
      results.replaceChildren();
      status.textContent = 'Loading…';
      try {
        const flows = await rows;
        if (id !== latestRender) return;
        if (shown === 'list') {
          const groups = shapeTriggeredFlows(flows);
          status.textContent = `${count(flows.length, 'flow')} · ${count(groups.length, 'object')}`;
          if (flows.length === 0) {
            const empty = doc.createElement('div');
            empty.classList.add('sfdt-prose', 'sfdt-muted');
            empty.textContent = 'No active record-triggered flows in this org.';
            results.appendChild(empty);
          }
          renderGroups(doc, results, groups, win.location.origin);
          return;
        }
        status.textContent = 'Reading the flows that share a trigger…';
        scan ??= scanConflicts(api, flows);
        const found = await scan;
        if (id !== latestRender) return;
        const flagged = found.groups.filter((g) => g.flagged).length;
        status.textContent = `${count(found.groups.length, 'group')} · ${flagged} with trigger order not fully set or known`;
        renderConflicts(doc, results, found, {
          onActivate: (name, toVersion) => setActiveVersion(doc, sendToBrowserOrg, name, toVersion),
          onDeactivate: (name) => setActiveVersion(doc, sendToBrowserOrg, name, 0),
        });
      } catch (err) {
        if (id !== latestRender) return;
        results.appendChild(renderSfError(err, { doc }));
        status.textContent = 'Failed';
      }
    }

    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      rows = queryTriggeredFlows(api);
      scan = null;
      await render();
      refreshBtn.disabled = false;
    });

    view = presentView({
      title: 'Trigger Conflicts',
      iconName: 'bolt',
      body,
      doc,
      width: '820px',
      onClose: () => { view = null; },
    });
    await render();
  }

  return {
    manifest: {
      id: 'trigger-conflicts',
      name: 'Trigger Conflicts',
      contexts: [CONTEXTS.SETUP_FLOWS, CONTEXTS.FLOW_TRIGGER_EXPLORER, CONTEXTS.SETUP_OTHER],
    },
    onActivate: open,
  };
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

export function _triggerConflictsTestApi() {
  return { renderConflicts, describeBridgeError };
}
