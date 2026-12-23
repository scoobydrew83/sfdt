import path from 'path';
import fs from 'fs-extra';

/**
 * The members a manifest deploy takes along without naming them.
 *
 * `sf project deploy start --manifest` reads the project's source: with
 * CustomObject:Foo__c in the manifest it also deploys every child the project
 * holds for that object (fields, record types, …), and with CustomLabels every
 * label in the file. Checked with the source-deploy-retrieve of sf 2.161.16 by
 * converting such a manifest. The child types and suffixes are those of its
 * metadataRegistry.json.
 */

const OBJECT_CHILD_SUFFIXES = {
  businessProcess: 'BusinessProcess',
  compactLayout: 'CompactLayout',
  field: 'CustomField',
  fieldSet: 'FieldSet',
  index: 'Index',
  listView: 'ListView',
  recordType: 'RecordType',
  sharingReason: 'SharingReason',
  validationRule: 'ValidationRule',
  webLink: 'WebLink',
};

/**
 * Other types whose members hold members of their own (the registry's
 * `children`), which nothing here lists one by one.
 */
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

function sourceRoots(config) {
  const dirs = config?.packageDirectories?.length
    ? config.packageDirectories.map((d) => d.path)
    : [config?.defaultSourcePath || 'force-app'];
  return [...new Set(dirs.filter(Boolean))].map((d) => path.resolve(config._projectRoot, d));
}

/** Every file under `dir`; a directory that is not there has none, any other error is thrown. */
async function walk(dir, visit) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, visit);
    else await visit(full);
  }
}

function labelNames(xml) {
  const blocks = xml.replace(/<!--[\s\S]*?-->/g, '').match(/<labels>[\s\S]*?<\/labels>/g) || [];
  return blocks.map((b) => b.match(/<fullName>\s*([^<]+?)\s*<\/fullName>/)?.[1]).filter(Boolean);
}

/**
 * The members the additive part of a delta carries along, read from the
 * working tree (what sf deploys).
 *
 * @param {Record<string, string[]>} additive
 * @param {object} config needs `_projectRoot`; without it nothing can be read
 * @returns {Promise<{ members: Array<{type: string, name: string, carrier: string}>, error: string|null }>}
 *   `error` when the source could not be read, so the list may be short.
 */
export async function carriedMembers(additive, config) {
  const objects = new Map([...(additive?.CustomObject ?? [])].map((name) => [name.toLowerCase(), name]));
  const withLabels = [...(additive?.CustomLabels ?? [])].length > 0;
  if (!objects.size && !withLabels) return { members: [], error: null };
  if (!config?._projectRoot) return { members: [], error: 'no project folder' };
  const members = [];
  try {
    for (const root of sourceRoots(config)) {
      await walk(root, async (file) => {
        if (withLabels && file.endsWith('.labels-meta.xml')) {
          for (const name of labelNames(await fs.readFile(file, 'utf-8'))) {
            members.push({ type: 'CustomLabel', name, carrier: 'CustomLabels:CustomLabels' });
          }
          return;
        }
        // …/objects/<Object>/<folder>/<Child>.<suffix>-meta.xml
        const child = path.basename(file).match(/^(.+)\.(\w+)-meta\.xml$/);
        const type = child && Object.hasOwn(OBJECT_CHILD_SUFFIXES, child[2]) ? OBJECT_CHILD_SUFFIXES[child[2]] : null;
        if (!type) return;
        const object = objects.get(path.basename(path.dirname(path.dirname(file))).toLowerCase());
        if (object) members.push({ type, name: `${object}.${child[1]}`, carrier: `CustomObject:${object}` });
      });
    }
  } catch (err) {
    return { members, error: err.message };
  }
  return { members, error: null };
}
