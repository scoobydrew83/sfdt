import { METADATA_TYPE_REGISTRY, escapeSoql } from '@sfdt/flow-core';

export const DEPENDENCY_ROW_CAP = 2000;
const BATCH_SIZE = 200;
const REPORTS_NOTE = 'Salesforce leaves reports out of this data, so report dependencies are not checked.';
const EDGE_FIELDS =
  'MetadataComponentId, RefMetadataComponentId, RefMetadataComponentName, ' +
  'RefMetadataComponentNamespace, RefMetadataComponentType';

const RESOLVABLE = new Map(METADATA_TYPE_REGISTRY.filter((t) => t.resolve).map((t) => [t.type, t.resolve]));

export function parseManifestTypes(xml) {
  const types = new Map();
  for (const [, block] of xml.matchAll(/<types>([\s\S]*?)<\/types>/g)) {
    const type = block.match(/<name>([^<]+)<\/name>/)?.[1].trim();
    if (!type) continue;
    const members = types.get(type) ?? new Set();
    for (const [, member] of block.matchAll(/<members>([^<]+)<\/members>/g)) members.add(member.trim());
    if (members.size > 0) types.set(type, members);
  }
  return types;
}

function batchesOf(items) {
  const batches = [];
  for (let start = 0; start < items.length; start += BATCH_SIZE) batches.push(items.slice(start, start + BATCH_SIZE));
  return batches;
}

const quoted = (values) => values.map((value) => `'${escapeSoql(value)}'`).join(',');
const shortName = (name) => name.split('.').pop();
const withoutSuffix = (name) => name.replace(/__[a-z]+$/i, '');
const fieldFullName = (row) => `${row.EntityDefinition?.QualifiedApiName}.${row.DeveloperName}__c`;

async function resolveType(runQuery, type, members) {
  const { object, nameField } = RESOLVABLE.get(type);
  const isField = type === 'CustomField';
  const extra = isField ? ', EntityDefinition.QualifiedApiName' : type === 'Flow' ? ', ActiveVersionId, LatestVersionId' : '';
  const select = `SELECT Id, ${nameField}${extra} FROM ${object} WHERE NamespacePrefix = null`;
  const wanted = [...members].filter((member) => member !== '*');
  const lookups = isField ? [...new Set(wanted.map((name) => withoutSuffix(shortName(name))))] : wanted;

  const queries = members.has('*') && !isField
    ? [select]
    : batchesOf(lookups).map((names) => `${select} AND ${nameField} IN (${quoted(names)})`);

  const components = [];
  for (const soql of queries) {
    for (const row of await runQuery(soql)) {
      const name = isField ? fieldFullName(row) : row[nameField];
      if (!members.has('*') && !members.has(name)) continue;
      components.push({ name, ids: [row.Id, row.ActiveVersionId, row.LatestVersionId].filter(Boolean) });
    }
  }
  const found = new Set(components.map((component) => component.name));
  return { components, absent: wanted.filter((name) => !found.has(name)) };
}

async function readEdges(runQuery, ids) {
  const edges = [];
  let cutOff = false;
  const pending = batchesOf(ids);
  while (pending.length > 0) {
    const batch = pending.shift();
    const rows = await runQuery(
      `SELECT ${EDGE_FIELDS} FROM MetadataComponentDependency WHERE MetadataComponentId IN (${quoted(batch)})`,
    );
    if (rows.length >= DEPENDENCY_ROW_CAP && batch.length > 1) {
      const middle = Math.ceil(batch.length / 2);
      pending.push(batch.slice(0, middle), batch.slice(middle));
      continue;
    }
    if (rows.length >= DEPENDENCY_ROW_CAP) cutOff = true;
    edges.push(...rows);
  }
  return { edges, cutOff };
}

function isFieldOfManifestObject(types, { object }) {
  const objects = types.get('CustomObject');
  const isCustom = /__[a-z]+$/i.test(object ?? '');
  return !!objects && (objects.has(object) || (isCustom && objects.has('*')));
}

function isInManifest(types, type, name) {
  if (type === 'CustomLabel' && types.has('CustomLabels')) return true;
  const members = types.get(type === 'FlowDefinition' ? 'Flow' : type);
  if (!members) return false;
  if (members.has('*') || members.has(name)) return true;
  return [...members].some((member) => shortName(member) === name
    || (type === 'CustomObject' && withoutSuffix(member) === name));
}

async function nameFields(runQuery, edges) {
  const ids = new Set(edges.filter((e) => e.RefMetadataComponentType === 'CustomField').map((e) => e.RefMetadataComponentId));
  const names = new Map();
  for (const batch of batchesOf([...ids])) {
    const rows = await runQuery(
      `SELECT Id, DeveloperName, EntityDefinition.QualifiedApiName FROM CustomField WHERE Id IN (${quoted(batch)})`,
    );
    for (const row of rows) names.set(row.Id, { name: fieldFullName(row), object: row.EntityDefinition?.QualifiedApiName });
  }
  return names;
}

export async function checkManifestDependencies(xml, runQuery) {
  const types = parseManifestTypes(xml);
  if (types.size === 0) return { status: 'pass', missing: [], notes: [] };

  const nameById = new Map();
  const absent = [];
  for (const [type, members] of types) {
    if (!RESOLVABLE.has(type)) continue;
    const resolved = await resolveType(runQuery, type, members);
    absent.push(...resolved.absent);
    for (const { name, ids } of resolved.components) for (const id of ids) nameById.set(id, name);
  }

  const { edges, cutOff } = await readEdges(runQuery, [...nameById.keys()]);
  const outside = edges.filter((edge) => !nameById.has(edge.RefMetadataComponentId)
    && !edge.RefMetadataComponentNamespace
    && !/^Standard/.test(edge.RefMetadataComponentType));
  const fields = await nameFields(runQuery, outside);

  const missing = new Map();
  for (const edge of outside) {
    const type = edge.RefMetadataComponentType;
    const field = fields.get(edge.RefMetadataComponentId);
    const name = field?.name ?? edge.RefMetadataComponentName;
    if (!name || isInManifest(types, type, name)) continue;
    if (field && isFieldOfManifestObject(types, field)) continue;
    const key = `${type}:${name}`;
    const entry = missing.get(key) ?? { name, type, referencedBy: [] };
    const source = nameById.get(edge.MetadataComponentId);
    if (source && !entry.referencedBy.includes(source)) entry.referencedBy.push(source);
    missing.set(key, entry);
  }

  const uncheckedTypes = [...types.keys()].filter((type) => !RESOLVABLE.has(type));
  const notes = [];
  if (absent.length > 0) {
    const shown = absent.slice(0, 5).join(', ') + (absent.length > 5 ? ', …' : '');
    notes.push(`Not checked, because the org does not have them yet: ${absent.length} component(s) (${shown}).`);
  }
  if (uncheckedTypes.length > 0) notes.push(`Not checked: what these types use: ${uncheckedTypes.join(', ')}.`);
  if (cutOff) notes.push(`Incomplete: Salesforce returns at most ${DEPENDENCY_ROW_CAP} dependencies for one component.`);
  notes.push(REPORTS_NOTE);

  const nothingChecked = nameById.size === 0;
  const status = missing.size > 0 || cutOff || absent.length > 0 || nothingChecked ? 'warn' : 'pass';
  return { status, missing: [...missing.values()], notes };
}
