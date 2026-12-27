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
