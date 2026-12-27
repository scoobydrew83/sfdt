import path from 'path';
import { readDeploySource } from './metadata-registry.js';

export const UNLISTED_CARRIER_TYPES = new Set([
  'AIScoringModelDefinition',
  'AssignmentRules',
  'AutoResponseRules',
  'Bot',
  'CustomObjectTranslation',
  'DigitalExperienceBundle',
  'EscalationRules',
  'ExtDataTranObjectTemplate',
  'Form',
  'ManagedTopics',
  'MatchingRules',
  'MktDataTranObject',
  'SharingRules',
  'Workflow',
  'WorkSkillRouting',
]);

const WILDCARD = '*';

export function comparableName(name) {
  let comparable = String(name);
  try {
    comparable = decodeURIComponent(comparable);
  } catch {
  }
  return comparable.toLowerCase();
}

export const memberKey = (type, name) => `${type}\u0000${comparableName(name)}`;

function packageDirectories(config) {
  const dirs = config?.packageDirectories?.length
    ? config.packageDirectories.map((d) => d.path)
    : [config?.defaultSourcePath || 'force-app'];
  return [...new Set(dirs.filter(Boolean))].map((d) => path.resolve(config._projectRoot, d));
}

function namedMembers(additive) {
  const named = [];
  for (const [type, members] of Object.entries(additive || {})) {
    const names = typeof members === 'string' ? [members] : Array.from(members ?? []);
    for (const name of names) if (name !== WILDCARD) named.push({ type, name });
  }
  return named;
}

const firstLine = (err) => String(err?.message ?? err).split('\n')[0];

export function deploySource(additive, config) {
  const result = { read: false, error: null, members: [], notInSource: new Set(), unreadable: new Map() };
  const named = namedMembers(additive);
  if (!named.length) return { ...result, read: true };
  if (!config?._projectRoot) return { ...result, error: 'no project folder' };
  let source;
  try {
    source = readDeploySource(config._projectRoot, packageDirectories(config), named);
  } catch (err) {
    return { ...result, error: firstLine(err) };
  }
  const byKey = new Map(named.map((m) => [memberKey(m.type, m.name), m]));
  const inSource = new Set();
  for (const component of source.found) {
    const own = memberKey(component.type, component.name);
    if (byKey.has(own)) inSource.add(own);
    const carrier = component.parent ? byKey.get(memberKey(component.parent.type, component.parent.name)) : null;
    if (!carrier) continue;
    inSource.add(memberKey(carrier.type, carrier.name));
    if (UNLISTED_CARRIER_TYPES.has(carrier.type) || !component.sentOnItsOwn) continue;
    result.members.push({ type: component.type, name: component.name, carrier: `${carrier.type}:${carrier.name}` });
  }
  for (const key of byKey.keys()) if (!inSource.has(key)) result.notInSource.add(key);
  for (const parent of source.unreadable) result.unreadable.set(memberKey(parent.type, parent.name), parent.message);
  return { ...result, read: true };
}
