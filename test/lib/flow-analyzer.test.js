import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock execa and flow quality
vi.mock('execa', () => ({
  execa: vi.fn(),
}));

vi.mock('../../src/lib/flow-quality.js', () => ({
  runFlowQuality: vi.fn().mockReturnValue({
    meta: { flowType: 'AutoLaunched', apiVersion: '62.0', status: 'Active' },
    summary: { overallScore: 95, rating: 'Excellent', severityCounts: {}, categoryCounts: {} },
    issueFamilies: [],
  }),
}));

import { execa } from 'execa';
import {
  listFlowDefinitions,
  fetchActiveVersion,
  runFlowScan,
  runFlowConflicts,
  runFlowGraph,
} from '../../src/lib/flow-analyzer.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Flow Analyzer', () => {
  const org = 'dev-org';

  describe('listFlowDefinitions', () => {
    it('executes the tooling query for active flow definitions', async () => {
      execa.mockResolvedValue({
        stdout: JSON.stringify({
          result: {
            records: [
              { Id: 'def-1', DeveloperName: 'Flow_A', ActiveVersionId: 'ver-1' },
            ],
          },
        }),
      });

      const records = await listFlowDefinitions(org);

      expect(execa).toHaveBeenCalledWith(
        'sf',
        expect.arrayContaining(['data', 'query', '--use-tooling-api', '--query']),
      );
      expect(records).toHaveLength(1);
      expect(records[0].DeveloperName).toBe('Flow_A');
    });

    it('throws error on invalid org alias to prevent shell injection', async () => {
      await expect(listFlowDefinitions('; evil-command')).rejects.toThrow('Invalid org alias');
    });
  });

  describe('fetchActiveVersion', () => {
    it('queries details for the specific flow version id', async () => {
      execa.mockResolvedValue({
        stdout: JSON.stringify({
          result: {
            records: [
              { Id: 'ver-1', MasterLabel: 'Flow A', Metadata: { label: 'Flow A' } },
            ],
          },
        }),
      });

      const record = await fetchActiveVersion(org, 'ver-1');

      expect(record.Id).toBe('ver-1');
      expect(record.MasterLabel).toBe('Flow A');
    });
  });

  describe('runFlowScan', () => {
    it('fetches active versions in parallel and compiles reports', async () => {
      // 1. Mock listFlowDefinitions response
      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [{ Id: 'def-1', DeveloperName: 'Flow_A', ActiveVersionId: 'ver-1' }],
          },
        }),
      });

      // 2. Mock fetchActiveVersion response
      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [{ Id: 'ver-1', MasterLabel: 'Flow A', Metadata: { label: 'Flow A' } }],
          },
        }),
      });

      const scan = await runFlowScan(org, '62.0');

      expect(scan.totalFlows).toBe(1);
      expect(scan.reports[0].developerName).toBe('Flow_A');
      expect(scan.reports[0].overallScore).toBe(95);
    });

    it('handles query or fetch errors by adding them to errors list', async () => {
      // 1. Mock listFlowDefinitions response
      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [{ Id: 'def-1', DeveloperName: 'Flow_Bad', ActiveVersionId: 'ver-bad' }],
          },
        }),
      });

      // 2. Mock fetchActiveVersion response to throw error
      execa.mockRejectedValueOnce(new Error('Tooling API query failed'));

      const scan = await runFlowScan(org, '62.0');

      expect(scan.totalFlows).toBe(0);
      expect(scan.totalErrors).toBe(1);
      expect(scan.errors[0].developerName).toBe('Flow_Bad');
      expect(scan.errors[0].message).toContain('Tooling API query failed');
    });

    it('U098: lists a flow whose active version comes back without metadata as an error, not nothing', async () => {
      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [
              { Id: 'def-1', DeveloperName: 'Flow_A', ActiveVersionId: 'ver-1' },
              { Id: 'def-2', DeveloperName: 'Flow_No_Meta', ActiveVersionId: 'ver-2' },
            ],
          },
        }),
      });
      execa.mockImplementation(async (_cmd, args) => {
        const soql = args[args.indexOf('--query') + 1];
        const records = soql.includes("'ver-1'")
          ? [{ Id: 'ver-1', MasterLabel: 'Flow A', Metadata: { label: 'Flow A' } }]
          : soql.includes("'ver-2'")
            ? [{ Id: 'ver-2', MasterLabel: 'Flow no meta', Metadata: null }]
            : [];
        return { stdout: JSON.stringify({ result: { records } }) };
      });

      const scan = await runFlowScan(org, '62.0');
      execa.mockReset();

      expect(scan.reports.map((r) => r.developerName)).toEqual(['Flow_A']);
      expect(scan.totalErrors).toBe(1);
      expect(scan.errors[0]).toMatchObject({
        flowDefinitionId: 'def-2',
        developerName: 'Flow_No_Meta',
        message: expect.stringMatching(/without metadata/),
      });
    });

    it('U098: lists a flow whose active version is not returned at all as an error', async () => {
      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: { records: [{ Id: 'def-3', DeveloperName: 'Flow_Gone', ActiveVersionId: 'ver-3' }] },
        }),
      });
      execa.mockResolvedValueOnce({ stdout: JSON.stringify({ result: { records: [] } }) });

      const scan = await runFlowScan(org, '62.0');

      expect(scan.totalFlows).toBe(0);
      expect(scan.errors).toEqual([
        expect.objectContaining({ developerName: 'Flow_Gone', message: expect.stringMatching(/not returned|without metadata/) }),
      ]);
    });
  });

  describe('runFlowConflicts', () => {
    it('calculates trigger overlaps correctly', async () => {
      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [
              { Id: 'def-1', DeveloperName: 'Flow_A', ActiveVersionId: 'ver-1' },
              { Id: 'def-2', DeveloperName: 'Flow_B', ActiveVersionId: 'ver-2' },
            ],
          },
        }),
      });

      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [{
              Id: 'ver-1',
              MasterLabel: 'Flow A',
              Metadata: {
                start: {
                  object: 'Account',
                  triggerType: 'RecordAfterSave',
                  recordTriggerType: 'CreateAndUpdate',
                },
              },
            }],
          },
        }),
      });

      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [{
              Id: 'ver-2',
              MasterLabel: 'Flow B',
              Metadata: {
                start: {
                  object: 'Account',
                  triggerType: 'RecordAfterSave',
                  recordTriggerType: 'Create',
                },
              },
            }],
          },
        }),
      });

      const result = await runFlowConflicts(org);

      expect(result.totalGroups).toBe(1);
      expect(result.groups[0].objectApiName).toBe('Account');
      expect(result.groups[0].flows).toHaveLength(2);
    });
  });

  describe('runFlowConflicts: trigger order', () => {
    const definitions = [
      { Id: '300A', DeveloperName: 'Flow_A', ActiveVersionId: '301A' },
      { Id: '300B', DeveloperName: 'Flow_B', ActiveVersionId: '301B' },
    ];
    const version = (id, label, triggerOrder) => ({
      Id: id,
      MasterLabel: label,
      Metadata: {
        processType: 'AutoLaunchedFlow',
        triggerOrder,
        start: {
          object: 'Account',
          triggerType: 'RecordAfterSave',
          recordTriggerType: 'Create',
          connector: { targetReference: 'Step' },
          filters: [],
          scheduledPaths: [],
        },
      },
    });

    /** Answers by query text, as `sf data query --json` does. */
    function answer({ versions, view, defs = definitions }) {
      execa.mockImplementation(async (_cmd, args) => {
        const soql = args[args.indexOf('--query') + 1];
        const records = (rows) => ({ stdout: JSON.stringify({ result: { records: rows } }) });
        if (soql.includes('FROM FlowDefinitionView')) {
          if (view instanceof Error) throw view;
          return records(view ?? []);
        }
        if (soql.includes('FROM FlowDefinition ')) return records(defs);
        const id = /WHERE Id = '([^']+)'/.exec(soql)[1];
        if (versions[id] instanceof Error) throw versions[id];
        return records(versions[id] ? [versions[id]] : []);
      });
    }
    const viewRow = (ApiName, ActiveVersionId, object, TriggerOrder, TriggerObjectOrEventLabel = 'Konto') => ({
      ApiName,
      Label: ApiName,
      TriggerType: 'RecordAfterSave',
      RecordTriggerType: 'Create',
      TriggerObjectOrEventLabel,
      TriggerObjectOrEvent: object && { QualifiedApiName: object },
      ActiveVersionId,
      TriggerOrder,
    });
    const viewQueries = () =>
      execa.mock.calls.filter(([, args]) => args.some((a) => String(a).includes('FROM FlowDefinitionView')));

    it('U149: does not flag a group whose flows all have their own trigger order', async () => {
      answer({ versions: { '301A': version('301A', 'Flow A', 20), '301B': version('301B', 'Flow B', 10) } });
      const result = await runFlowConflicts(org);
      expect(result).toMatchObject({ totalGroups: 1, flaggedGroups: 0, errors: [], unplacedFlows: [] });
      expect(result.groups[0].flows.map((f) => [f.flowId, f.triggerOrder])).toEqual([
        ['Flow_B', 10],
        ['Flow_A', 20],
      ]);
      expect(viewQueries()).toHaveLength(0);
    });

    it('U096: flags a group with a flow that has no trigger order', async () => {
      answer({ versions: { '301A': version('301A', 'Flow A', null), '301B': version('301B', 'Flow B', 10) } });
      const result = await runFlowConflicts(org);
      expect(result.flaggedGroups).toBe(1);
      expect(result.groups[0].flows.map((f) => f.orderIssue)).toEqual([null, 'unset']);
    });

    it('U096: a flow the org returns without its definition is placed from one FlowDefinitionView query', async () => {
      answer({
        defs: [definitions[0], { ...definitions[1], NamespacePrefix: 'ns' }],
        versions: { '301A': version('301A', 'Flow A', 20), '301B': { Id: '301B', MasterLabel: 'Flow B', Metadata: null } },
        view: [viewRow('Flow_A', '301A', 'Account', 20), viewRow('ns__Flow_B', '301B', 'Account', 5)],
      });
      const result = await runFlowConflicts(org);
      expect(viewQueries()).toHaveLength(1);
      expect(viewQueries()[0][1]).not.toContain('--use-tooling-api');
      expect(viewQueries()[0][1].join(' ')).toContain('TriggerObjectOrEvent.QualifiedApiName');
      expect(result).toMatchObject({ totalGroups: 1, unplacedFlows: [] });
      expect(result.groups[0].objectApiName).toBe('Account');
      expect(result.groups[0].flows[0]).toMatchObject({ flowId: 'ns__Flow_B', triggerOrder: 5, entryCriteriaRead: false });
      expect(result.errors).toEqual([
        {
          flowDefinitionId: '300B',
          developerName: 'Flow_B',
          apiName: 'ns__Flow_B',
          message: 'The active version came back without metadata',
        },
      ]);
      // Its paths were not read, so the group does not count as fully ordered.
      expect(result.flaggedGroups).toBe(1);
      expect(result.groups[0].flows[0]).toMatchObject({ orderIssue: 'pathsUnread', scheduledPaths: null });
    });

    it('U149: an unread before-save flow is flagged for its order only, never for its paths', async () => {
      const readFlow = version('301A', 'Flow A', 10);
      readFlow.Metadata.start.triggerType = 'RecordBeforeSave';
      const beforeSave = (name, id, order) => ({ ...viewRow(name, id, 'Account', order), TriggerType: 'RecordBeforeSave' });
      for (const [order, issues] of [[20, [null, null]], [null, [null, 'unset']], [10, ['duplicate', 'duplicate']]]) {
        answer({
          defs: [definitions[0], { ...definitions[1], NamespacePrefix: 'ns' }],
          versions: { '301A': readFlow, '301B': { Id: '301B', MasterLabel: 'Flow B', Metadata: null } },
          view: [beforeSave('Flow_A', '301A', 10), beforeSave('ns__Flow_B', '301B', order)],
        });
        const result = await runFlowConflicts(org);
        expect(result.flaggedGroups).toBe(order === 20 ? 0 : 1);
        expect(result.groups[0].flows.map((f) => f.orderIssue)).toEqual(issues);
        expect(result.groups[0].flows[1]).toMatchObject({
          flowId: 'ns__Flow_B',
          entryCriteriaRead: false,
          scheduledPaths: 0,
        });
      }
    });

    it('U149: two objects with one label give the same answer whatever order the reads finish in', async () => {
      const names = ['A', 'B', 'C', 'M'];
      const objects = { A: 'ns__Invoice__c', B: 'ns__Invoice__c', C: 'Invoice__c', M: 'ns__Invoice__c' };
      const orders = { A: 10, B: 20, C: 5, M: null };
      const versions = Object.fromEntries(
        names.map((n) => {
          const v = version(`301${n}`, `Flow ${n}`, orders[n]);
          v.Metadata.start.object = objects[n];
          return [`301${n}`, n === 'M' ? { ...v, Metadata: null } : v];
        }),
      );
      for (const readOrder of [['A', 'B', 'C', 'M'], ['C', 'M', 'B', 'A'], ['M', 'B', 'C', 'A'], ['B', 'C', 'A', 'M']]) {
        answer({
          defs: readOrder.map((n) => ({ Id: `300${n}`, DeveloperName: n, ActiveVersionId: `301${n}` })),
          versions,
          view: readOrder.map((n) => viewRow(n, `301${n}`, objects[n], orders[n], 'Invoice')),
        });
        const result = await runFlowConflicts(org);
        expect(result.unplacedFlows).toEqual([]);
        expect(result.groups.map((g) => [g.objectApiName, g.flagged, g.flows.map((f) => f.flowId)])).toEqual([
          ['ns__Invoice__c', true, ['A', 'B', 'M']],
        ]);
        // The org does not name the object: say so rather than guess from the label.
        answer({
          defs: readOrder.map((n) => ({ Id: `300${n}`, DeveloperName: n, ActiveVersionId: `301${n}` })),
          versions,
          view: readOrder.map((n) => viewRow(n, `301${n}`, n === 'M' ? null : objects[n], orders[n], 'Invoice')),
        });
        const unnamed = await runFlowConflicts(org);
        expect(unnamed.unplacedFlows).toEqual(['M']);
        expect(unnamed.groups.map((g) => g.objectApiName)).toEqual(['ns__Invoice__c']);
      }
    });

    it('U096: breaks a tie by the full API name of a namespaced flow that could be read', async () => {
      answer({
        defs: [
          { Id: '300A', DeveloperName: 'Aaa', NamespacePrefix: 'zz', ActiveVersionId: '301A' },
          { Id: '300B', DeveloperName: 'Mid', NamespacePrefix: null, ActiveVersionId: '301B' },
        ],
        versions: { '301A': version('301A', 'Aaa', 10), '301B': version('301B', 'Mid', 10) },
      });
      const result = await runFlowConflicts(org);
      expect(result.groups[0].flows.map((f) => [f.apiName, f.flowId])).toEqual([
        ['Mid', 'Mid'],
        ['zz__Aaa', 'zz__Aaa'],
      ]);
    });

    it('U096: says which flows could not be compared when neither source can be read', async () => {
      answer({
        versions: { '301A': version('301A', 'Flow A', 20), '301B': new Error('timeout') },
        view: new Error('no access'),
      });
      const result = await runFlowConflicts(org);
      expect(result).toMatchObject({ totalGroups: 0, flaggedGroups: 0, unplacedFlows: ['Flow_B'] });
      expect(result.errors.map((e) => e.message)).toEqual(['timeout', 'FlowDefinitionView could not be read: no access']);
    });
  });

  describe('runFlowGraph', () => {
    it('constructs a call graph and outputs Mermaid flowchart notation', async () => {
      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [
              { Id: 'def-1', DeveloperName: 'Flow_Parent', ActiveVersionId: 'ver-1' },
              { Id: 'def-2', DeveloperName: 'Flow_Child', ActiveVersionId: 'ver-2' },
            ],
          },
        }),
      });

      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [{
              Id: 'ver-1',
              MasterLabel: 'Parent Flow',
              Metadata: {
                subflows: [{ flowName: 'Flow_Child' }],
              },
            }],
          },
        }),
      });

      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [{
              Id: 'ver-2',
              MasterLabel: 'Child Flow',
              Metadata: { subflows: [] },
            }],
          },
        }),
      });

      const graph = await runFlowGraph(org);

      expect(graph.nodes['Flow_Parent']).toBeDefined();
      expect(graph.nodes['Flow_Child']).toBeDefined();
      expect(graph.mermaid).toContain('flowchart TD');
      expect(graph.mermaid).toContain('Flow_Parent --> Flow_Child');
    });

    it('escapes backslashes and quotes in node labels for Mermaid', async () => {
      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [{ Id: 'def-1', DeveloperName: 'Flow_Risky', ActiveVersionId: 'ver-1' }],
          },
        }),
      });
      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [{
              Id: 'ver-1',
              MasterLabel: 'A\\B"C',
              Metadata: { subflows: [] },
            }],
          },
        }),
      });

      const graph = await runFlowGraph(org);

      // Backslash escaped first (\\), then quote (\"): A\\B\"C
      expect(graph.mermaid).toContain('Flow_Risky["A\\\\B\\"C"]');
    });

    it('detects circular dependencies and appends red styling to Mermaid flowchart', async () => {
      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [
              { Id: 'def-1', DeveloperName: 'Flow_A', ActiveVersionId: 'ver-1' },
              { Id: 'def-2', DeveloperName: 'Flow_B', ActiveVersionId: 'ver-2' },
            ],
          },
        }),
      });

      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [{
              Id: 'ver-1',
              MasterLabel: 'Flow A',
              Metadata: { subflows: [{ flowName: 'Flow_B' }] },
            }],
          },
        }),
      });

      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [{
              Id: 'ver-2',
              MasterLabel: 'Flow B',
              Metadata: { subflows: [{ flowName: 'Flow_A' }] },
            }],
          },
        }),
      });

      const graph = await runFlowGraph(org);

      expect(graph.cycles).toContainEqual(expect.arrayContaining(['Flow_A', 'Flow_B']));
      expect(graph.mermaid).toContain('style Flow_A stroke:#ff0000');
      expect(graph.mermaid).toContain('style Flow_B stroke:#ff0000');
    });

    it('captures fetch errors in graph compilation without crashing', async () => {
      execa.mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: {
            records: [{ Id: 'def-1', DeveloperName: 'Flow_Bad', ActiveVersionId: 'ver-bad' }],
          },
        }),
      });

      execa.mockRejectedValueOnce(new Error('Fetch metadata error'));

      const graph = await runFlowGraph(org);

      expect(Object.keys(graph.nodes)).toHaveLength(0);
      expect(graph.errors).toHaveLength(1);
      expect(graph.errors[0].developerName).toBe('Flow_Bad');
      expect(graph.errors[0].message).toContain('Fetch metadata error');
    });
  });
});
