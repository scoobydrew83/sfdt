// Salesforce's documented rule for the run order of record-triggered flows, in
// one place. The trigger-conflict detector and the flow map both read it here.
//
// Sources (Salesforce):
//
// - Metadata API Developer Guide, Flow, `triggerOrder`: "The run order of a
//   record-triggered flow, from 1 to 2,000." Available in API version 54.0 and
//   later. `FlowDefinitionView.TriggerOrder` in the Object Reference is the same.
// - Salesforce Help, "Define the Run Order of Record-Triggered Flows for an
//   Object" (https://help.salesforce.com/s/articleView?id=sf.flow_task_trigger_run_order.htm):
//     "Flows with the same trigger (before- or after-save) on the same object
//      with trigger order values from 1 to 1,000 run in ascending order"
//     "Flows without trigger order values run next and in the order of their
//      activation dates."
//     "Flows with trigger order values from 1,001 to 2,000 run next and in
//      ascending order."
//     "Multiple flows with the same trigger order value run in alphabetical
//      order based on the flows' API names."
//     "You can define a trigger order value only for before-save or after-save
//      flows on an object."
//     "You can make an after-save flow run before other after-save flows, but
//      you can't make an after-save flow run before a before-save flow or an
//      Apex trigger, even if the trigger order value is lower."
//     "Ordering record-triggered flows has no direct effect on any associated
//      scheduled or asynchronous paths."
//
// Those pages do not say how flows from a managed package are placed. When the
// org returns such a flow without its definition, its order comes from
// FlowDefinitionView, where null means no value is set.

export const MIN_TRIGGER_ORDER = 1;
/** Values up to this one run before the flows that have no value; higher ones after. */
export const LAST_ORDER_BEFORE_UNSET = 1000;
export const MAX_TRIGGER_ORDER = 2000;

export interface TriggerOrderValue {
  /** The stored value, or null when there is none or it is not an order. */
  triggerOrder: number | null;
  /** False when something other than "no value" or 1 to 2,000 was found. */
  readable: boolean;
}

/** One flow as the ordering rule sees it. */
export interface OrderableFlow {
  /** The flow's API name, which breaks ties. */
  name: string;
  triggerOrder: number | null;
  /** False when the order could not be read, which is not the same as unset. */
  readable?: boolean;
}

/** Read a raw `triggerOrder` value. Absent and null both mean "no value set". */
export function readTriggerOrder(raw: unknown): TriggerOrderValue {
  if (raw === null || raw === undefined) return { triggerOrder: null, readable: true };
  const valid =
    typeof raw === 'number' && Number.isInteger(raw) && raw >= MIN_TRIGGER_ORDER && raw <= MAX_TRIGGER_ORDER;
  return valid ? { triggerOrder: raw as number, readable: true } : { triggerOrder: null, readable: false };
}

function band(flow: OrderableFlow): number {
  if (flow.readable === false) return 3;
  if (flow.triggerOrder === null) return 1;
  return flow.triggerOrder <= LAST_ORDER_BEFORE_UNSET ? 0 : 2;
}

/**
 * Sort comparator for flows of one object and timing, in the documented
 * sequence. Flows without a value run by activation date, which is not read
 * here, so they are listed by name; the listing is no claim about their order.
 * Flows whose order could not be read come last.
 */
export function compareTriggerOrder(a: OrderableFlow, b: OrderableFlow): number {
  return (
    band(a) - band(b) ||
    (a.triggerOrder ?? 0) - (b.triggerOrder ?? 0) ||
    a.name.localeCompare(b.name)
  );
}

/**
 * What keeps each flow from having an order of its own among the others:
 * `unset` (no value), `duplicate` (another flow has the same value),
 * `unreadable`, or null. A flow on its own has nothing to be ordered against.
 */
export function findOrderIssues(
  flows: readonly OrderableFlow[],
): Array<'unset' | 'duplicate' | 'unreadable' | null> {
  if (flows.length < 2) return flows.map(() => null);
  const uses = new Map<number, number>();
  for (const f of flows) {
    if (f.triggerOrder !== null) uses.set(f.triggerOrder, (uses.get(f.triggerOrder) ?? 0) + 1);
  }
  return flows.map((f) => {
    if (f.readable === false) return 'unreadable';
    if (f.triggerOrder === null) return 'unset';
    return uses.get(f.triggerOrder)! > 1 ? 'duplicate' : null;
  });
}
