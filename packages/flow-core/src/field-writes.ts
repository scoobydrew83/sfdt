import type { RawFlowMetadata } from './normalize.js';

/** Which Flow construct performed the write. */
export type FieldWriteKind = 'recordCreate' | 'recordUpdate' | 'assignment';

/**
 * Provenance of a write, using the SAME vocabulary as the dependency `--gaps`
 * report (`src/lib/source-dependencies.js`, `GET /api/dependencies/gaps`, the
 * GUI Gaps panel):
 *
 * - `confirmed` — the metadata itself states the fact. The field name came from
 *   the element, and the object API name was resolvable from this flow's own
 *   metadata (the element's `object`, the record-triggered `start.object` behind
 *   `$Record`, or a declared sObject variable's `objectType`).
 * - `inferred` — the parser is confident a field of this name is written, but
 *   could not bind it to a concrete object (assignment into an undeclared or
 *   non-sObject reference, or a relationship hop). Never present an `inferred`
 *   row as a confirmed one.
 */
export type FieldWriteStatus = 'confirmed' | 'inferred';

export interface FlowFieldWrite {
  /** Object API name the written field belongs to, or `null` when unresolved. */
  object: string | null;
  /**
   * Field API name written, as the metadata states it — normally bare
   * (`Status__c`). Create/Update Records `inputAssignments[].field` is emitted
   * verbatim, so a relationship-target assignment can arrive dotted
   * (`Account.Industry__c`); `filterFieldWrites` is an exact match, so such a
   * value simply never matches a bare field query.
   */
  field: string;
  kind: FieldWriteKind;
  /** API name of the Flow element performing the write. */
  elementName: string;
  /** Display label of that element (falls back to its API name). */
  elementLabel: string;
  status: FieldWriteStatus;
  /** Human-readable snippet of what was matched — mirrors `InferredRef.evidence`. */
  evidence: string;
}

/** Display labels for each write kind (shared so consumers don't re-invent them). */
export const FIELD_WRITE_KIND_LABELS: Record<FieldWriteKind, string> = {
  recordCreate: 'Create Records',
  recordUpdate: 'Update Records',
  assignment: 'Assignment',
};

const RECORD_GLOBALS = ['$Record', '$Record__Prior'];

// GUARD(test: packages/flow-core/test/field-writes.test.ts::ignores non-record globals): these globals are not records
const NON_RECORD_GLOBALS = new Set(
  [
    '$Flow', '$User', '$UserRole', '$Profile', '$Organization', '$Setup',
    '$System', '$Api', '$Label', '$Permission', '$Action', '$Resource',
  ].map((g) => g.toLowerCase()),
);

const OBJECT_BEARING_COLLECTIONS = [
  'recordLookups',
  'recordCreates',
  'recordUpdates',
  'recordDeletes',
] as const;

type Rec = Record<string, unknown>;

function asRecords(value: unknown): Rec[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is Rec => typeof v === 'object' && v !== null);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** First segment of a merge-field path (`$Record.Status__c` → `$Record`). */
function headOf(reference: string): string {
  const dot = reference.indexOf('.');
  return dot === -1 ? reference : reference.slice(0, dot);
}

/**
 * Build the reference → object-API-name map for one flow. Every entry comes from
 * the flow's own metadata, which is what makes a resolved object `confirmed`
 * rather than a guess.
 */
function buildObjectResolver(metadata: RawFlowMetadata): (reference: string) => string | null {
  const map = new Map<string, string>();
  const put = (name: unknown, object: unknown): void => {
    const key = str(name).toLowerCase();
    const value = str(object);
    if (!key || !value) return;
    if (!map.has(key)) map.set(key, value);
  };

  const startObject = str((metadata.start as Rec | undefined)?.object);
  if (startObject) {
    for (const global of RECORD_GLOBALS) map.set(global.toLowerCase(), startObject);
  }

  for (const variable of asRecords(metadata.variables)) {
    put(variable.name, variable.objectType);
  }

  for (const key of OBJECT_BEARING_COLLECTIONS) {
    for (const element of asRecords(metadata[key])) put(element.name, element.object);
  }

  // GUARD(test: packages/flow-core/test/field-writes.test.ts::binds the same chain declared in REVERSE order): loops may be declared in any order
  const loops = asRecords(metadata.loops);
  for (let changed = true; changed; ) {
    changed = false;
    for (const loop of loops) {
      const collection = str(loop.collectionReference);
      const key = str(loop.name).toLowerCase();
      if (!collection || !key || map.has(key)) continue;
      const resolved = map.get(headOf(collection).toLowerCase());
      if (!resolved) continue;
      put(loop.name, resolved);
      changed = true;
    }
  }

  return (reference: string): string | null => map.get(reference.trim().toLowerCase()) ?? null;
}

function dedupe(writes: FlowFieldWrite[]): FlowFieldWrite[] {
  const seen = new Set<string>();
  const out: FlowFieldWrite[] = [];
  for (const write of writes) {
    const key = `${write.kind}|${write.object ?? ''}|${write.field}|${write.elementName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(write);
  }
  // GUARD(test: packages/flow-core/test/field-writes.test.ts::reads the field from inputAssignments): snapshots and lists need a fixed order
  return out.sort(
    (a, b) =>
      a.elementName.localeCompare(b.elementName) ||
      a.field.localeCompare(b.field) ||
      a.kind.localeCompare(b.kind),
  );
}

/**
 * Every field write in one Flow's metadata. Returns `[]` for metadata that is
 * missing, empty, or contains no writing element — never throws on a partial or
 * unexpected shape (Salesforce omits keys whose value is the default).
 */
export function extractFieldWrites(metadata: RawFlowMetadata | null | undefined): FlowFieldWrite[] {
  if (!metadata || typeof metadata !== 'object') return [];
  const resolve = buildObjectResolver(metadata);
  const writes: FlowFieldWrite[] = [];

  const recordElements: ReadonlyArray<readonly [FieldWriteKind, string]> = [
    ['recordCreate', 'recordCreates'],
    ['recordUpdate', 'recordUpdates'],
  ];
  for (const [kind, collection] of recordElements) {
    for (const element of asRecords(metadata[collection])) {
      const elementName = str(element.name);
      const elementLabel = str(element.label) || elementName;
      // GUARD(test: packages/flow-core/test/field-writes.test.ts::takes the object of an update from the record variable it points at): such an element names a record variable, not an object
      let object = str(element.object) || null;
      if (!object) {
        const inputReference = str(element.inputReference);
        if (inputReference) object = resolve(headOf(inputReference));
      }
      for (const assignment of asRecords(element.inputAssignments)) {
        const field = str(assignment.field);
        if (!field) continue;
        writes.push({
          object,
          field,
          kind,
          elementName,
          elementLabel,
          status: object ? 'confirmed' : 'inferred',
          evidence: `${FIELD_WRITE_KIND_LABELS[kind]} "${elementLabel}" sets ${object ?? '(unresolved object)'}.${field}`,
        });
      }
    }
  }

  for (const element of asRecords(metadata.assignments)) {
    const elementName = str(element.name);
    const elementLabel = str(element.label) || elementName;
    for (const item of asRecords(element.assignmentItems)) {
      const target = str(item.assignToReference);
      if (!target) continue;
      const parts = target.split('.').map((p) => p.trim());
      if (parts.length < 2) continue;
      const head = parts[0]!;
      const field = parts[parts.length - 1]!;
      if (!head || !field) continue;
      if (NON_RECORD_GLOBALS.has(head.toLowerCase())) continue;
      // GUARD(test: packages/flow-core/test/field-writes.test.ts::a relationship hop): a relationship path cannot be bound to an object
      const object = parts.length === 2 ? resolve(head) : null;
      writes.push({
        object,
        field,
        kind: 'assignment',
        elementName,
        elementLabel,
        status: object ? 'confirmed' : 'inferred',
        evidence: `Assignment "${elementLabel}" sets ${target}`,
      });
    }
  }

  return dedupe(writes);
}

export interface FieldWriteQuery {
  /** Field API name to match (case-insensitive, bare name). */
  field: string;
  /** Object API name to match. Omit to match any object. */
  object?: string | null;
  /**
   * When true, a write whose object could not be resolved (`object === null`,
   * always `status: 'inferred'`) is DROPPED instead of kept.
   *
   * Default `false` — the lenient behaviour, correct when the caller already
   * knows the flow references the field in question (e.g. it was narrowed by a
   * `MetadataComponentDependency` edge). There, an unbindable write is a real
   * lead worth surfacing as `inferred`.
   *
   * Set `true` when the candidate flow has NO such backing — e.g. a broad
   * "recently modified flows" sweep. Without a per-flow guarantee that the flow
   * touches this field at all, keeping unbindable writes matches on the bare
   * field NAME alone, so a flow assigning `Status` into an untyped wrapper
   * variable would be reported as writing YOUR object's `Status`. Common
   * standard-field names (`Status`, `Type`, `Rating`, `Description`) make that
   * collision the norm rather than the exception, and a false positive that
   * renders like a real hit is worse than no result at all.
   */
  requireResolvedObject?: boolean;
}

/**
 * Narrow a flow's writes to one field.
 *
 * By default, writes whose object could not be resolved (`object === null`,
 * always `status: 'inferred'`) are KEPT when an object is supplied — dropping
 * them would silently hide a real write from a caller that already knows this
 * flow touches the field. Callers without that backing must pass
 * `requireResolvedObject: true`; see the field's doc comment for why.
 */
export function filterFieldWrites(
  writes: readonly FlowFieldWrite[],
  query: FieldWriteQuery,
): FlowFieldWrite[] {
  const field = str(query.field).toLowerCase();
  if (!field) return [];
  const object = str(query.object).toLowerCase();
  return writes.filter((write) => {
    if (write.field.toLowerCase() !== field) return false;
    if (write.object === null) return !query.requireResolvedObject;
    if (!object) return true;
    return write.object.toLowerCase() === object;
  });
}
