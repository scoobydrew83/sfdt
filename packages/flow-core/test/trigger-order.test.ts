import { describe, it, expect } from 'vitest';
import { compareTriggerOrder, findOrderIssues, readTriggerOrder } from '../src/trigger-order.js';

describe('flow-core/trigger-order', () => {
  it('U096: sorts 1 to 1,000, then flows without a value, then 1,001 to 2,000, then unreadable ones', () => {
    const names = [
      { name: 'z', triggerOrder: null, readable: false },
      { name: 'b', triggerOrder: null },
      { name: 'a', triggerOrder: null },
      { name: 'n', triggerOrder: 1001 },
      { name: 'm2', triggerOrder: 1 },
      { name: 'm1', triggerOrder: 1 },
    ];
    expect(names.sort(compareTriggerOrder).map((n) => n.name)).toEqual(['m1', 'm2', 'a', 'b', 'n', 'z']);
  });

  it('U096: tells an absent value from one that cannot be an order', () => {
    expect(readTriggerOrder(null)).toEqual({ triggerOrder: null, readable: true });
    expect(readTriggerOrder(undefined)).toEqual({ triggerOrder: null, readable: true });
    expect(readTriggerOrder(2000)).toEqual({ triggerOrder: 2000, readable: true });
    for (const bad of [0, 2001, 1.5, 'soon', NaN]) {
      expect(readTriggerOrder(bad)).toEqual({ triggerOrder: null, readable: false });
    }
  });

  it('U149: a flow alone has no order issue; two sharing a value do', () => {
    expect(findOrderIssues([{ name: 'a', triggerOrder: null }])).toEqual([null]);
    expect(
      findOrderIssues([
        { name: 'a', triggerOrder: 5 },
        { name: 'b', triggerOrder: 5 },
        { name: 'c', triggerOrder: 6 },
        { name: 'd', triggerOrder: null },
        { name: 'e', triggerOrder: null, readable: false },
      ]),
    ).toEqual(['duplicate', 'duplicate', null, 'unset', 'unreadable']);
  });
});
