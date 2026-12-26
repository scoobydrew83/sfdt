// GUARD(test: packages/flow-core/test/record-edit.test.ts::treats a missing permission attribute): a missing permission flag must not read as permission

/** The subset of an sObject field describe this model reads. */
export interface FieldDescribe {
  name: string;
  label?: string;
  type: string;
  picklistValues?: { value: string; label: string }[];
  nillable?: boolean;
  scale?: number;
  referenceTo?: string[];
  relationshipName?: string | null;
  /** PERMIT flags — read as `=== true`, so absence denies. */
  updateable?: boolean;
  createable?: boolean;
  /** DENY flags — read as `=== true`, so absence means "not excluded". */
  calculated?: boolean;
  autoNumber?: boolean;
  htmlFormatted?: boolean;
  encrypted?: boolean;
  restrictedPicklist?: boolean;
  dependentPicklist?: boolean;
  controllerName?: string | null;
  compoundFieldName?: string | null;
}

/** One record from a Salesforce REST error body: `[{message, errorCode, fields}]`. */
export interface SalesforceRestErrorDetail {
  message: string;
  errorCode: string;
  fields: string[];
}

// GUARD(test: packages/flow-core/test/record-edit.test.ts::excludes every type the plan lists): these types have no control that keeps the value intact
export const EDITABLE_TYPES = [
  'boolean',
  'string',
  'textarea',
  'email',
  'phone',
  'url',
  'int',
  'double',
  'long',
  'currency',
  'percent',
  'date',
  'datetime',
  'time',
  'picklist',
  'multipicklist',
  'reference',
] as const;

export type EditableType = (typeof EDITABLE_TYPES)[number];

const EDITABLE_TYPE_SET: ReadonlySet<string> = new Set<string>(EDITABLE_TYPES);

const NUMERIC_TYPES: ReadonlySet<string> = new Set(['int', 'double', 'long', 'currency', 'percent']);

export function isEditableType(type: string): type is EditableType {
  return EDITABLE_TYPE_SET.has(type);
}

// GUARD(test: packages/flow-core/test/record-edit.test.ts::does NOT claim "system"): the org may allow this field, so describe decides
export const SYSTEM_FIELD_NAMES: readonly string[] = [
  'Id',
  'CreatedById',
  'CreatedDate',
  'LastModifiedById',
  'LastModifiedDate',
  'SystemModstamp',
  'IsDeleted',
  'LastViewedDate',
  'LastReferencedDate',
];

const SYSTEM_FIELD_SET: ReadonlySet<string> = new Set(
  SYSTEM_FIELD_NAMES.map((n) => n.toLowerCase()),
);

export type NotEditableReason =
  | 'formula'
  | 'auto-number'
  | 'system'
  | 'unsupported-type'
  | 'no-permission';

export type EditabilityMode = 'update' | 'create';

export type FieldEditability =
  | { editable: true; type: EditableType }
  | { editable: false; reason: NotEditableReason; message: string };

function unsupportedTypeMessage(field: FieldDescribe): string {
  if (field.type === 'textarea' && field.htmlFormatted === true) {
    return 'Rich text is not editable here — its value is HTML, and this extension builds DOM without innerHTML by design.';
  }
  if (field.type === 'encryptedstring' || field.encrypted === true) {
    return 'Encrypted — the value shown is masked, so writing it back would corrupt the record.';
  }
  if (field.type === 'address' || field.type === 'location') {
    return `Compound ${field.type} fields are not writable as a whole — edit their component fields instead.`;
  }
  if (field.type === 'base64') {
    return 'Binary (base64) fields have no inline editor.';
  }
  return `Fields of type "${field.type}" are not editable here yet.`;
}

// GUARD(test: packages/flow-core/test/record-edit.test.ts::reports a formula field as calculated): the most specific reason wins over a missing permission
export function classifyFieldEditability(
  field: FieldDescribe,
  mode: EditabilityMode = 'update',
): FieldEditability {
  if (field.calculated === true) {
    return {
      editable: false,
      reason: 'formula',
      message: 'Calculated server-side (formula or roll-up summary).',
    };
  }

  if (field.autoNumber === true) {
    return {
      editable: false,
      reason: 'auto-number',
      message: 'Auto-number — Salesforce assigns this value.',
    };
  }

  const permitted = mode === 'create' ? field.createable === true : field.updateable === true;

  if (SYSTEM_FIELD_SET.has(String(field.name ?? '').toLowerCase()) && !permitted) {
    return {
      editable: false,
      reason: 'system',
      message:
        mode === 'create'
          ? 'Maintained by Salesforce and not settable on create.'
          : 'Maintained by Salesforce and not editable.',
    };
  }

  if (!isEditableType(field.type)) {
    return { editable: false, reason: 'unsupported-type', message: unsupportedTypeMessage(field) };
  }

  // GUARD(test: packages/flow-core/test/record-edit.test.ts::excludes a rich-text area even though its type is textarea): a rich-text area has the type textarea
  if (field.type === 'textarea' && field.htmlFormatted === true) {
    return { editable: false, reason: 'unsupported-type', message: unsupportedTypeMessage(field) };
  }

  // GUARD(test: packages/flow-core/test/record-edit.test.ts::excludes an encrypted field whose type looks ordinary): an encrypted field can have the type string
  if (field.encrypted === true) {
    return { editable: false, reason: 'unsupported-type', message: unsupportedTypeMessage(field) };
  }

  if (!permitted) {
    return {
      editable: false,
      reason: 'no-permission',
      message:
        mode === 'create'
          ? 'Not settable on create for you (field-level security or object permissions).'
          : 'Not editable for you (field-level security or object permissions).',
    };
  }

  return { editable: true, type: field.type };
}

export type InputValue = string | boolean | string[];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

// GUARD(test: packages/flow-core/test/record-edit.test.ts::preserves seconds and milliseconds): dropped seconds would change a field nobody edited
function toLocalDateTimeInput(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const base =
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` +
    `T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  const ms = d.getMilliseconds();
  return ms === 0 ? base : `${base}.${String(ms).padStart(3, '0')}`;
}

// GUARD(test: packages/flow-core/test/record-edit.test.ts::date: never parsed through a Date, so it cannot shift a day): a parsed date moves by a day west of UTC
export function formatForInput(field: FieldDescribe, value: unknown): InputValue {
  if (field.type === 'boolean') return value === true || value === 'true';

  if (field.type === 'multipicklist') {
    if (Array.isArray(value)) return value.map((v) => String(v));
    if (typeof value === 'string' && value !== '') return value.split(';');
    return [];
  }

  if (value === null || value === undefined) return '';

  if (field.type === 'date') {
    const s = String(value);
    return s.length >= 10 ? s.slice(0, 10) : s;
  }

  if (field.type === 'datetime') return toLocalDateTimeInput(String(value));

  if (field.type === 'time') {
    // GUARD(test: packages/flow-core/test/record-edit.test.ts::time: the round trip preserves): dropped seconds would change a field nobody edited
    const s = String(value);
    const match = /^(\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?/.exec(s);
    if (!match) return s;
    const ms = (match[4] ?? '').padEnd(3, '0');
    const base = `${match[1]}:${match[2]}:${match[3] ?? '00'}`;
    return ms === '000' ? base : `${base}.${ms}`;
  }

  return String(value);
}

function isBlank(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

// GUARD(test: packages/flow-core/test/record-edit.test.ts::numbers: unparseable text is handed to the org rather than guessed at): the org reports the error on the right field
export function coerceForWire(field: FieldDescribe, value: unknown): unknown {
  if (field.type === 'boolean') return value === true || value === 'true';

  if (field.type === 'multipicklist') {
    if (Array.isArray(value)) {
      const parts = value.map((v) => String(v)).filter((v) => v !== '');
      return parts.length > 0 ? parts.join(';') : null;
    }
    return isBlank(value) ? null : String(value);
  }

  if (isBlank(value)) return null;

  if (NUMERIC_TYPES.has(field.type)) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    const n = Number(String(value).trim());
    return Number.isFinite(n) ? n : String(value).trim();
  }

  if (field.type === 'date') {
    const s = String(value).trim();
    return s.length >= 10 ? s.slice(0, 10) : s;
  }

  if (field.type === 'datetime') {
    const s = String(value).trim();
    const d = new Date(s);
    // GUARD(test: packages/flow-core/test/record-edit.test.ts::datetime: unparseable text is handed to the org rather than guessed at): the org reports the error on the right field
    return Number.isNaN(d.getTime()) ? s : d.toISOString();
  }

  if (field.type === 'time') {
    const s = String(value).trim();
    const match = /^(\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?/.exec(s);
    if (!match) return s;
    const ms = (match[4] ?? '').padEnd(3, '0');
    return `${match[1]}:${match[2]}:${match[3] ?? '00'}.${ms}Z`;
  }

  return String(value);
}

export interface DirtyDiff {
  // GUARD(test: packages/flow-core/test/record-edit.test.ts::keeps the save bar and the PATCH body in agreement for any field name): a field named __proto__ would vanish from the body
  patchBody: Record<string, unknown>;
  changedFieldNames: string[];
}

export interface DescribeLike {
  fields: FieldDescribe[];
}

// GUARD(test: packages/flow-core/test/record-edit.test.ts::a reorder is not a change): Salesforce and the control return the values in different orders
function multipicklistKey(value: unknown): string {
  if (value === null || value === undefined) return '';
  const parts = String(value)
    .split(';')
    .filter((part) => part !== '');
  return [...new Set(parts)].sort().join(';');
}

// GUARD(test: packages/flow-core/test/record-edit.test.ts::omits a field absent from the original): a field hidden from the user would be overwritten with null
export function buildDirtyDiff(
  describe: DescribeLike | null | undefined,
  original: Record<string, unknown>,
  edited: Record<string, unknown>,
): DirtyDiff {
  const patchBody: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const changedFieldNames: string[] = [];

  const fields = describe?.fields;
  if (!Array.isArray(fields)) return { patchBody, changedFieldNames };

  for (const field of fields) {
    // GUARD(test: packages/flow-core/test/record-edit.test.ts::skips a malformed field entry instead of throwing): a save must not stop at a malformed field
    if (!field || typeof field !== 'object' || typeof field.name !== 'string') continue;
    if (!classifyFieldEditability(field, 'update').editable) continue;

    if (!Object.prototype.hasOwnProperty.call(original, field.name)) continue;
    if (original[field.name] === undefined) continue;
    if (!Object.prototype.hasOwnProperty.call(edited, field.name)) continue;

    // GUARD(test: packages/flow-core/test/record-edit.test.ts::datetime: an untouched value in the hour that Los Angeles repeats is not dirty): a local time that occurs twice moves by an hour
    if (formatForInput(field, original[field.name]) === edited[field.name]) continue;

    const before = coerceForWire(field, original[field.name]);
    const after = coerceForWire(field, edited[field.name]);
    if (field.type === 'multipicklist') {
      if (multipicklistKey(before) === multipicklistKey(after)) continue;
    } else if (before === after) {
      continue;
    }

    patchBody[field.name] = after;
    changedFieldNames.push(field.name);
  }

  return { patchBody, changedFieldNames };
}

export interface FieldSaveError {
  field: string;
  message: string;
  errorCode: string;
}

// GUARD(test: packages/flow-core/test/record-edit.test.ts::NOT-rendered field): an error on a hidden field would be lost
export interface BannerSaveError {
  text: string;
  field: string | null;
  errorCode: string;
}

export interface MappedSaveErrors {
  fieldErrors: FieldSaveError[];
  bannerErrors: BannerSaveError[];
}

export function mapSaveErrors(
  details: readonly SalesforceRestErrorDetail[] | null | undefined,
  renderedFieldNames: Iterable<string>,
): MappedSaveErrors {
  const fieldErrors: FieldSaveError[] = [];
  const bannerErrors: BannerSaveError[] = [];
  if (!Array.isArray(details)) return { fieldErrors, bannerErrors };

  const rendered = new Set<string>();
  for (const name of renderedFieldNames ?? []) {
    if (typeof name === 'string') rendered.add(name.toLowerCase());
  }

  for (const detail of details) {
    // GUARD(test: packages/flow-core/test/record-edit.test.ts::skips malformed entries instead of throwing): the error display must not throw
    if (!detail || typeof detail !== 'object') continue;
    const errorCode = typeof detail.errorCode === 'string' ? detail.errorCode : '';
    const message = typeof detail.message === 'string' ? detail.message : '';
    const fields: string[] = Array.isArray(detail.fields)
      ? (detail.fields as unknown[]).filter((f): f is string => typeof f === 'string' && f !== '')
      : [];

    if (fields.length === 0) {
      bannerErrors.push({ text: message, field: null, errorCode });
      continue;
    }

    for (const field of fields) {
      if (rendered.has(field.toLowerCase())) {
        fieldErrors.push({ field, message, errorCode });
      } else {
        bannerErrors.push({ text: `${field}: ${message}`, field, errorCode });
      }
    }
  }

  return { fieldErrors, bannerErrors };
}

/** What a staged clone will POST, and which fields it carries. */
export interface CreateBody {
  /** Null-prototype, for the same reason `DirtyDiff.patchBody` is. */
  body: Record<string, unknown>;
  includedFieldNames: string[];
}

/**
 * Build the POST body for a clone (P4-1 PR-3).
 *
 * A sibling of `buildDirtyDiff` rather than a mode flag on it, because the two
 * answer different questions and share almost nothing. A diff asks "what
 * changed against a baseline", and its FLS guard exists to stop an unreadable
 * field being nulled over; a create has no baseline at all, so every value the
 * form holds is intentional, and the only question is whether Salesforce will
 * accept it on insert. Folding them together would mean one of the two callers
 * reading a filter written for the other.
 *
 * Filters, in order:
 *
 *  1. Editability in `'create'` mode — which asks `createable`, not
 *     `updateable`. That difference is the whole point: `CreatedDate` is
 *     settable on insert in an org with Set Audit Fields enabled and never
 *     settable on update, and an auto-number or formula is settable in neither.
 *  2. A value that is actually present. Blank means "leave it to the org", so
 *     it is omitted rather than sent as null — sending null would override a
 *     field's default value, which is not what an empty box means on a create
 *     form. A `false` boolean and a `0` are values, not blanks.
 */
export function buildCreateBody(
  describe: DescribeLike | null | undefined,
  values: Record<string, unknown>,
): CreateBody {
  const body: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const includedFieldNames: string[] = [];

  const fields = describe?.fields;
  if (!Array.isArray(fields)) return { body, includedFieldNames };

  for (const field of fields) {
    if (!field || typeof field !== 'object' || typeof field.name !== 'string') continue;
    if (!classifyFieldEditability(field, 'create').editable) continue;
    if (!Object.prototype.hasOwnProperty.call(values, field.name)) continue;

    const wire = coerceForWire(field, values[field.name]);
    // GUARD(test: packages/flow-core/test/record-edit.test.ts::omits blanks rather than sending null, so org defaults still apply): null would replace the default value of the org
    if (wire === null || wire === undefined) continue;

    body[field.name] = wire;
    includedFieldNames.push(field.name);
  }

  return { body, includedFieldNames };
}
