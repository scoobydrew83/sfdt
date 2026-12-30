import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';

vi.mock('../../src/lib/parallel-retrieve.js', async (original) => ({ ...(await original()), parallelRetrieve: vi.fn() }));

import { parallelRetrieve } from '../../src/lib/parallel-retrieve.js';
import { compareContent } from '../../src/lib/retrieve-diff.js';

const CLASS_META = '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>68.0</apiVersion>\n</ApexClass>\n';
const xml = (root, body = '') => `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://soap.sforce.com/2006/04/metadata">${body}</${root}>\n`;

const filesOf = {
  'ApexClass:Same': (body = 'public class Same {}') => ({ 'classes/Same.cls': body, 'classes/Same.cls-meta.xml': CLASS_META }),
  'ApexClass:Changed': (body = 'public class Changed {}') => ({ 'classes/Changed.cls': body, 'classes/Changed.cls-meta.xml': CLASS_META }),
  'CustomObject:Thing__c': (body = '<label>Thing</label>') => ({ 'objects/Thing__c/Thing__c.object-meta.xml': xml('CustomObject', body) }),
  'CustomField:Thing__c.Size__c': (body = '<fullName>Size__c</fullName>') => ({ 'objects/Thing__c/fields/Size__c.field-meta.xml': xml('CustomField', body) }),
  'ListView:Account.Mine': (body = '<fullName>Mine</fullName>') => ({
    'objects/Account/listViews/Mine.listView-meta.xml': xml('ListView', body),
    'objects/Account/Account.object-meta.xml': xml('CustomObject'),
  }),
  'CustomObject:Account': (body = '<label>Account</label>') => ({ 'objects/Account/Account.object-meta.xml': xml('CustomObject', body) }),
  'Profile:Admin': () => ({ 'profiles/Admin.profile-meta.xml': xml('Profile') }),
};

let project;
let orgs;
let requests;
let seenFolders;
const config = (extra = {}) => ({ _projectRoot: project, defaultSourcePath: 'force-app/main/default', pullCache: {}, ...extra });

const writeAll = async (dir, files) => {
  for (const [file, content] of Object.entries(files)) await fs.outputFile(path.join(dir, file), content);
};

const members = (...keys) => {
  const map = new Map();
  for (const key of keys) {
    const [type, ...name] = key.split(':');
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(name.join(':'));
  }
  return map;
};

beforeEach(async () => {
  project = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sfdt-x9-project-'));
  await fs.writeJson(path.join(project, 'sfdx-project.json'), { packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '68.0' });
  orgs = {};
  requests = [];
  seenFolders = [];
  parallelRetrieve.mockReset();
  parallelRetrieve.mockImplementation(async (delta, _config, { targetOrg, cwd, outputDir }) => {
    const asked = [...delta].flatMap(([type, names]) => [...names].map((name) => `${type}:${name}`));
    requests.push({ targetOrg, asked });
    seenFolders.push(outputDir);
    expect(path.relative(project, outputDir).startsWith('..')).toBe(true);
    expect(path.relative(cwd, outputDir).startsWith('..')).toBe(false);
    const successfulMembers = [];
    for (const key of asked) {
      const held = orgs[targetOrg]?.[key];
      if (!held) continue;
      await writeAll(outputDir, held);
      successfulMembers.push(key);
    }
    const missing = asked.filter((key) => !successfulMembers.includes(key));
    return {
      retrieved: successfulMembers.length,
      total: asked.length,
      errors: missing.length ? [{ batch: missing, error: 'Not in the retrieve result' }] : [],
      successfulMembers,
      unknownTypes: [],
      files: 0,
    };
  });
});

afterEach(async () => {
  await fs.remove(project);
});

const snapshot = async (dir) => (await fs.readdir(dir, { recursive: true })).sort();

describe('compareContent', () => {
  it('U025: a member whose files are equal on both sides is the same, one whose file differs is different', async () => {
    orgs.dev = { 'ApexClass:Same': filesOf['ApexClass:Same'](), 'ApexClass:Changed': filesOf['ApexClass:Changed']() };
    orgs.uat = { 'ApexClass:Same': filesOf['ApexClass:Same'](), 'ApexClass:Changed': filesOf['ApexClass:Changed']('public class Changed { Integer a; }') };

    const { results } = await compareContent(config(), { left: 'dev', right: 'uat', members: members('ApexClass:Same', 'ApexClass:Changed') });

    expect(results.get('ApexClass:Same')).toEqual({ status: 'same' });
    expect(results.get('ApexClass:Changed')).toEqual({ status: 'different' });
    expect(requests.map((r) => r.targetOrg).sort()).toEqual(['dev', 'uat']);
  });

  it('U025: the local source is read where it is, and a line break at the end of a file is no difference', async () => {
    await writeAll(path.join(project, 'force-app/main/default'), {
      ...filesOf['ApexClass:Same']('public class Same {}\n'),
      ...filesOf['ApexClass:Changed']('public class Changed { }'),
    });
    orgs.dev = { 'ApexClass:Same': filesOf['ApexClass:Same'](), 'ApexClass:Changed': filesOf['ApexClass:Changed']() };

    const { results } = await compareContent(config(), { left: 'local', right: 'dev', members: members('ApexClass:Same', 'ApexClass:Changed') });

    expect(results.get('ApexClass:Same')).toEqual({ status: 'same' });
    expect(results.get('ApexClass:Changed')).toEqual({ status: 'different' });
    expect(requests).toHaveLength(1);
  });

  it.each([
    ['a byte that reads as a space', [0x89, 0x01, 0x02, 0xa0], [0x89, 0x01, 0x02, 0x20]],
    ['a line break at the end', [0x89, 0x00, 0x02], [0x89, 0x00, 0x02, 0x0a]],
  ])('U025: binary content is compared byte by byte: %s', async (_what, local, inOrg) => {
    const image = (bytes) => ({ 'staticresources/Logo.png': Buffer.from(bytes), 'staticresources/Logo.resource-meta.xml': '<StaticResource/>' });
    await writeAll(path.join(project, 'force-app/main/default'), image(local));
    orgs.dev = { 'StaticResource:Logo': image(inOrg) };

    const { results } = await compareContent(config(), { left: 'local', right: 'dev', members: members('StaticResource:Logo') });

    expect(results.get('StaticResource:Logo')).toEqual({ status: 'different' });
  });

  it('U024: a member of another package directory is compared, and one that is in two of them is not compared', async () => {
    const packageDirectories = [{ path: 'force-app' }, { path: 'extra' }];
    await writeAll(path.join(project, 'force-app/main/default'), filesOf['ApexClass:Same']());
    await writeAll(path.join(project, 'extra/main/default'), { ...filesOf['ApexClass:Same'](), ...filesOf['ApexClass:Changed']('public class Changed { }') });
    orgs.dev = { 'ApexClass:Same': filesOf['ApexClass:Same'](), 'ApexClass:Changed': filesOf['ApexClass:Changed']() };

    const { results } = await compareContent(config({ packageDirectories }), { left: 'local', right: 'dev', members: members('ApexClass:Same', 'ApexClass:Changed') });

    expect(results.get('ApexClass:Changed')).toEqual({ status: 'different' });
    expect(results.get('ApexClass:Same')).toEqual({ status: 'not-compared', reason: 'its files are in more than one package directory' });
  });

  it('U025: a member with one more file on one side is different', async () => {
    orgs.dev = { 'ApexClass:Same': filesOf['ApexClass:Same']() };
    orgs.uat = { 'ApexClass:Same': { 'classes/Same.cls': 'public class Same {}' } };
    const { results } = await compareContent(config(), { left: 'dev', right: 'uat', members: members('ApexClass:Same') });
    expect(results.get('ApexClass:Same')).toEqual({ status: 'different' });
  });

  it('U025: a profile, a member kept inside the file of its parent and a folder are not compared, and none is retrieved', async () => {
    orgs.dev = { 'Profile:Admin': filesOf['Profile:Admin'](), 'ApexClass:Same': filesOf['ApexClass:Same']() };
    orgs.uat = { 'Profile:Admin': filesOf['Profile:Admin'](), 'ApexClass:Same': filesOf['ApexClass:Same']() };

    const { results } = await compareContent(config(), {
      left: 'dev',
      right: 'uat',
      members: members('Profile:Admin', 'CustomLabel:Greeting', 'Report:Sales/', 'EmailTemplate:Mail', 'ApexClass:Same'),
    });

    expect(results.get('Profile:Admin')).toEqual({ status: 'not-compared', reason: 'a retrieve returns only the part of this file that belongs to the other components of the same request' });
    expect(results.get('CustomLabel:Greeting')).toEqual({ status: 'not-compared', reason: 'it has no file of its own: its content is part of CustomLabels' });
    expect(results.get('Report:Sales/')).toEqual({ status: 'not-compared', reason: 'a folder' });
    expect(results.get('EmailTemplate:Mail')).toEqual({ status: 'not-compared', reason: 'a folder' });
    expect(results.get('ApexClass:Same')).toEqual({ status: 'same' });
    expect(requests.flatMap((r) => r.asked)).toEqual(['ApexClass:Same', 'ApexClass:Same']);
  });

  it('U025: a member the retrieve did not return is not compared and names the org', async () => {
    orgs.dev = { 'ApexClass:Same': filesOf['ApexClass:Same']() };
    orgs.uat = {};
    const { results } = await compareContent(config(), { left: 'dev', right: 'uat', members: members('ApexClass:Same') });
    expect(results.get('ApexClass:Same')).toEqual({ status: 'not-compared', reason: 'it was not retrieved from uat' });
  });

  it('U025: a child the retrieve of its parent brings is not asked for again', async () => {
    const withField = { ...filesOf['CustomObject:Thing__c'](), ...filesOf['CustomField:Thing__c.Size__c']() };
    orgs.dev = { 'CustomObject:Thing__c': withField };
    orgs.uat = { 'CustomObject:Thing__c': { ...withField, ...filesOf['CustomField:Thing__c.Size__c']('<fullName>Size__c</fullName><required>true</required>') } };

    const { results } = await compareContent(config(), { left: 'dev', right: 'uat', members: members('CustomObject:Thing__c', 'CustomField:Thing__c.Size__c') });

    expect(results.get('CustomObject:Thing__c')).toEqual({ status: 'same' });
    expect(results.get('CustomField:Thing__c.Size__c')).toEqual({ status: 'different' });
    expect(requests.map((r) => r.asked)).toEqual([['CustomObject:Thing__c'], ['CustomObject:Thing__c']]);
  });

  it('U025: a child its parent did not bring is retrieved on its own, and the empty parent file that comes with it does not replace the parent', async () => {
    const org = { 'CustomObject:Account': filesOf['CustomObject:Account'](), 'ListView:Account.Mine': filesOf['ListView:Account.Mine']() };
    orgs.dev = org;
    orgs.uat = org;

    const { results } = await compareContent(config(), { left: 'dev', right: 'uat', members: members('CustomObject:Account', 'ListView:Account.Mine') });

    expect(results.get('CustomObject:Account')).toEqual({ status: 'same' });
    expect(results.get('ListView:Account.Mine')).toEqual({ status: 'same' });
    expect(requests.filter((r) => r.targetOrg === 'dev').map((r) => r.asked)).toEqual([['CustomObject:Account'], ['ListView:Account.Mine']]);

    orgs.uat = { ...org, 'CustomObject:Account': filesOf['CustomObject:Account']('<label>Customer</label>') };
    const again = await compareContent(config(), { left: 'dev', right: 'uat', members: members('CustomObject:Account', 'ListView:Account.Mine') });
    expect(again.results.get('CustomObject:Account')).toEqual({ status: 'different' });
  });

  it('U025: nothing is written into the project, and the temporary folders are gone afterwards', async () => {
    await writeAll(path.join(project, 'force-app/main/default'), filesOf['ApexClass:Same']());
    orgs.dev = { 'ApexClass:Same': filesOf['ApexClass:Same']() };
    const before = await snapshot(project);

    await compareContent(config(), { left: 'local', right: 'dev', members: members('ApexClass:Same') });

    expect(await snapshot(project)).toEqual(before);
    expect(seenFolders.length).toBeGreaterThan(0);
    for (const folder of seenFolders) expect(await fs.pathExists(folder)).toBe(false);
  });

  it('U025: the temporary folders are gone when a retrieve throws', async () => {
    parallelRetrieve.mockImplementation(async (_delta, _config, { outputDir }) => {
      seenFolders.push(outputDir);
      await fs.outputFile(path.join(outputDir, 'classes/A.cls'), 'x');
      throw new Error('sf is not installed');
    });
    await expect(compareContent(config(), { left: 'dev', right: 'uat', members: members('ApexClass:Same') })).rejects.toThrow('sf is not installed');
    expect(seenFolders.length).toBeGreaterThan(0);
    for (const folder of seenFolders) expect(await fs.pathExists(folder)).toBe(false);
  });

  it('U025: the reasons of the retrieve are handed on with the org they belong to', async () => {
    orgs.dev = {};
    orgs.uat = {};
    const { errors } = await compareContent(config(), { left: 'dev', right: 'uat', members: members('ApexClass:Same') });
    expect(errors).toEqual([
      { org: 'dev', batch: ['ApexClass:Same'], error: 'Not in the retrieve result' },
      { org: 'uat', batch: ['ApexClass:Same'], error: 'Not in the retrieve result' },
    ]);
  });
});
