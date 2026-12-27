import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { conflictCandidateFromFlowView, detectTriggerConflicts } from '@sfdt/flow-core';
import FlowsPage from './Flows.jsx';

vi.mock('../api.js', () => ({
  api: {
    orgs: vi.fn(),
    flowScan: vi.fn(),
    flowConflicts: vi.fn(),
    flowGraph: vi.fn(),
  },
}));

import { api } from '../api.js';

const flow = (flowId, triggerOrder) => ({
  flowId,
  label: `${flowId} label`,
  metadata: {
    processType: 'AutoLaunchedFlow',
    triggerOrder,
    start: { object: 'Account', triggerType: 'RecordAfterSave', recordTriggerType: 'Create' },
  },
});

const report = (groups, extra = {}) => ({
  totalGroups: groups.length,
  flaggedGroups: groups.filter((g) => g.flagged).length,
  totalFlowsInConflicts: groups.reduce((n, g) => n + g.flows.length, 0),
  groups,
  unplacedFlows: [],
  errors: [],
  ...extra,
});

async function openConflicts(data) {
  api.flowConflicts.mockResolvedValue(data);
  render(<FlowsPage />);
  await userEvent.setup().click(screen.getByRole('button', { name: /conflict/i }));
}

describe('Flows page: trigger conflicts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.orgs.mockResolvedValue({ orgs: [{ alias: 'dev' }] });
    api.flowScan.mockRejectedValue(new Error('none'));
    api.flowGraph.mockRejectedValue(new Error('none'));
  });

  it('U096: shows each flow in its order and why a group is flagged', async () => {
    await openConflicts(report(detectTriggerConflicts([flow('B', null), flow('A', 10)])));
    expect(await screen.findByText('Trigger order 10')).toBeInTheDocument();
    expect(screen.getByText('No trigger order')).toBeInTheDocument();
    expect(screen.getByText(/No trigger order set: B\./)).toBeInTheDocument();
    expect(screen.queryByText(/Missing Order Flag/)).not.toBeInTheDocument();
  });

  it('U149: a group whose flows all have their own order is not flagged', async () => {
    await openConflicts(report(detectTriggerConflicts([flow('B', 20), flow('A', 10)])));
    expect(await screen.findByText(/Every flow has its own trigger order value/)).toBeInTheDocument();
    expect(screen.getByText('Trigger order not fully set or known').parentElement).toHaveTextContent('0');
  });

  it('U149: a flow whose definition was not read keeps its group from counting as ordered', async () => {
    const row = { ApiName: 'ns__M', Label: 'M', TriggerType: 'RecordAfterSave', RecordTriggerType: 'Create', TriggerOrder: 5 };
    await openConflicts(
      report(detectTriggerConflicts([flow('A', 10), conflictCandidateFromFlowView(row, 'Account')])),
    );
    expect(await screen.findByText(/Definition not read: ns__M\./)).toBeInTheDocument();
    expect(screen.getByText('Trigger order 5, paths not read')).toBeInTheDocument();
    expect(screen.getByText('Trigger order not fully set or known').parentElement).toHaveTextContent('1');
    expect(screen.queryByText(/as listed/)).not.toBeInTheDocument();
    expect(screen.getByText(/Check it in Salesforce's Flow Trigger Explorer\./)).toBeInTheDocument();
  });

  it('U149: an unread before-save flow does not keep its group from counting as ordered', async () => {
    const row = { ApiName: 'ns__M', Label: 'M', TriggerType: 'RecordBeforeSave', RecordTriggerType: 'Create', TriggerOrder: 20 };
    const read = flow('A', 10);
    read.metadata.start.triggerType = 'RecordBeforeSave';
    await openConflicts(report(detectTriggerConflicts([read, conflictCandidateFromFlowView(row, 'Account')])));
    expect(await screen.findByText(/Every flow has its own trigger order value/)).toBeInTheDocument();
    expect(screen.getByText('Trigger order not fully set or known').parentElement).toHaveTextContent('0');
    expect(screen.getByText('entry criteria not read')).toBeInTheDocument();
    expect(screen.queryByText(/Definition not read/)).not.toBeInTheDocument();
  });

  it('U096: names flows that could not be compared instead of saying all is isolated', async () => {
    await openConflicts(report([], { unplacedFlows: ['Managed_Flow'] }));
    expect(await screen.findByText(/Managed_Flow/)).toBeInTheDocument();
    expect(screen.queryByText(/All trigger events are isolated/)).not.toBeInTheDocument();
  });

  it('U096: a saved report without trigger order asks for a new run rather than guessing', async () => {
    const old = {
      objectApiName: 'Account',
      triggerTiming: 'AfterSave',
      triggerEvent: 'Create',
      flows: [{ flowId: 'A', label: 'A', entryCriteriaSummary: null }, { flowId: 'B', label: 'B', entryCriteriaSummary: null }],
    };
    await openConflicts({ totalGroups: 1, totalFlowsInConflicts: 2, groups: [old] });
    expect(await screen.findByText(/run the analysis again/i)).toBeInTheDocument();
    expect(screen.queryByText(/Every flow has its own/)).not.toBeInTheDocument();
  });
});
