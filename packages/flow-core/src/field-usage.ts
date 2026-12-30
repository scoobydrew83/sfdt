import { escapeSoql, groupByType, type DependencyGroup } from './dependencies.js';

/** Field ids per `IN (…)` batch. 200 × ~21 chars stays far inside SOQL length limits. */
export const DEPENDENCY_CHUNK = 200;
/** Custom fields resolved for one object. Beyond this the sweep reports truncation. */
export const FIELD_ID_CAP = 1000;
/** Rows one dependency batch may return before it is treated as truncated. */
export const DEPENDENCY_ROW_CAP = 2000;

/** What the caller's describe supplies about one field. */
export interface FieldUsageFieldInput {
  name: string;
  label?: string | null;
  type?: string | null;
  custom?: boolean;
  /** `nillable === false` on a describe — a required field cannot simply be dropped. */
  required?: boolean;
  unique?: boolean;
}

export interface FieldUsageRow {
  name: string;
  label: string;
  type: string;
  custom: boolean;
  required: boolean;
  unique: boolean;
  /**
   * Could this field be looked up at all? False for a standard field (no
   * `CustomField` row) and for a custom field whose id we could not resolve.
   */
  scannable: boolean;
  /** Components that reference the field, grouped by metadata type. */
  references: DependencyGroup[];
  referenceCount: number;
  /**
   * `true` — nothing referenced it in the sources scanned.
   * `false` — something did.
   * `null` — NOT SCANNED. Never conflate this with `true`.
   */
  unreferenced: boolean | null;
  /**
   * Set only once a caller supplies population data (see `applyPopulation`).
   * Until then it is `null`: metadata alone cannot answer it.
   */
  safeToRemove: boolean | null;
  /** Non-null when `safeToRemove` is false — why the field is not a candidate. */
  keepReason: string | null;
  /** Records with a non-null value, when measured. */
  populated: number | null;
  /** Total records in the object, when measured. */
  totalRecords: number | null;
}

export interface FieldUsageVM {
  object: string;
  rows: FieldUsageRow[];
  counts: {
    total: number;
    scanned: number;
    unreferenced: number;
    /** Fields that could not be scanned — reported separately, never as clean. */
    unknown: number;
    safeToRemove: number;
  };
  notes: string[];
}

export interface FieldUsageQueries {
  /** Tooling SOQL. Rejections MUST throw, never resolve empty. */
  toolingQuery<T>(soql: string): Promise<{ records: T[] }>;
}

/** Split a list into fixed-size chunks. Exported because the batching is the point. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (size <= 0) throw new Error('chunk size must be positive');
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Every custom field on one object, with the id `MetadataComponentDependency` keys on. */
export function customFieldsForObjectQuery(object: string): string {
  return (
    `SELECT Id, DeveloperName FROM CustomField` +
    ` WHERE EntityDefinition.QualifiedApiName = '${escapeSoql(object)}'` +
    ` ORDER BY DeveloperName LIMIT ${FIELD_ID_CAP}`
  );
}

/**
 * One batch of "what references any of these fields".
 *
 * `RefMetadataComponentId` is selected so each row can be attributed back to the
 * field it belongs to — without it the batch would be a bag of references with
 * no way to say which field each one is for, which is the whole reason the naive
 * version queries one field at a time.
 */
export function dependencyBatchQuery(fieldIds: readonly string[]): string {
  const list = fieldIds.map((id) => `'${escapeSoql(id)}'`).join(',');
  return (
    `SELECT RefMetadataComponentId, MetadataComponentName, MetadataComponentType` +
    ` FROM MetadataComponentDependency WHERE RefMetadataComponentId IN (${list})` +
    ` ORDER BY MetadataComponentType, MetadataComponentName LIMIT ${DEPENDENCY_ROW_CAP}`
  );
}

/** `Region__c` → `Region`, the `CustomField.DeveloperName` form. */
export function developerName(fieldApiName: string): string {
  return fieldApiName.replace(/__c$/i, '');
}

function emptyRow(f: FieldUsageFieldInput): FieldUsageRow {
  return {
    name: f.name,
    label: (f.label ?? '').trim() || f.name,
    type: f.type ?? 'unknown',
    custom: f.custom ?? /__c$/i.test(f.name),
    required: f.required ?? false,
    unique: f.unique ?? false,
    scannable: false,
    references: [],
    referenceCount: 0,
    unreferenced: null,
    safeToRemove: null,
    keepReason: null,
    populated: null,
    totalRecords: null,
  };
}

/**
 * Sweep one object's fields for references.
 *
 * Never throws for an org-side failure: a refused batch becomes a note naming
 * how many fields it left unscanned, and those fields keep `unreferenced: null`.
 * A partial sweep with the gap stated beats an exception that loses the batches
 * that did succeed.
 */
export async function analyzeFieldUsage(
  q: FieldUsageQueries,
  { object, fields }: { object: string; fields: readonly FieldUsageFieldInput[] },
): Promise<FieldUsageVM> {
  const notes: string[] = [];
  const rows = fields.map(emptyRow);
  const byName = new Map(rows.map((r) => [r.name.toLowerCase(), r]));

  let idRows: Array<{ Id?: string; DeveloperName?: string }> = [];
  try {
    const result = await q.toolingQuery<{ Id?: string; DeveloperName?: string }>(
      customFieldsForObjectQuery(object),
    );
    idRows = result.records;
  } catch (err) {
    // GUARD(test: packages/flow-core/test/field-usage.test.ts::reports every field as unknown when the CustomField lookup is refused): an empty list would make every field look unused
    notes.push(
      `The CustomField lookup for ${object} was refused (${message(err)}), so NO field could be ` +
        `checked for references. Every field below is reported as unknown — this is a failed ` +
        `query, not a finding about your org.`,
    );
    return finish(object, rows, notes);
  }

  if (idRows.length >= FIELD_ID_CAP) {
    notes.push(
      `The custom-field list hit its cap (${FIELD_ID_CAP}); fields beyond it were not resolved ` +
        `and are reported as unknown rather than unreferenced.`,
    );
  }

  /** CustomField Id → the row it belongs to. */
  const rowById = new Map<string, FieldUsageRow>();
  for (const r of idRows) {
    if (!r.Id || !r.DeveloperName) continue;
    const row =
      byName.get(`${r.DeveloperName}__c`.toLowerCase()) ?? byName.get(r.DeveloperName.toLowerCase());
    if (!row) continue;
    row.scannable = true;
    rowById.set(r.Id, row);
  }

  const standardUnscannable = rows.filter((r) => !r.scannable && !r.custom).length;
  if (standardUnscannable > 0) {
    notes.push(
      `${standardUnscannable} standard field(s) have no CustomField record, so there is no ` +
        `dependency edge to look up. They are reported as unknown, NOT as unreferenced — a ` +
        `dependency sweep cannot say anything about a standard field.`,
    );
  }
  const customUnscannable = rows.filter((r) => !r.scannable && r.custom).length;
  if (customUnscannable > 0) {
    notes.push(
      `${customUnscannable} custom field(s) could not be matched to a CustomField record and are ` +
        `reported as unknown.`,
    );
  }

  const ids = [...rowById.keys()];
  const batches = chunk(ids, DEPENDENCY_CHUNK);
  let failedBatches = 0;
  let unscannedByFailure = 0;

  for (const batch of batches) {
    let depRows: Array<{
      RefMetadataComponentId?: string;
      MetadataComponentName?: string;
      MetadataComponentType?: string;
    }> = [];
    try {
      const result = await q.toolingQuery<(typeof depRows)[number]>(dependencyBatchQuery(batch));
      depRows = result.records;
    } catch {
      failedBatches++;
      unscannedByFailure += batch.length;
      // GUARD(test: packages/flow-core/test/field-usage.test.ts::marks a failed dependency batch unknown rather than clean): a failed query leaves these fields unknown, not unused
      for (const id of batch) {
        const row = rowById.get(id);
        if (row) row.scannable = false;
      }
      continue;
    }

    if (depRows.length >= DEPENDENCY_ROW_CAP) {
      notes.push(
        `A dependency batch returned the maximum ${DEPENDENCY_ROW_CAP} rows, so references beyond ` +
          `it were not read. Fields in that batch may show fewer references than they have. Fields ` +
          `with none in it are checked again without the others, or reported as unknown.`,
      );
    }

    const grouped = new Map<string, Array<Record<string, unknown>>>();
    for (const row of depRows) {
      const key = row.RefMetadataComponentId;
      if (!key) continue;
      const list = grouped.get(key) ?? [];
      list.push(row as unknown as Record<string, unknown>);
      grouped.set(key, list);
    }
    const cutOff = depRows.length >= DEPENDENCY_ROW_CAP;
    const unseen = cutOff ? batch.filter((id) => !grouped.has(id)) : [];
    if (unseen.length > 0 && unseen.length < batch.length) batches.push(unseen);
    for (const id of batch) {
      const row = rowById.get(id);
      if (!row) continue;
      if (cutOff && !grouped.has(id)) {
        row.scannable = false;
        continue;
      }
      row.scannable = true;
      const hits = grouped.get(id) ?? [];
      row.references = groupByType(hits, 'MetadataComponentName', 'MetadataComponentType');
      row.referenceCount = hits.length;
      row.unreferenced = hits.length === 0;
    }
  }

  if (failedBatches > 0) {
    notes.push(
      `${failedBatches} dependency batch(es) failed, leaving ${unscannedByFailure} field(s) ` +
        `unscanned. They are reported as unknown.`,
    );
  }

  if (ids.length > 0) {
    // GUARD(test: packages/flow-core/test/field-usage.test.ts::always states that the dependency API is incomplete once it scanned anything): without this note a clean result would read as proof
    notes.push(
      `References come from the Tooling API's MetadataComponentDependency, which does not record ` +
        `an edge for every kind of reference and leaves out reports. "Unreferenced" here means no edge was found — it is ` +
        `not proof the field is unused. Run \`sfdt field impact <Object.Field>\` for a deeper scan ` +
        `of a specific field.`,
    );
  }

  return finish(object, rows, notes);
}

function finish(object: string, rows: FieldUsageRow[], notes: string[]): FieldUsageVM {
  rows.sort((a, b) => {
    const rank = (r: FieldUsageRow) => (r.unreferenced === true ? 0 : r.unreferenced === null ? 1 : 2);
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  });
  return {
    object,
    rows,
    counts: {
      total: rows.length,
      scanned: rows.filter((r) => r.unreferenced !== null).length,
      unreferenced: rows.filter((r) => r.unreferenced === true).length,
      unknown: rows.filter((r) => r.unreferenced === null).length,
      safeToRemove: rows.filter((r) => r.safeToRemove === true).length,
    },
    notes,
  };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A measured non-null count for one field. `null` means the count failed. */
export interface FieldPopulation {
  field: string;
  populated: number | null;
}

/**
 * Fold population counts into a swept viewmodel and decide `safeToRemove`.
 *
 * A field is a removal candidate only when ALL of these hold:
 *
 *   - it is custom (a standard field is not yours to remove);
 *   - it was actually scanned, and nothing referenced it;
 *   - its population was actually measured, and is zero;
 *   - it is not required or unique — those carry behaviour beyond their values,
 *     and a required field cannot be dropped without a schema change anyway.
 *
 * Every rejection records `keepReason`, so the answer explains itself instead of
 * leaving the user to guess why a field they expected is missing from the list.
 */
export function applyPopulation(
  vm: FieldUsageVM,
  populations: readonly FieldPopulation[],
  { totalRecords = null }: { totalRecords?: number | null } = {},
): FieldUsageVM {
  const byName = new Map(populations.map((p) => [p.field.toLowerCase(), p.populated]));

  for (const row of vm.rows) {
    row.totalRecords = totalRecords;
    if (byName.has(row.name.toLowerCase())) {
      row.populated = byName.get(row.name.toLowerCase()) ?? null;
    }

    if (!row.custom) {
      row.safeToRemove = false;
      row.keepReason = 'standard field';
      continue;
    }
    if (row.unreferenced === null) {
      row.safeToRemove = false;
      row.keepReason = 'not scanned — reference status unknown';
      continue;
    }
    if (row.unreferenced === false) {
      row.safeToRemove = false;
      row.keepReason = `referenced by ${row.referenceCount} component(s)`;
      continue;
    }
    if (row.populated === null) {
      // GUARD(test: packages/flow-core/test/field-usage.test.ts::never counted at all): a field that was not counted may still hold data
      row.safeToRemove = false;
      row.keepReason = 'population not measured';
      continue;
    }
    if (row.populated > 0) {
      row.safeToRemove = false;
      row.keepReason = `holds ${row.populated} value(s)`;
      continue;
    }
    if (row.required) {
      row.safeToRemove = false;
      row.keepReason = 'required';
      continue;
    }
    if (row.unique) {
      row.safeToRemove = false;
      row.keepReason = 'unique — may back an external key';
      continue;
    }
    row.safeToRemove = true;
    row.keepReason = null;
  }

  vm.counts.safeToRemove = vm.rows.filter((r) => r.safeToRemove === true).length;
  return vm;
}
