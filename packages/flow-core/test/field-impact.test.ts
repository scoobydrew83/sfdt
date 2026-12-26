import { describe, it, expect } from 'vitest';
import {
  analyzeFieldImpact,
  buildFieldImpactVM,
  flowBuilderUrl,
  setupRecordUrl,
  customFieldIdQuery,
  flowCandidateQuery,
  apexSearchSosl,
  otherReferencesQuery,
  FLOW_ANALYSE_CAP,
  FLOW_CANDIDATE_CAP,
  REFERENCE_CAP,
  APEX_HIT_CAP,
  WORKFLOW_METADATA_CAP,
  type FieldImpactQueries,
} from '../src/field-impact.js';

/** A `FieldImpactQueries` driven by a table of SOQL-substring → response. */
function fakeQueries(
  soqlHandlers: Array<[RegExp, unknown[] | Error]>,
  searchResult: Array<{ Id?: string; Name?: string; attributes?: { type?: string } }> | Error = [],
): FieldImpactQueries & { seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    async toolingQuery<T>(soql: string): Promise<{ records: T[] }> {
      seen.push(soql);
      for (const [pattern, response] of soqlHandlers) {
        if (pattern.test(soql)) {
          if (response instanceof Error) throw response;
          return { records: response as T[] };
        }
      }
      return { records: [] };
    },
    async toolingSearch(sosl: string) {
      seen.push(sosl);
      if (searchResult instanceof Error) throw searchResult;
      return searchResult;
    },
  };
}

describe('pure query builders', () => {
  it('strips the __c suffix when resolving a CustomField id', () => {
    const q = customFieldIdQuery('Account', 'Region__c');
    expect(q).toContain("DeveloperName = 'Region'");
    expect(q).toContain("EntityDefinition.QualifiedApiName = 'Account'");
  });

  it('escapes a quote rather than letting it close the literal', () => {
    expect(customFieldIdQuery("Acc'ount", 'X__c')).toContain("\\'");
  });

  it('embeds the shared cap in the candidate query', () => {
    expect(flowCandidateQuery('01I000000000001')).toContain(`LIMIT ${FLOW_CANDIDATE_CAP}`);
  });

  it('refuses to build a SOSL term from a non-API-name', () => {
    expect(apexSearchSosl('Region__c')).toContain(`FIND {Region__c}`);
    expect(apexSearchSosl('Region c}')).toBeNull();
    expect(apexSearchSosl('')).toBeNull();
  });

  it('caps the Apex search per returned type as well as overall', () => {
    const sosl = apexSearchSosl('Region__c')!;
    expect(sosl.match(new RegExp(`LIMIT ${APEX_HIT_CAP}`, 'g'))).toHaveLength(3);
  });
});

describe('deep links for headless callers', () => {
  it('returns null rather than a root-relative path when origin is empty', () => {
    expect(flowBuilderUrl('', '301000000000001')).toBeNull();
    expect(setupRecordUrl('', 'ApexClasses', '01p000000000001')).toBeNull();
  });

  it('builds real links when an origin is supplied', () => {
    expect(flowBuilderUrl('https://acme.lightning.force.com/', '301x')).toBe(
      'https://acme.lightning.force.com/builder_platform_interaction/flowBuilder.app?flowId=301x',
    );
    expect(setupRecordUrl('https://acme.lightning.force.com', 'ApexClasses', '01px')).toContain(
      'address=%2F01px',
    );
  });
});

describe('analyzeFieldImpact — refusals are reported, not swallowed', () => {
  it('says the CustomField lookup was REFUSED rather than implying no edge exists', async () => {
    const q = fakeQueries([[/FROM CustomField/, new Error('INSUFFICIENT_ACCESS')]]);
    const vm = await analyzeFieldImpact(q, { object: 'Account', field: 'Region__c' });

    const refusal = vm.notes.find((n) => n.includes('was refused'));
    expect(refusal).toBeDefined();
    expect(refusal).toContain('INSUFFICIENT_ACCESS');
    expect(refusal).toContain('this is a failed query, not a finding about your org');
  });

  it('reports a failed workflow listing as unchecked, not as "nothing updates it"', async () => {
    const q = fakeQueries([[/FROM WorkflowFieldUpdate/, new Error('boom')]]);
    const vm = await analyzeFieldImpact(q, { object: 'Account', field: 'Region__c' });

    expect(vm.notes.some((n) => n.includes('NONE were checked'))).toBe(true);
  });

  it('reports an unavailable Apex search instead of an empty Apex section', async () => {
    const q = fakeQueries([], new Error('search endpoint refused'));
    const vm = await analyzeFieldImpact(q, { object: 'Account', field: 'Region__c' });

    expect(vm.notes.some((n) => n.includes('Apex text search unavailable'))).toBe(true);
  });

  it('does not throw when every single source fails — it returns the gaps', async () => {
    const q = fakeQueries(
      [
        [/FROM CustomField/, new Error('a')],
        [/FROM FlowDefinition/, new Error('b')],
        [/FROM WorkflowFieldUpdate/, new Error('c')],
      ],
      new Error('d'),
    );
    const vm = await analyzeFieldImpact(q, { object: 'Account', field: 'Region__c' });

    expect(vm.rows).toEqual([]);
    expect(vm.counts.total).toBe(0);
    expect(vm.notes.length).toBeGreaterThanOrEqual(3);
  });
});

describe('analyzeFieldImpact — standard fields take the broad-scan path', () => {
  it('says a standard field has no CustomField record, and never runs that query', async () => {
    const q = fakeQueries([[/FROM FlowDefinition/, []]]);
    const vm = await analyzeFieldImpact(q, { object: 'Opportunity', field: 'StageName' });

    expect(q.seen.some((s) => /FROM CustomField/.test(s))).toBe(false);
    expect(vm.notes.some((n) => n.includes('is a standard field'))).toBe(true);
  });

  it('does not present an empty broad scan as "nothing writes it"', async () => {
    const q = fakeQueries([[/FROM FlowDefinition/, []]]);
    const vm = await analyzeFieldImpact(q, { object: 'Opportunity', field: 'StageName' });

    expect(vm.notes.some((n) => n.includes('NO flow was examined'))).toBe(true);
  });
});

describe('analyzeFieldImpact — a confirmed write', () => {
  it('marks a parsed Flow field assignment confirmed and links it when given an origin', async () => {
    const metadata = {
      start: { object: 'Account' },
      recordUpdates: [
        {
          name: 'Set_Region',
          label: 'Set Region',
          object: 'Account',
          inputAssignments: [{ field: 'Region__c', value: { stringValue: 'EMEA' } }],
        },
      ],
    };
    const q = fakeQueries([
      [/FROM CustomField/, [{ Id: '00N000000000001' }]],
      [/FROM MetadataComponentDependency/, [{ MetadataComponentId: '301000000000001' }]],
      [
        /FROM Flow\b/,
        [
          {
            Id: '301000000000001',
            MasterLabel: 'Account Region',
            Status: 'Active',
            Definition: { DeveloperName: 'Account_Region' },
            Metadata: metadata,
          },
        ],
      ],
    ]);

    const vm = await analyzeFieldImpact(q, {
      object: 'Account',
      field: 'Region__c',
      origin: 'https://acme.lightning.force.com',
    });

    const flow = vm.rows.find((r) => r.sourceType === 'Flow');
    expect(flow).toBeDefined();
    expect(flow!.status).toBe('confirmed');
    expect(flow!.name).toBe('Account_Region');
    expect(flow!.url).toContain('flowId=301000000000001');
    expect(vm.counts.confirmed).toBe(1);
  });

  it('always discloses the Flow parser\'s own unmodelled constructs once it parsed anything', async () => {
    const q = fakeQueries([
      [/FROM CustomField/, [{ Id: '00N1' }]],
      [/FROM MetadataComponentDependency/, [{ MetadataComponentId: '301x' }]],
      [/FROM Flow\b/, [{ Id: '301x', MasterLabel: 'F', Metadata: { start: { object: 'Account' } } }]],
    ]);
    const vm = await analyzeFieldImpact(q, { object: 'Account', field: 'Region__c' });

    expect(vm.notes.some((n) => n.includes('Transform elements'))).toBe(true);
  });
});

describe('buildFieldImpactVM ordering', () => {
  it('puts confirmed rows before inferred ones', () => {
    const vm = buildFieldImpactVM({
      object: 'Account',
      field: 'Region__c',
      origin: '',
      apexHits: [{ id: '01p1', name: 'ZClass', type: 'ApexClass' }],
      workflowFieldUpdates: [
        { id: '04Y1', name: 'Account.Set', label: 'Set', object: 'Account', field: 'Region__c', unresolved: false },
      ],
    });

    expect(vm.rows[0].status).toBe('confirmed');
    expect(vm.rows[0].sourceType).toBe('WorkflowFieldUpdate');
    expect(vm.rows[1].status).toBe('inferred');
    expect(vm.counts).toEqual({ confirmed: 1, inferred: 1, total: 2 });
  });
});

describe('other references — "where does this field appear?"', () => {
  it('excludes flows, which are analysed properly elsewhere', () => {
    const q = otherReferencesQuery('00N1');
    expect(q).toContain("MetadataComponentType != 'Flow'");
    expect(q).toContain(`LIMIT ${REFERENCE_CAP}`);
  });

  it('reports validation rules, layouts and reports in ONE query, grouped by type', async () => {
    const q = fakeQueries([
      [/FROM CustomField/, [{ Id: '00N1' }]],
      [/MetadataComponentType != 'Flow'/, [
        { MetadataComponentName: 'Account_Region_Required', MetadataComponentType: 'ValidationRule' },
        { MetadataComponentName: 'Account Layout', MetadataComponentType: 'Layout' },
        { MetadataComponentName: 'Regional Pipeline', MetadataComponentType: 'Report' },
        { MetadataComponentName: 'Welcome', MetadataComponentType: 'EmailTemplate' },
      ]],
    ]);
    const vm = await analyzeFieldImpact(q, { object: 'Account', field: 'Region__c' });

    expect(vm.referenceCount).toBe(4);
    expect(vm.references.map((g) => g.type).sort()).toEqual([
      'EmailTemplate', 'Layout', 'Report', 'ValidationRule',
    ]);
  });

  it('keeps references OUT of the writer rows', async () => {
    const q = fakeQueries([
      [/FROM CustomField/, [{ Id: '00N1' }]],
      [/MetadataComponentType != 'Flow'/, [
        { MetadataComponentName: 'VR', MetadataComponentType: 'ValidationRule' },
      ]],
    ]);
    const vm = await analyzeFieldImpact(q, { object: 'Account', field: 'Region__c' });

    expect(vm.rows).toEqual([]);
    expect(vm.counts.total).toBe(0);
    expect(vm.referenceCount).toBe(1);
    expect(vm.notes.some((n) => n.includes('without necessarily writing'))).toBe(true);
  });

  it('does not query references for a standard field, and does not repeat the reason', async () => {
    const q = fakeQueries([[/FROM FlowDefinition/, []]]);
    const vm = await analyzeFieldImpact(q, { object: 'Opportunity', field: 'StageName' });

    expect(q.seen.some((x) => /MetadataComponentType != 'Flow'/.test(x))).toBe(false);
    expect(vm.references).toEqual([]);
    expect(vm.notes.filter((n) => n.includes('is a standard field'))).toHaveLength(1);
  });

  it('reports a refused reference query as unchecked, not as "nothing else uses it"', async () => {
    const q = fakeQueries([
      [/FROM CustomField/, [{ Id: '00N1' }]],
      [/MetadataComponentType != 'Flow'/, new Error('INSUFFICIENT_ACCESS')],
    ]);
    const vm = await analyzeFieldImpact(q, { object: 'Account', field: 'Region__c' });

    expect(vm.notes.some((n) => n.includes('NONE were checked'))).toBe(true);
    expect(vm.referenceCount).toBe(0);
  });

  it('discloses a capped reference list', async () => {
    const rows = Array.from({ length: REFERENCE_CAP }, (_, i) => ({
      MetadataComponentName: `R${i}`,
      MetadataComponentType: 'Report',
    }));
    const q = fakeQueries([
      [/FROM CustomField/, [{ Id: '00N1' }]],
      [/MetadataComponentType != 'Flow'/, rows],
    ]);
    const vm = await analyzeFieldImpact(q, { object: 'Account', field: 'Region__c' });

    expect(vm.notes.some((n) => n.includes('hit its cap'))).toBe(true);
  });

  it('resolves the CustomField id ONCE for both scans', async () => {
    const q = fakeQueries([
      [/FROM CustomField/, [{ Id: '00N1' }]],
      [/MetadataComponentType != 'Flow'/, []],
    ]);
    await analyzeFieldImpact(q, { object: 'Account', field: 'Region__c' });

    expect(q.seen.filter((x) => /FROM CustomField/.test(x))).toHaveLength(1);
  });
});

describe('analyzeFieldImpact: what may be listed, and what must be said', () => {
  const FLOW = '301000000000001';
  const untyped = {
    assignments: [{
      name: 'Set', label: 'Set', assignmentItems: [{ assignToReference: 'someRecord.Region__c', operator: 'Assign', value: { stringValue: 'x' } }],
    }],
  };
  const custom = [/FROM CustomField/, [{ Id: '00N1' }]] as [RegExp, unknown[]];
  const edge = [/FROM MetadataComponentDependency/, [{ MetadataComponentId: FLOW }]] as [RegExp, unknown[]];
  const recent = [/FROM FlowDefinition/, [{ ActiveVersionId: FLOW }]] as [RegExp, unknown[]];
  const flow = (record: unknown[]) => [/FROM Flow\b/, record] as [RegExp, unknown[]];
  const scan = (...handlers: Array<[RegExp, unknown[] | Error]>) =>
    analyzeFieldImpact(fakeQueries(handlers), { object: 'Account', field: 'Region__c' });
  const flows = (vm: Awaited<ReturnType<typeof scan>>) => vm.rows.filter((r) => r.sourceType === 'Flow');
  const says = (vm: { notes: string[] }, text: string) => vm.notes.some((n) => n.includes(text));

  it('an unreadable flow is a lead only when a dependency edge links it to the field', async () => {
    const linked = await scan(custom, edge, flow([]));
    expect(flows(linked)).toMatchObject([{ status: 'inferred' }]);
    expect(says(linked, 'listed as an inferred lead')).toBe(true);

    const unlinked = await scan(recent, flow([]));
    expect(flows(unlinked)).toEqual([]);
    expect(says(unlinked, 'are NOT listed')).toBe(true);
  });

  it('a write to an unknown object counts only when a dependency edge links the flow', async () => {
    const record = [{ Id: FLOW, MasterLabel: 'F', Metadata: untyped }];
    const linked = await scan(custom, edge, flow(record));
    expect(flows(linked)).toHaveLength(1);
    expect(says(linked, 'not directly comparable')).toBe(true);

    const unlinked = await scan(recent, flow(record));
    expect(flows(unlinked)).toEqual([]);
    expect(says(unlinked, 'binds the write')).toBe(true);
  });

  it('a linked flow that writes nothing to the field is not listed', async () => {
    const vm = await scan(custom, edge, flow([{ Id: FLOW, MasterLabel: 'F', Metadata: { start: { object: 'Account' } } }]));
    expect(flows(vm)).toEqual([]);
  });

  it('a workflow update whose object is unknown is counted in a note, not listed', async () => {
    const vm = await scan(
      [/FROM WorkflowFieldUpdate WHERE/, [{ Metadata: { field: 'Region__c' } }]],
      [/FROM WorkflowFieldUpdate/, [{ Id: '04Y1', Name: 'Update' }]],
    );
    expect(vm.rows).toEqual([]);
    expect(says(vm, 'carried no FullName')).toBe(true);
  });

  it('says that no CustomField record was found, not that no dependency edge exists', async () => {
    const vm = await scan(recent, flow([]));
    expect(says(vm, 'No CustomField record was found')).toBe(true);
    expect(says(vm, 'No dependency edge was found')).toBe(false);
  });

  it('without a field id the reference scan adds no second failure note', async () => {
    const vm = await scan([/FROM CustomField/, new Error('refused')]);
    expect(says(vm, 'was refused')).toBe(true);
    expect(says(vm, 'Other references could not be listed')).toBe(false);
  });

  it('linked flows beyond the analysis cap are still listed, as inferred', async () => {
    const edges = Array.from({ length: FLOW_ANALYSE_CAP + 2 }, (_, i) => ({ MetadataComponentId: `301${i}` }));
    const vm = await scan(custom, [/FROM MetadataComponentDependency/, edges], flow([]));
    expect(flows(vm)).toHaveLength(FLOW_ANALYSE_CAP + 2);
    expect(flows(vm).every((r) => r.status === 'inferred')).toBe(true);
  });

  it('an unreadable workflow update on another object is not mentioned', async () => {
    const vm = await scan(
      [/FROM WorkflowFieldUpdate WHERE/, [{ FullName: 'Contact.Update' }]],
      [/FROM WorkflowFieldUpdate/, [{ Id: '04Y1', Name: 'Update' }]],
    );
    expect(says(vm, 'returned no readable Metadata')).toBe(false);
  });

  it('says how many workflow updates were not read', async () => {
    const listed = Array.from({ length: WORKFLOW_METADATA_CAP + 3 }, (_, i) => ({ Id: `04Y${i}`, Name: `U${i}` }));
    const vm = await scan([/FROM WorkflowFieldUpdate WHERE/, []], [/FROM WorkflowFieldUpdate/, listed]);
    expect(says(vm, '3 were not read at all')).toBe(true);
  });

  it('a capped Apex list is the same whatever order the search returns, and its count is not called a total', async () => {
    const hits = Array.from({ length: APEX_HIT_CAP + 2 }, (_, i) => ({
      Id: `01p${i}`, Name: `Class${String(i).padStart(3, '0')}`, attributes: { type: 'ApexClass' },
    }));
    const names = async (result: typeof hits) => {
      const vm = await analyzeFieldImpact(fakeQueries([], result), { object: 'Account', field: 'Region__c' });
      expect(says(vm, 'not the true number of matches')).toBe(true);
      return vm.rows.map((r) => r.name);
    };
    expect(await names([...hits].reverse())).toEqual(await names(hits));
  });
});
