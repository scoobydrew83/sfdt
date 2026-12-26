# 0025. The run order of record-triggered flows follows the Salesforce documentation

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The trigger conflict check and the flow map both state in which order flows run. Users change flows on the strength of it.

## Decision

`trigger-order.ts` holds the rule, and both features read it there. Its sources are:

- Metadata API Developer Guide, Flow, `triggerOrder`: a value from 1 to 2,000, available from API version 54.0.
  `FlowDefinitionView.TriggerOrder` is the same value.
- Salesforce Help, "Define the Run Order of Record-Triggered Flows for an Object"
  (https://help.salesforce.com/s/articleView?id=sf.flow_task_trigger_run_order.htm).

The rule for flows with the same object and trigger:

1. Values from 1 to 1,000 run first, in ascending order.
2. Flows without a value run next, in the order of their activation dates.
3. Values from 1,001 to 2,000 run last, in ascending order.
4. Flows with the same value run in the alphabetical order of their API names.

A value can be set only for before-save and after-save flows. It does not move an after-save flow before a before-save flow or an
Apex trigger. It has no direct effect on scheduled or asynchronous paths.

The pages do not say where flows of a managed package run. When the org returns such a flow without its definition, the order
comes from `FlowDefinitionView`, where null means that no value is set.

A conflict group lists the entry criteria of each flow. Two flows with different criteria can be correct together, so the user
judges.

## Consequences

- A change in the Salesforce rule is made in one file.
- The texts never call an order guaranteed.

## Governs

- `packages/flow-core/src/trigger-order.ts`
- `packages/flow-core/src/trigger-conflicts.ts`
- `packages/flow-core/src/flow-map.ts`
