import { describe, it, expect } from 'vitest';
import {
  getMetadataType,
  getMemberName,
  parseDiffToMetadata,
  parseNameStatus,
  unmappedFilesError,
  renderPackageXml,
  countMembers,
} from '../src/lib/metadata-mapper.js';
import { holdsInFileMembers } from '../src/lib/metadata-registry.js';

describe('getMetadataType', () => {
  it('maps .cls files to ApexClass', () => {
    expect(getMetadataType('force-app/main/default/classes/AccountHelper.cls')).toBe('ApexClass');
    expect(getMetadataType('force-app/main/default/classes/AccountHelper.cls-meta.xml')).toBe(
      'ApexClass',
    );
  });

  it('maps .trigger files to ApexTrigger', () => {
    expect(getMetadataType('force-app/main/default/triggers/AccountTrigger.trigger')).toBe(
      'ApexTrigger',
    );
  });

  it('maps flow metadata', () => {
    expect(getMetadataType('force-app/main/default/flows/MyFlow.flow-meta.xml')).toBe('Flow');
  });

  it('maps field metadata to CustomField', () => {
    expect(
      getMetadataType(
        'force-app/main/default/objects/Account/fields/Custom__c.field-meta.xml',
      ),
    ).toBe('CustomField');
  });

  it('maps LWC by directory pattern', () => {
    expect(getMetadataType('force-app/main/default/lwc/myComponent/myComponent.js')).toBe(
      'LightningComponentBundle',
    );
  });

  it('maps Aura by directory pattern', () => {
    expect(getMetadataType('force-app/main/default/aura/myAura/myAura.cmp')).toBe(
      'AuraDefinitionBundle',
    );
  });

  it('returns SKIP for __tests__ files', () => {
    expect(
      getMetadataType(
        'force-app/main/default/lwc/myComponent/__tests__/myComponent.test.js',
      ),
    ).toBe('SKIP');
  });

  it('returns UNKNOWN for unrecognised files', () => {
    expect(getMetadataType('README.md')).toBe('UNKNOWN');
  });

  it('returns UNKNOWN for null/empty input', () => {
    expect(getMetadataType(null)).toBe('UNKNOWN');
    expect(getMetadataType('')).toBe('UNKNOWN');
  });

  it('maps permissionset metadata', () => {
    expect(
      getMetadataType('force-app/main/default/permissionsets/MyPerm.permissionset-meta.xml'),
    ).toBe('PermissionSet');
  });

  it('maps layout metadata', () => {
    expect(getMetadataType('force-app/main/default/layouts/Account-My Layout.layout-meta.xml')).toBe('Layout');
  });

  it('maps ApexPage (.page-meta.xml)', () => {
    expect(getMetadataType('force-app/main/default/pages/MyPage.page-meta.xml')).toBe('ApexPage');
  });

  it('maps ApexComponent (.component-meta.xml)', () => {
    expect(getMetadataType('force-app/main/default/components/MyComp.component-meta.xml')).toBe('ApexComponent');
  });

  it('maps EmailTemplate (.email-meta.xml)', () => {
    expect(getMetadataType('force-app/main/default/email/MyTemplate.email-meta.xml')).toBe('EmailTemplate');
  });

  it('maps CustomApplication (.app-meta.xml)', () => {
    expect(getMetadataType('force-app/main/default/applications/MyApp.app-meta.xml')).toBe('CustomApplication');
  });

  it('maps CustomTab (.tab-meta.xml)', () => {
    expect(getMetadataType('force-app/main/default/tabs/MyTab.tab-meta.xml')).toBe('CustomTab');
  });

  it('maps CustomLabels (.labels-meta.xml)', () => {
    expect(getMetadataType('force-app/main/default/labels/CustomLabels.labels-meta.xml')).toBe('CustomLabels');
  });

  it('maps LightningComponentBundle via .lwc-meta.xml', () => {
    expect(getMetadataType('force-app/main/default/lwc/myComp/myComp.lwc-meta.xml')).toBe('LightningComponentBundle');
  });

  it('does not invent a CustomMetadata suffix: the registry knows .md-meta.xml only', () => {
    expect(getMetadataType('force-app/main/default/customMetadata/MyType.MyRecord.customMetadata-meta.xml')).toBe('UNKNOWN');
    expect(getMetadataType('force-app/main/default/customMetadata/MyType.MyRecord.md-meta.xml')).toBe('CustomMetadata');
  });

  it('maps CustomMetadata via .md-meta.xml', () => {
    expect(getMetadataType('force-app/main/default/customMetadata/Foo.md-meta.xml')).toBe('CustomMetadata');
  });

  it('maps ExternalServiceRegistration', () => {
    expect(getMetadataType('force-app/main/default/externalServiceRegistrations/MyESR.externalServiceRegistration-meta.xml')).toBe('ExternalServiceRegistration');
  });

  it('maps ValidationRule', () => {
    expect(getMetadataType('force-app/main/default/objects/Account/validationRules/MyRule.validationRule-meta.xml')).toBe('ValidationRule');
  });

  it('maps RecordType', () => {
    expect(getMetadataType('force-app/main/default/objects/Account/recordTypes/MyType.recordType-meta.xml')).toBe('RecordType');
  });

  it('maps Workflow', () => {
    expect(getMetadataType('force-app/main/default/workflows/Account.workflow-meta.xml')).toBe('Workflow');
  });

  it('maps QuickAction', () => {
    expect(getMetadataType('force-app/main/default/quickActions/MyAction.quickAction-meta.xml')).toBe('QuickAction');
  });

  it('maps GlobalValueSet', () => {
    expect(getMetadataType('force-app/main/default/globalValueSets/MyValueSet.globalValueSet-meta.xml')).toBe('GlobalValueSet');
  });

  it('maps StaticResource', () => {
    expect(getMetadataType('force-app/main/default/staticresources/MyResource.staticresource-meta.xml')).toBe('StaticResource');
  });

  it('maps Profile', () => {
    expect(getMetadataType('force-app/main/default/profiles/Admin.profile-meta.xml')).toBe('Profile');
  });

  it('maps Role', () => {
    expect(getMetadataType('force-app/main/default/roles/CEO.role-meta.xml')).toBe('Role');
  });

  it('maps Group', () => {
    expect(getMetadataType('force-app/main/default/groups/MyGroup.group-meta.xml')).toBe('Group');
  });

  it('maps Queue', () => {
    expect(getMetadataType('force-app/main/default/queues/SupportQueue.queue-meta.xml')).toBe('Queue');
  });

  it('maps FlexiPage', () => {
    expect(getMetadataType('force-app/main/default/flexipages/MyPage.flexipage-meta.xml')).toBe('FlexiPage');
  });

  it('maps CustomObject (.object-meta.xml)', () => {
    expect(getMetadataType('force-app/main/default/objects/Account/Account.object-meta.xml')).toBe('CustomObject');
  });

  it('maps ApexTrigger via .trigger-meta.xml', () => {
    expect(getMetadataType('force-app/main/default/triggers/MyTrigger.trigger-meta.xml')).toBe('ApexTrigger');
  });
});

describe('getMetadataType — Agentforce agent metadata (Summer \'26)', () => {
  const base = 'force-app/main/default';
  const cases = [
    [`${base}/bots/SupportAgent/SupportAgent.bot-meta.xml`, 'Bot'],
    [`${base}/bots/SupportAgent/v1.botVersion-meta.xml`, 'BotVersion'],
    [`${base}/genAiPlanners/MyPlanner.genAiPlanner-meta.xml`, 'GenAiPlanner'],
    [`${base}/genAiPlannerBundles/MyBundle/MyBundle.genAiPlannerBundle-meta.xml`, 'GenAiPlannerBundle'],
    [`${base}/genAiPlugins/MyTopic.genAiPlugin-meta.xml`, 'GenAiPlugin'],
    [`${base}/genAiFunctions/MyAction/MyAction.genAiFunction-meta.xml`, 'GenAiFunction'],
    [`${base}/genAiPromptTemplates/MyTemplate.genAiPromptTemplate-meta.xml`, 'GenAiPromptTemplate'],
    [`${base}/aiEvaluationDefinitions/MyEval.aiEvaluationDefinition-meta.xml`, 'AiEvaluationDefinition'],
    [`${base}/aiAuthoringBundles/MyAgent/MyAgent.bundle-meta.xml`, 'AiAuthoringBundle'],
    [`${base}/aiAuthoringBundles/MyAgent/MyAgent.agent`, 'AiAuthoringBundle'],
  ];
  it.each(cases)('%s → %s', (filePath, expected) => {
    expect(getMetadataType(filePath)).toBe(expected);
  });

  it('does not confuse GenAiPlanner with GenAiPlannerBundle', () => {
    expect(getMetadataType(`${base}/genAiPlanners/P.genAiPlanner-meta.xml`)).toBe('GenAiPlanner');
    expect(getMetadataType(`${base}/genAiPlannerBundles/B/B.genAiPlannerBundle-meta.xml`)).toBe('GenAiPlannerBundle');
  });
});

describe('getMemberName', () => {
  it('strips suffixes for standard types', () => {
    expect(
      getMemberName('force-app/main/default/classes/AccountHelper.cls', 'ApexClass'),
    ).toBe('AccountHelper');
    expect(
      getMemberName(
        'force-app/main/default/classes/AccountHelper.cls-meta.xml',
        'ApexClass',
      ),
    ).toBe('AccountHelper');
  });

  it('returns Object.Field for CustomField', () => {
    expect(
      getMemberName(
        'force-app/main/default/objects/Account/fields/Custom__c.field-meta.xml',
        'CustomField',
      ),
    ).toBe('Account.Custom__c');
  });

  it('returns folder name for LWC bundles', () => {
    expect(
      getMemberName(
        'force-app/main/default/lwc/myComponent/myComponent.js',
        'LightningComponentBundle',
      ),
    ).toBe('myComponent');
  });

  it('returns folder name for Aura bundles', () => {
    expect(
      getMemberName(
        'force-app/main/default/aura/myAuraComp/myAuraComp.cmp',
        'AuraDefinitionBundle',
      ),
    ).toBe('myAuraComp');
  });

  it('handles CustomField with no matching object path gracefully', () => {
    const result = getMemberName('fields/Custom__c.field-meta.xml', 'CustomField');
    expect(result).toBe('Custom__c');
  });

  it('strips .flow-meta.xml suffix', () => {
    expect(getMemberName('flows/MyFlow.flow-meta.xml', 'Flow')).toBe('MyFlow');
  });

  it('strips .permissionset-meta.xml suffix', () => {
    expect(getMemberName('permissionsets/MyPerm.permissionset-meta.xml', 'PermissionSet')).toBe('MyPerm');
  });

  it('strips agent metadata suffixes to the component name', () => {
    const b = 'force-app/main/default';
    expect(getMemberName(`${b}/bots/SupportAgent/SupportAgent.bot-meta.xml`, 'Bot')).toBe('SupportAgent');
    expect(getMemberName(`${b}/genAiPlanners/P.genAiPlanner-meta.xml`, 'GenAiPlanner')).toBe('P');
    expect(getMemberName(`${b}/genAiPlannerBundles/B/B.genAiPlannerBundle-meta.xml`, 'GenAiPlannerBundle')).toBe('B');
    expect(getMemberName(`${b}/genAiPlugins/T.genAiPlugin-meta.xml`, 'GenAiPlugin')).toBe('T');
    expect(getMemberName(`${b}/genAiFunctions/F/F.genAiFunction-meta.xml`, 'GenAiFunction')).toBe('F');
    expect(getMemberName(`${b}/aiEvaluationDefinitions/E.aiEvaluationDefinition-meta.xml`, 'AiEvaluationDefinition')).toBe('E');
  });

  it('returns Bot.Version for BotVersion', () => {
    expect(
      getMemberName('force-app/main/default/bots/SupportAgent/v1.botVersion-meta.xml', 'BotVersion'),
    ).toBe('SupportAgent.v1');
    expect(getMemberName('v1.botVersion-meta.xml', 'BotVersion')).toBe('v1');
  });

  it('returns the bundle folder name for AiAuthoringBundle', () => {
    expect(
      getMemberName('force-app/main/default/aiAuthoringBundles/MyAgent/MyAgent.agent', 'AiAuthoringBundle'),
    ).toBe('MyAgent');
  });
});

describe('parseDiffToMetadata', () => {
  it('parses additive and destructive entries', () => {
    const diff = [
      'A\tforce-app/main/default/classes/AccountHelper.cls',
      'A\tforce-app/main/default/classes/AccountHelper.cls-meta.xml',
      'M\tforce-app/main/default/flows/MyFlow.flow-meta.xml',
      'D\tforce-app/main/default/classes/OldService.cls',
      'D\tforce-app/main/default/classes/OldService.cls-meta.xml',
    ].join('\n');

    const result = parseDiffToMetadata(diff);

    expect(result.additive.ApexClass).toEqual(['AccountHelper']);
    expect(result.additive.Flow).toEqual(['MyFlow']);
    expect(result.destructive.ApexClass).toEqual(['OldService']);
  });

  it('deduplicates LWC bundle members', () => {
    const diff = [
      'A\tforce-app/main/default/lwc/myLwc/myLwc.js',
      'A\tforce-app/main/default/lwc/myLwc/myLwc.html',
      'A\tforce-app/main/default/lwc/myLwc/myLwc.css',
    ].join('\n');

    const result = parseDiffToMetadata(diff);
    expect(result.additive.LightningComponentBundle).toEqual(['myLwc']);
  });

  it('populates unknown list for unmapped files', () => {
    const diff = 'A\tforce-app/main/default/somethingNew/file.xyz';
    const result = parseDiffToMetadata(diff);
    expect(result.unknown).toContain('force-app/main/default/somethingNew/file.xyz');
  });

  it('returns empty maps for empty input', () => {
    const result = parseDiffToMetadata('');
    expect(result.additive).toEqual({});
    expect(result.destructive).toEqual({});
    expect(result.unknown).toEqual([]);
  });

  it('handles rename status lines (R100)', () => {
    const diff = 'R100\tforce-app/main/default/classes/Old.cls\tforce-app/main/default/classes/New.cls';
    const result = parseDiffToMetadata(diff);
    expect(result.additive.ApexClass).toEqual(['New']);
    expect(result.destructive.ApexClass).toEqual(['Old']);
  });

  it('returns empty maps for null/undefined input', () => {
    const result = parseDiffToMetadata(null);
    expect(result.additive).toEqual({});
    expect(result.destructive).toEqual({});
    expect(result.unknown).toEqual([]);
  });

  it('skips __tests__ files in diff output', () => {
    const diff = 'A\tforce-app/main/default/lwc/myComp/__tests__/myComp.test.js';
    const result = parseDiffToMetadata(diff);
    expect(result.additive).toEqual({});
    expect(result.unknown).toEqual([]);
  });

  it('I153: a scope is a list of folders, and a file under none of them is named in outOfScope', () => {
    const diff = [
      'A\tforce-app/main/default/classes/InApp.cls',
      'A\tpkg2/main/default/classes/InSecond.cls',
      'A\tpkg/main/default/classes/InPkg.cls',
      'A\tpkg2-extra/main/default/classes/Beside.cls',
      'A\tx/force-app/main/default/classes/Nested.cls',
      'D\tdocs/pkg2/main/default/classes/Mentioned.cls',
    ].join('\n');

    const result = parseDiffToMetadata(diff, { scope: ['force-app', 'pkg2'] });
    expect(result.additive).toEqual({ ApexClass: ['InApp', 'InSecond'] });
    expect(result.destructive).toEqual({});
    expect(result.outOfScope).toEqual([
      'pkg/main/default/classes/InPkg.cls',
      'pkg2-extra/main/default/classes/Beside.cls',
      'x/force-app/main/default/classes/Nested.cls',
      'docs/pkg2/main/default/classes/Mentioned.cls',
    ]);
  });

  it('I153: a scope folder may end in a slash, and "." is the whole project', () => {
    const diff = 'A\tpkg2/main/default/classes/InSecond.cls\nA\tmain/default/classes/AtRoot.cls';
    expect(parseDiffToMetadata(diff, { scope: ['pkg2/'] }).additive).toEqual({ ApexClass: ['InSecond'] });
    expect(parseDiffToMetadata(diff, { scope: ['pkg2/'] }).outOfScope).toEqual(['main/default/classes/AtRoot.cls']);
    const whole = parseDiffToMetadata(diff, { scope: ['.'] });
    expect(whole.additive).toEqual({ ApexClass: ['AtRoot', 'InSecond'] });
    expect(whole.outOfScope).toEqual([]);
  });

  it('I153: without a scope every changed file counts, and outOfScope is empty', () => {
    const diff = 'A\tsome/other/path/classes/Anywhere.cls';
    const result = parseDiffToMetadata(diff);
    expect(result.additive).toEqual({ ApexClass: ['Anywhere'] });
    expect(result.outOfScope).toEqual([]);
    expect(parseDiffToMetadata('').outOfScope).toEqual([]);
  });

  it('I153: a move between two folders of the scope redeploys the component and deletes nothing', () => {
    const diff = [
      'R100\tforce-app/main/default/classes/Moved.cls\tpkg2/main/default/classes/Moved.cls',
      'R100\tforce-app/main/default/classes/Moved.cls-meta.xml\tpkg2/main/default/classes/Moved.cls-meta.xml',
      'D\tpkg2/main/default/classes/Gone.cls',
      'D\tpkg2/main/default/classes/Gone.cls-meta.xml',
    ].join('\n');
    const result = parseDiffToMetadata(diff, { scope: ['force-app', 'pkg2'] });
    expect(result.additive).toEqual({ ApexClass: ['Moved'] });
    expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
    expect(result.outOfScope).toEqual([]);
  });

  it('I153: a move out of the scope names the new path as out of scope and judges the old one', () => {
    const diff = 'R100\tpkg2/main/default/classes/Left.cls\tarchive/classes/Left.cls';
    const result = parseDiffToMetadata(diff, { scope: ['pkg2'] });
    expect(result.additive).toEqual({});
    expect(result.destructive).toEqual({ ApexClass: ['Left'] });
    expect(result.outOfScope).toEqual(['archive/classes/Left.cls']);
  });

  it('handles lines without a tab separator gracefully', () => {
    const diff = 'malformed line with no tab';
    const result = parseDiffToMetadata(diff);
    expect(result.additive).toEqual({});
    expect(result.unknown).toEqual([]);
  });

  it('groups multiple deleted members under destructive type', () => {
    const diff = [
      'D\tforce-app/main/default/classes/AlphaService.cls',
      'D\tforce-app/main/default/classes/BetaService.cls',
    ].join('\n');
    const result = parseDiffToMetadata(diff);
    expect(result.destructive.ApexClass).toEqual(['AlphaService', 'BetaService']);
  });
});

describe('renderPackageXml', () => {
  it('writes a name as text, so a file name cannot add another member', () => {
    const name = 'X</members><members>Payroll__c & Co';
    const xml = renderPackageXml({ Report: [name] }, '61.0');
    expect(xml.match(/<members>/g)).toHaveLength(1);
    expect(xml).toContain('<members>X&lt;/members&gt;&lt;members&gt;Payroll__c &amp; Co</members>');
  });

  it('generates valid XML with sorted types and members', () => {
    const xml = renderPackageXml(
      {
        Flow: ['MyFlow'],
        ApexClass: ['Zebra', 'Alpha'],
      },
      '63.0',
    );

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<name>ApexClass</name>');
    expect(xml).toContain('<name>Flow</name>');
    expect(xml).toContain('<version>63.0</version>');

    const classPos = xml.indexOf('ApexClass');
    const flowPos = xml.indexOf('Flow');
    expect(classPos).toBeLessThan(flowPos);

    const alphaPos = xml.indexOf('Alpha');
    const zebraPos = xml.indexOf('Zebra');
    expect(alphaPos).toBeLessThan(zebraPos);
  });

  it('U012: defaults to the api-version registry value, not 63.0', async () => {
    const { CURRENT_API_VERSION } = await import('./helpers/current-api-version.js');
    const xml = renderPackageXml({ ApexClass: ['Foo'] });
    expect(xml).toContain(`<version>${CURRENT_API_VERSION}</version>`);
  });

  it('wraps members in <members> tags', () => {
    const xml = renderPackageXml({ Flow: ['MyFlow'] }, '61.0');
    expect(xml).toContain('<members>MyFlow</members>');
  });

  it('renders the Package xmlns attribute', () => {
    const xml = renderPackageXml({}, '61.0');
    expect(xml).toContain('xmlns="http://soap.sforce.com/2006/04/metadata"');
  });

  it('handles empty metadata map without crashing', () => {
    const xml = renderPackageXml({}, '61.0');
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<version>61.0</version>');
  });
});

describe('countMembers', () => {
  it('sums members across all types', () => {
    expect(countMembers({ ApexClass: ['A', 'B'], Flow: ['F1'] })).toBe(3);
  });

  it('returns 0 for empty map', () => {
    expect(countMembers({})).toBe(0);
  });
});

describe('registry-backed mapping', () => {
  const base = 'force-app/main/default';

  it('U009: resolves types the suffix table never knew', () => {
    const cases = [
      [`${base}/objects/Account/compactLayouts/Summary.compactLayout-meta.xml`, 'CompactLayout', 'Account.Summary'],
      [`${base}/objects/Account/listViews/All.listView-meta.xml`, 'ListView', 'Account.All'],
      [`${base}/permissionsetgroups/Sales.permissionsetgroup-meta.xml`, 'PermissionSetGroup', 'Sales'],
      [`${base}/customPermissions/CanApprove.customPermission-meta.xml`, 'CustomPermission', 'CanApprove'],
      [`${base}/staticresources/lib.resource-meta.xml`, 'StaticResource', 'lib'],
      [`${base}/reports/Sales/Pipeline.report-meta.xml`, 'Report', 'Sales/Pipeline'],
      [`${base}/namedCredentials/Erp.namedCredential-meta.xml`, 'NamedCredential', 'Erp'],
      [`${base}/customMetadata/Setting.Default.md-meta.xml`, 'CustomMetadata', 'Setting.Default'],
    ];
    for (const [file, type, member] of cases) {
      expect(getMetadataType(file), file).toBe(type);
      expect(getMemberName(file, type), file).toBe(member);
    }
  });

  it('U009: names a member in a folder the way package.xml does', () => {
    const diff = [
      `M\t${base}/email/Support/Welcome.email-meta.xml`,
      `M\t${base}/email/Support/Welcome.email`,
    ].join('\n');
    expect(parseDiffToMetadata(diff).additive).toEqual({ EmailTemplate: ['Support/Welcome'] });
  });

  it('U009: a content file of a static resource folder maps to the resource, not to "unknown"', () => {
    const diff = `M\t${base}/staticresources/charts/js/chart.js`;
    const headFiles = [`${base}/staticresources/charts.resource-meta.xml`, `${base}/staticresources/charts/js/chart.js`];
    const result = parseDiffToMetadata(diff, { headFiles });
    expect(result.additive).toEqual({ StaticResource: ['charts'] });
    expect(result.unknown).toEqual([]);
  });

  it('U009: a changed file with no registry type is reported, never dropped', () => {
    const diff = [
      `A\t${base}/classes/Good.cls`,
      `A\t${base}/classes/Good.cls-meta.xml`,
      `A\t${base}/brandNewThings/Thing.brandNewThing-meta.xml`,
      `A\t${base}/notes.txt`,
    ].join('\n');
    const result = parseDiffToMetadata(diff);
    expect(result.additive).toEqual({ ApexClass: ['Good'] });
    expect(result.unknown).toEqual([
      `${base}/brandNewThings/Thing.brandNewThing-meta.xml`,
      `${base}/notes.txt`,
    ]);
  });

  it('U009: unmappedFilesError names every unmapped file and how to exclude one', async () => {
    const { unmappedFilesError } = await import('../src/lib/metadata-mapper.js');
    expect(unmappedFilesError([])).toBeNull();
    const err = unmappedFilesError([`${base}/notes.txt`, `${base}/x/y.z`]);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('UNMAPPED_FILES');
    expect(err.files).toEqual([`${base}/notes.txt`, `${base}/x/y.z`]);
    expect(err.message).toContain(`${base}/notes.txt`);
    expect(err.message).toContain(`${base}/x/y.z`);
    expect(err.message).toContain('.forceignore');
  });

  it('U009: a file that .forceignore excludes is neither a member nor unmapped', async () => {
    const os = await import('os');
    const path = await import('path');
    const fs = (await import('fs-extra')).default;
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-fi-')));
    try {
      await fs.writeFile(path.join(root, '.forceignore'), '**/jsconfig.json\n**/docs/**\n');
      const diff = [
        `A\t${base}/lwc/jsconfig.json`,
        `A\t${base}/docs/notes.txt`,
        `A\t${base}/classes/.gitkeep`,
        `A\t${base}/lwc/card/card.js`,
      ].join('\n');
      const result = parseDiffToMetadata(diff, { projectRoot: root });
      expect(result.additive).toEqual({ LightningComponentBundle: ['card'] });
      expect(result.unknown).toEqual([]);
      expect(result.ignored).toEqual([
        `${base}/lwc/jsconfig.json`,
        `${base}/docs/notes.txt`,
        `${base}/classes/.gitkeep`,
      ]);
    } finally {
      await fs.remove(root);
    }
  });

  it('U010: maps AiAgentDefinition, AiAgentDefinitionVersion and UIBundle', () => {
    const diff = [
      `A\t${base}/aiAgents/Concierge.aiAgentDefinition-meta.xml`,
      `A\t${base}/aiAgentDefinitionVersions/Concierge#1/Concierge#1.aiAgentDefinitionVersion-meta.xml`,
      `A\t${base}/uiBundles/storefront/storefront.uibundle-meta.xml`,
      `A\t${base}/uiBundles/storefront/src/index.html`,
    ].join('\n');
    const result = parseDiffToMetadata(diff);
    expect(result.additive).toEqual({
      AiAgentDefinition: ['Concierge'],
      AiAgentDefinitionVersion: ['Concierge#1'],
      UIBundle: ['storefront'],
    });
    expect(result.unknown).toEqual([]);
  });

  it('U011: a rename puts the old member in destructive and the new one in additive', () => {
    const diff = [
      `R100\t${base}/classes/OldName.cls\t${base}/classes/NewName.cls`,
      `R100\t${base}/classes/OldName.cls-meta.xml\t${base}/classes/NewName.cls-meta.xml`,
    ].join('\n');
    const headFiles = [`${base}/classes/NewName.cls`, `${base}/classes/NewName.cls-meta.xml`];
    const result = parseDiffToMetadata(diff, { headFiles });
    expect(result.additive).toEqual({ ApexClass: ['NewName'] });
    expect(result.destructive).toEqual({ ApexClass: ['OldName'] });
  });

  it('U011: a rename of a field deletes the old field', () => {
    const diff = `R092\t${base}/objects/Account/fields/Old__c.field-meta.xml\t${base}/objects/Account/fields/New__c.field-meta.xml`;
    const headFiles = [`${base}/objects/Account/fields/New__c.field-meta.xml`];
    const result = parseDiffToMetadata(diff, { headFiles });
    expect(result.additive).toEqual({ CustomField: ['Account.New__c'] });
    expect(result.destructive).toEqual({ CustomField: ['Account.Old__c'] });
  });

  it('U011: moving a file to another package directory keeps the member and deletes nothing', () => {
    const diff = [
      'R100\tforce-app/main/default/classes/Mover.cls\tforce-app/core/classes/Mover.cls',
      'R100\tforce-app/main/default/classes/Mover.cls-meta.xml\tforce-app/core/classes/Mover.cls-meta.xml',
    ].join('\n');
    const headFiles = ['force-app/core/classes/Mover.cls', 'force-app/core/classes/Mover.cls-meta.xml'];
    const result = parseDiffToMetadata(diff, { headFiles });
    expect(result.additive).toEqual({ ApexClass: ['Mover'] });
    expect(result.destructive).toEqual({});
  });

  it('U011: renaming or deleting one file of a bundle that still exists redeploys it, never deletes it', () => {
    const headFiles = [
      `${base}/lwc/card/card.js`,
      `${base}/lwc/card/card.js-meta.xml`,
      `${base}/lwc/card/utils.js`,
    ];
    const renamed = parseDiffToMetadata(
      `R100\t${base}/lwc/card/helper.js\t${base}/lwc/card/utils.js`,
      { headFiles },
    );
    expect(renamed.additive).toEqual({ LightningComponentBundle: ['card'] });
    expect(renamed.destructive).toEqual({});

    const deleted = parseDiffToMetadata(`D\t${base}/lwc/card/card.css`, { headFiles });
    expect(deleted.additive).toEqual({ LightningComponentBundle: ['card'] });
    expect(deleted.destructive).toEqual({});
  });

  it('U011: deleting a whole bundle still deletes it', () => {
    const diff = [
      `D\t${base}/lwc/gone/gone.js`,
      `D\t${base}/lwc/gone/gone.js-meta.xml`,
      `D\t${base}/lwc/gone/gone.html`,
    ].join('\n');
    const result = parseDiffToMetadata(diff, { headFiles: [`${base}/lwc/card/card.js`] });
    expect(result.additive).toEqual({});
    expect(result.destructive).toEqual({ LightningComponentBundle: ['gone'] });
  });
});

describe('reading git diff --name-status', () => {
  const src = 'force-app/main/default';

  it('U009: reads NUL-separated fields, where a path is exact whatever it holds', () => {
    const awkward = `${src}/layouts/Account-a b"c\\d\te\nf é.layout-meta.xml`;
    const out = [
      'M', awkward,
      'R087', `${src}/classes/Old.cls`, `${src}/classes/New.cls`,
      'C100', `${src}/classes/New.cls`, `${src}/classes/Copy.cls`,
      'D', `${src}/classes/Gone.cls`,
      '',
    ].join('\0');
    expect(parseNameStatus(out)).toEqual([
      { status: 'M', path: awkward, oldPath: null },
      { status: 'R', path: `${src}/classes/New.cls`, oldPath: `${src}/classes/Old.cls` },
      { status: 'C', path: `${src}/classes/Copy.cls`, oldPath: `${src}/classes/New.cls` },
      { status: 'D', path: `${src}/classes/Gone.cls`, oldPath: null },
    ]);
  });

  it('U009: a single NUL-separated entry is not mistaken for a line', () => {
    expect(parseNameStatus(`A\0${src}/classes/tab\there.cls\0`)).toEqual([
      { status: 'A', path: `${src}/classes/tab\there.cls`, oldPath: null },
    ]);
  });

  it('U009: undoes the quoting git applies to a path printed in a line', () => {
    const lines = [
      `A\t"${src}/layouts/Compte-Pr\\303\\251sentation du compte.layout-meta.xml"`,
      `M\t"${src}/lwc/card/a b\\"c\\\\d\\te.html"`,
      `R100\t"${src}/staticresources/charts/js/donn\\303\\251es.js"\t"${src}/staticresources/charts/js/\\346\\225\\260\\346\\215\\256.js"`,
      `D\t${src}/classes/Plain.cls`,
    ].join('\n');
    expect(parseNameStatus(lines)).toEqual([
      { status: 'A', path: `${src}/layouts/Compte-Présentation du compte.layout-meta.xml`, oldPath: null },
      { status: 'M', path: `${src}/lwc/card/a b"c\\d\te.html`, oldPath: null },
      { status: 'R', path: `${src}/staticresources/charts/js/数据.js`, oldPath: `${src}/staticresources/charts/js/données.js` },
      { status: 'D', path: `${src}/classes/Plain.cls`, oldPath: null },
    ]);
  });

  it('U009: a quoted line path gets the member name the file has', () => {
    const result = parseDiffToMetadata(`A\t"${src}/layouts/Compte-Pr\\303\\251sentation du compte.layout-meta.xml"`);
    expect(result.additive).toEqual({ Layout: ['Compte-Présentation du compte'] });
  });

  it('U009: NUL-separated output that is out of step is an error, never a guessed path', () => {
    expect(() => parseNameStatus(`${src}/classes/A.cls\0M\0`)).toThrow(/Unexpected git diff output/);
    expect(() => parseNameStatus('R100\0only-one-path\0')).toThrow(/Unexpected git diff output/);
    expect(() => parseNameStatus('M\0')).toThrow(/Unexpected git diff output/);
  });
});

describe('deciding what is deleted', () => {
  const src = 'force-app/main/default';

  it('U011: a changed path the file list of its ref does not hold is an error, never a destructive member', () => {
    const headFiles = [`${src}/lwc/card/card.js`, `${src}/lwc/card/card.js-meta.xml`];
    const baseFiles = [...headFiles, `${src}/lwc/card/aperçu.html`];
    const quoted = `${src}/lwc/card/aper\\303\\247u.html`;

    const removed = (() => {
      try {
        return parseDiffToMetadata(`D\0${quoted}\0`, { headFiles, baseFiles });
      } catch (err) {
        return err;
      }
    })();
    expect(removed).toBeInstanceOf(Error);
    expect(removed.code).toBe('DIFF_PATH_NOT_AT_REF');
    expect(removed.files).toEqual([quoted]);
    expect(removed.message).toMatch(/base ref/);
    expect(removed.message).toMatch(/Nothing was written/);

    expect(() => parseDiffToMetadata(`A\0${src}/classes/Ghost.cls\0`, { headFiles })).toThrow(/head ref/);
  });

  it('U011: without file lists, a case-only rename still deletes nothing', () => {
    const diff = [
      `R100\t${src}/classes/Billing.cls\t${src}/classes/billing.cls`,
      `R100\t${src}/classes/Billing.cls-meta.xml\t${src}/classes/billing.cls-meta.xml`,
      `R100\t${src}/objects/Invoice__c/fields/Total__c.field-meta.xml\t${src}/objects/Invoice__c/fields/total__c.field-meta.xml`,
    ].join('\n');
    const result = parseDiffToMetadata(diff);
    expect(result.additive).toEqual({ ApexClass: ['billing'], CustomField: ['Invoice__c.total__c'] });
    expect(result.destructive).toEqual({});
  });

  it('U011: a member the head ref still holds under another case or in another directory is not deleted', () => {
    const headFiles = [
      'extras/main/default/classes/billing.cls',
      'extras/main/default/classes/billing.cls-meta.xml',
      'extras/main/default/objects/Invoice__c/fields/Total__c.field-meta.xml',
    ];
    const baseFiles = [
      `${src}/classes/Billing.cls`,
      `${src}/classes/Billing.cls-meta.xml`,
      `${src}/classes/Gone.cls`,
      `${src}/classes/Gone.cls-meta.xml`,
      `${src}/objects/Invoice__c/Invoice__c.object-meta.xml`,
    ];
    const diff = baseFiles.map((f) => `D\0${f}\0`).join('');
    const result = parseDiffToMetadata(diff, { headFiles, baseFiles });
    expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
    expect(result.additive).toEqual({});
  });

  it('U011: a label named in headMembers is not deleted, whatever its case', () => {
    const labels = `${src}/labels/CustomLabels.labels-meta.xml`;
    const result = parseDiffToMetadata(`M\0${labels}\0`, {
      headFiles: [labels],
      inFileChanges: new Map([[labels, { childType: 'CustomLabel', changed: [], removed: ['Shared', 'Stale'] }]]),
      headMembers: [{ type: 'CustomLabel', member: 'shared' }],
    });
    expect(result.destructive).toEqual({ CustomLabel: ['Stale'] });
  });

  it('U011: a removed labels file whose labels are not known is never listed as deleted as a whole: it is held back and reported', () => {
    const labels = `${src}/labels/CustomLabels.labels-meta.xml`;
    const gone = [`${src}/classes/Gone.cls`, `${src}/classes/Gone.cls-meta.xml`];
    const diff = [labels, ...gone].map((f) => `D\0${f}\0`).join('');
    const held = {
      type: 'CustomLabels',
      member: 'CustomLabels',
      code: 'members-unknown',
      reason:
        'its file holds many members, and deleting it would delete every one of them in the org: which of them this change removed is not known',
      path: labels,
    };

    for (const lists of [{ headFiles: [], baseFiles: [labels, ...gone] }, {}]) {
      const result = parseDiffToMetadata(diff, lists);
      expect(result.destructive).toEqual({ ApexClass: ['Gone'] });
      expect(result.notDeleted).toEqual([held]);
    }
  });

  it('U011: a file the Salesforce library reads as a labels file is one whatever follows its suffix, and no other file is', () => {
    const labels = `${src}/labels/CustomLabels.labels-meta.xml`;
    for (const name of [labels, `${labels}.bak`, `${labels}~`, `${src}/labels/CustomLabels.labels`]) {
      expect([name, holdsInFileMembers(name)]).toEqual([name, true]);
    }
    for (const name of [`${src}/labels/old.txt`, `${src}/labels/CustomLabels.labels.bak`, `${src}/classes/Labels.cls`]) {
      expect([name, holdsInFileMembers(name)]).toEqual([name, false]);
    }
  });
});

describe('types a manifest cannot list', () => {
  const dmo = 'force-app/main/default/d360/dataspace/default/dataspaceMembers/Orders';

  it('U009: a Data Cloud file is unlistable, with its type; it is neither a member nor an unmapped file', () => {
    const headFiles = [`${dmo}.json`, `${dmo}.meta.json`];
    const result = parseDiffToMetadata(`A\0${dmo}.json\0A\0${dmo}.meta.json\0`, { headFiles });
    expect(result.additive).toEqual({});
    expect(result.unknown).toEqual([]);
    expect(result.unlistable).toEqual([
      { file: `${dmo}.json`, type: 'DataspaceMember' },
      { file: `${dmo}.meta.json`, type: 'DataspaceMember' },
    ]);
  });

  it('U009: the error says a manifest cannot list the type, and does not send the user to .forceignore', () => {
    const err = unmappedFilesError([], [{ file: `${dmo}.json`, type: 'DataspaceMember' }]);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('UNMAPPED_FILES');
    expect(err.files).toEqual([]);
    expect(err.unlistable).toEqual([{ file: `${dmo}.json`, type: 'DataspaceMember' }]);
    expect(err.message).toContain('a metadata type that a manifest cannot list (DataspaceMember)');
    expect(err.message).toContain(`${dmo}.json (DataspaceMember)`);
    expect(err.message).toContain('Nothing was written');
    expect(err.message).toContain('--source-dir');
    expect(err.message).not.toContain('.forceignore');
    expect(err.message).not.toContain('map to no metadata type');
  });

  it('U009: both kinds of file are named, each with its own text', () => {
    const err = unmappedFilesError(['force-app/main/default/notes.txt'], [{ file: `${dmo}.json`, type: 'DataspaceMember' }]);
    expect(err.message).toMatch(/1 changed file\(s\) map to no metadata type[\s\S]*notes\.txt[\s\S]*\.forceignore/);
    expect(err.message).toMatch(/1 changed file\(s\) belong to a metadata type that a manifest cannot list/);
    expect(unmappedFilesError([], [])).toBeNull();
  });
});

describe('the type and the package.xml member of a source file', () => {
  const base = 'force-app/main/default';

  it.each([
    [`${base}/classes/AccountService.cls`, 'ApexClass', 'AccountService'],
    [`${base}/classes/AccountService.cls-meta.xml`, 'ApexClass', 'AccountService'],
    [`${base}/triggers/AccountTrigger.trigger`, 'ApexTrigger', 'AccountTrigger'],
    [`${base}/triggers/AccountTrigger.trigger-meta.xml`, 'ApexTrigger', 'AccountTrigger'],
    [`${base}/flows/Onboarding.flow-meta.xml`, 'Flow', 'Onboarding'],
    [`${base}/objects/Invoice__c/Invoice__c.object-meta.xml`, 'CustomObject', 'Invoice__c'],
    [`${base}/objects/Invoice__c/fields/Total__c.field-meta.xml`, 'CustomField', 'Invoice__c.Total__c'],
    [`${base}/permissionsets/Billing.permissionset-meta.xml`, 'PermissionSet', 'Billing'],
    [`${base}/layouts/Invoice__c-Invoice Layout.layout-meta.xml`, 'Layout', 'Invoice__c-Invoice Layout'],
    [`${base}/pages/Checkout.page-meta.xml`, 'ApexPage', 'Checkout'],
    [`${base}/components/Banner.component-meta.xml`, 'ApexComponent', 'Banner'],
    [`${base}/applications/Billing.app-meta.xml`, 'CustomApplication', 'Billing'],
    [`${base}/tabs/Invoice__c.tab-meta.xml`, 'CustomTab', 'Invoice__c'],
    [`${base}/labels/CustomLabels.labels-meta.xml`, 'CustomLabels', 'CustomLabels'],
    [`${base}/customMetadata/Setting.Default.md-meta.xml`, 'CustomMetadata', 'Setting.Default'],
    [`${base}/externalServiceRegistrations/Erp.externalServiceRegistration-meta.xml`, 'ExternalServiceRegistration', 'Erp'],
    [`${base}/lwc/invoiceCard/invoiceCard.js`, 'LightningComponentBundle', 'invoiceCard'],
    [`${base}/lwc/invoiceCard/invoiceCard.html`, 'LightningComponentBundle', 'invoiceCard'],
    [`${base}/lwc/invoiceCard/invoiceCard.js-meta.xml`, 'LightningComponentBundle', 'invoiceCard'],
    [`${base}/aura/legacyPanel/legacyPanel.cmp`, 'AuraDefinitionBundle', 'legacyPanel'],
    [`${base}/aura/legacyPanel/legacyPanelController.js`, 'AuraDefinitionBundle', 'legacyPanel'],
    [`${base}/aiAuthoringBundles/Concierge/Concierge.agent`, 'AiAuthoringBundle', 'Concierge'],
    [`${base}/aiAuthoringBundles/Concierge/Concierge.bundle-meta.xml`, 'AiAuthoringBundle', 'Concierge'],
    [`${base}/bots/Concierge/Concierge.bot-meta.xml`, 'Bot', 'Concierge'],
    [`${base}/bots/Concierge/v1.botVersion-meta.xml`, 'BotVersion', 'Concierge.v1'],
    [`${base}/genAiPlanners/Planner.genAiPlanner-meta.xml`, 'GenAiPlanner', 'Planner'],
    [`${base}/genAiPlannerBundles/Planner/Planner.genAiPlannerBundle-meta.xml`, 'GenAiPlannerBundle', 'Planner'],
    [`${base}/genAiPlugins/Topic.genAiPlugin-meta.xml`, 'GenAiPlugin', 'Topic'],
    [`${base}/genAiFunctions/Lookup/Lookup.genAiFunction-meta.xml`, 'GenAiFunction', 'Lookup'],
    [`${base}/genAiPromptTemplates/Summary.genAiPromptTemplate-meta.xml`, 'GenAiPromptTemplate', 'Summary'],
    [`${base}/aiEvaluationDefinitions/Check.aiEvaluationDefinition-meta.xml`, 'AiEvaluationDefinition', 'Check'],
    [`${base}/email/Support/Welcome.email-meta.xml`, 'EmailTemplate', 'Support/Welcome'],
    [`${base}/objects/Account/validationRules/NeedsOwner.validationRule-meta.xml`, 'ValidationRule', 'Account.NeedsOwner'],
    [`${base}/objects/Account/recordTypes/Partner.recordType-meta.xml`, 'RecordType', 'Account.Partner'],
    [`${base}/objects/Account/compactLayouts/Summary.compactLayout-meta.xml`, 'CompactLayout', 'Account.Summary'],
    [`${base}/objects/Account/listViews/All.listView-meta.xml`, 'ListView', 'Account.All'],
    [`${base}/flexipages/Home.flexipage-meta.xml`, 'FlexiPage', 'Home'],
    [`${base}/staticresources/lib.resource-meta.xml`, 'StaticResource', 'lib'],
    [`${base}/profiles/Admin.profile-meta.xml`, 'Profile', 'Admin'],
  ])('V02: %s is %s %s', (file, type, member) => {
    expect(getMetadataType(file)).toBe(type);
    expect(getMemberName(file, type)).toBe(member);
  });

  it('V02: a unit test of a component is no component', () => {
    expect(getMetadataType(`${base}/lwc/invoiceCard/__tests__/invoiceCard.test.js`)).toBe('SKIP');
  });

  it('V02: a bot version outside a bot folder is named alone', () => {
    expect(getMemberName('other/v1.botVersion-meta.xml', 'BotVersion')).toBe('v1');
  });
});
