/**
 * Components that have no file of their own in source format.
 *
 * The Salesforce CLI writes them into the one file of their parent: every
 * CustomLabel into `CustomLabels.labels-meta.xml`, every WorkflowAlert of an
 * object into that object's `.workflow-meta.xml`. What a retrieve writes there
 * is what the SAME request returned (a labels file in a package directory is the
 * exception: it is read, added to and written again). So two requests that each
 * name some components of one file must not both write it: the later write
 * replaces the earlier one, and for a labels file it does when both have read the
 * file before either wrote it.
 *
 * Below are the child types of every parent that
 * @salesforce/source-deploy-retrieve 13.14.5 does not take apart
 * (lib/src/registry/metadataRegistry.json: parents with `children` and no
 * strategy, or the transformer `nonDecomposed`), with the XML element that holds
 * one component in the parent's file. The registry gives no such element for the
 * types with `null`: they are kept together like the others, and nothing can be
 * found in their file. Child types with files of their own (CustomField,
 * BotVersion, ...) are not here.
 */
const PARENTS = {
  CustomLabels: { CustomLabel: 'labels' },
  Workflow: {
    WorkflowAlert: 'alerts',
    WorkflowFieldUpdate: 'fieldUpdates',
    WorkflowFlowAction: 'flowActions',
    WorkflowKnowledgePublish: 'knowledgePublishes',
    WorkflowOutboundMessage: 'outboundMessages',
    WorkflowRule: 'rules',
    WorkflowSend: 'send',
    WorkflowTask: 'tasks',
  },
  SharingRules: {
    SharingCriteriaRule: 'sharingCriteriaRules',
    SharingGuestRule: 'sharingGuestRules',
    SharingOwnerRule: 'sharingOwnerRules',
    SharingTerritoryRule: 'sharingTerritoryRules',
  },
  MatchingRules: { MatchingRule: 'matchingRules' },
  AssignmentRules: { AssignmentRule: 'assignmentRule' },
  AutoResponseRules: { AutoResponseRule: 'autoResponseRule' },
  EscalationRules: { EscalationRule: 'escalationRule' },
  AIScoringModelDefinition: { AIScoringModelDefVersion: 'aiScoringModelDefVersions' },
  ExtDataTranObjectTemplate: { extDataTranFieldTemplate: null },
  Form: { FormSection: null },
  ManagedTopics: { ManagedTopic: null },
  MktDataTranObject: { MktDataTranField: null },
  WorkSkillRouting: { WorkSkillRoutingAttribute: null },
};

const PARENT_OF = new Map(
  Object.entries(PARENTS).flatMap(([parent, children]) => Object.keys(children).map((child) => [child, parent])),
);

const LABELS = 'CustomLabels';

/** A name the org lists percent-encoded may come back decoded, or the other way round. */
export const decodedName = (name) => {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};

/**
 * The parent whose file holds a component, as `Type:Name`; for such a parent,
 * itself. null for a component of any other type.
 *
 * @param {string} type
 * @param {string} name - `Label` for a label, else `<parent>.<name>`
 */
export function sharedFileOf(type, name) {
  if (Object.hasOwn(PARENTS, type)) return type === LABELS ? `${LABELS}:${LABELS}` : `${type}:${decodedName(name)}`;
  const parent = PARENT_OF.get(type);
  if (!parent) return null;
  return parent === LABELS ? `${LABELS}:${LABELS}` : `${parent}:${decodedName(name.split('.')[0])}`;
}

export function wholeFileOf(member) {
  const [type, ...rest] = member.split(':');
  const parent = [...PARENT_OF].find(([part]) => part.toLowerCase() === type.toLowerCase())?.[1];
  if (!parent || parent === LABELS) return member;
  return rest.length > 0 ? `${parent}:${rest.join(':').split('.')[0]}` : parent;
}

/** Whether a component of this type is written into the file of a parent. */
export const hasNoFileOfItsOwn = (type) => PARENT_OF.has(type);

/** Whether `componentsInSharedFile` can find a component of this type in the file of its parent. */
export const canBeFoundInSharedFile = (type) => Boolean(PARENTS[PARENT_OF.get(type)]?.[type]);

const xmlDecoded = (text) =>
  text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/**
 * The components that a parent's file holds, as `Type:Name` with the name
 * decoded.
 *
 * @param {string} parent - `Type:Name` of the parent (`sharedFileOf`)
 * @param {string} xml - the text of its file
 * @returns {Set<string>|null} null when the text is not a file of that parent type
 */
export function componentsInSharedFile(parent, xml) {
  const [parentType, ...rest] = parent.split(':');
  if (!new RegExp(`<${parentType}[\\s/>]`).test(xml)) return null;
  const prefix = parentType === LABELS ? '' : `${rest.join(':')}.`;
  const found = new Set();
  for (const [type, element] of Object.entries(PARENTS[parentType])) {
    if (!element) continue;
    for (const [, body] of xml.matchAll(new RegExp(`<${element}>([\\s\\S]*?)</${element}>`, 'g'))) {
      const name = /<fullName>([^<]*)<\/fullName>/.exec(body)?.[1];
      if (name) found.add(`${type}:${decodedName(prefix + xmlDecoded(name))}`);
    }
  }
  return found;
}
