import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const describeSourceMember = vi.hoisted(() => vi.fn());
vi.mock('execa', () => ({
  execa: new Proxy(vi.fn(), {
    apply: (retrieve, self, args) => Reflect.apply(args[1][0] === 'sobject' ? describeSourceMember : retrieve, self, args),
  }),
}));

import { execa } from 'execa';
import { parallelRetrieve } from '../../src/lib/parallel-retrieve.js';

const RETRIEVE_FLAGS = JSON.parse(
  fs.readFileSync(new URL('../fixtures/sf-2.161.16/command-flags-typed.json', import.meta.url), 'utf8'),
).find((c) => c.id === 'project:retrieve:start').flags;

const NO_SOURCE_TRACKING = { exitCode: 1, stdout: JSON.stringify({ name: 'NOT_FOUND', message: 'The requested resource does not exist' }) };

const CONFIG = { pullCache: { batchSize: 2, parallelism: 2 } };

const readFixture = (name) =>
  JSON.parse(fs.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}`, import.meta.url), 'utf8'));
const WRITTEN = readFixture('project-retrieve-start-output-dir-real.json');
const NOTHING_WRITTEN = readFixture('project-retrieve-start-hidden-output-dir-real.json');
const CLI_ERRORS = readFixture('errors.json');
const TRACKING_STORE_ERROR = readFixture('project-retrieve-start-tracking-store-error-real.json');
const ONE_MISSING_MEMBER = readFixture('project-retrieve-start-one-missing-member-real.json');

const REGISTRY_ERROR = readFixture('project-retrieve-start-registry-error-real.json');
const FAILED_WITHOUT_NAMES = readFixture('project-retrieve-start-failed-entries-without-names-real.json');
const SOURCE_CONFLICT_ERROR = readFixture('project-retrieve-start-source-conflict-error-real.json');
const UNKNOWN_TYPE = 'ContentWorkspacePermission';
const registryError = (type) => ({ ...REGISTRY_ERROR, message: REGISTRY_ERROR.message.replace(UNKNOWN_TYPE, type) });
const typesOf = (args) => [...new Set(args.filter((_, i) => args[i - 1] === '--metadata').map((member) => member.split(':')[0]))];

/**
 * Holds a call until a second one has started (or two seconds have passed), so that two
 * batches of one window are seen running side by side whatever the machine's load is.
 */
const untilTwoRun = () => {
  let started = 0;
  let release;
  const both = new Promise((resolve) => {
    release = resolve;
  });
  return () => {
    started += 1;
    if (started >= 2) release();
    return Promise.race([both, new Promise((resolve) => setTimeout(resolve, 2000))]);
  };
};

/** What execa throws when `sf project retrieve start` exits with the error `envelope`. */
const cliFailure = (envelope, { json = true } = {}) => {
  const human = `Error (${envelope.name}): ${envelope.message}`;
  return Object.assign(
    new Error(`Command failed with exit code ${envelope.exitCode}: sf project retrieve start\n\n${json ? JSON.stringify(envelope) : human}`),
    { exitCode: envelope.exitCode, stdout: json ? JSON.stringify(envelope, null, 2) : '', stderr: json ? '' : human },
  );
};

beforeEach(() => {
  vi.resetAllMocks();
  execa.mockResolvedValue({ exitCode: 0 });
  describeSourceMember.mockResolvedValue(NO_SOURCE_TRACKING);
});

describe('parallelRetrieve', () => {
  it('returns zero retrieved when delta is empty', async () => {
    const result = await parallelRetrieve(new Map(), CONFIG, { cwd: '/project', targetOrg: 'dev' });
    expect(result).toEqual({ retrieved: 0, total: 0, errors: [] });
    expect(execa).not.toHaveBeenCalled();
  });

  it('calls sf project retrieve start with --metadata args', async () => {
    const delta = new Map([['ApexClass', new Set(['MyClass'])]]);
    const result = await parallelRetrieve(delta, CONFIG, { cwd: '/project', targetOrg: 'dev' });
    expect(execa).toHaveBeenCalledWith(
      'sf',
      expect.arrayContaining(['project', 'retrieve', 'start', '--metadata', 'ApexClass:MyClass']),
      expect.objectContaining({ cwd: '/project' }),
    );
    expect(result.retrieved).toBe(1);
    expect(result.errors).toHaveLength(0);
  });

  it('chunks members into batches of batchSize', async () => {
    const delta = new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);
    await parallelRetrieve(delta, CONFIG, { cwd: '/project', targetOrg: 'dev' });
    expect(execa).toHaveBeenCalledTimes(2);
  });

  it('collects errors without aborting other batches', async () => {
    execa.mockRejectedValueOnce(new Error('retrieve failed')).mockResolvedValueOnce({ exitCode: 0 });
    const delta = new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);
    const result = await parallelRetrieve(delta, CONFIG, { cwd: '/project', targetOrg: 'dev' });
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].error).toContain('retrieve failed');
    expect(result.retrieved).toBe(1);
  });

  it('calls onProgress callback after each window of batches', async () => {
    const onProgress = vi.fn();
    const delta = new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);
    await parallelRetrieve(delta, { pullCache: { batchSize: 2, parallelism: 1 } }, { cwd: '/project', targetOrg: 'dev', onProgress });
    expect(onProgress).toHaveBeenCalledTimes(2);
  });

  it('U015: passes --target-org to every batched retrieve', async () => {
    const delta = new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);
    await parallelRetrieve(delta, CONFIG, { cwd: '/project', targetOrg: 'named-org' });
    expect(execa).toHaveBeenCalledTimes(2);
    for (const [bin, args] of execa.mock.calls) {
      expect(bin).toBe('sf');
      expect(args.slice(0, 3)).toEqual(['project', 'retrieve', 'start']);
      expect(args[args.indexOf('--target-org') + 1]).toBe('named-org');
      for (const flag of args.filter((a) => a.startsWith('--'))) {
        expect(Object.keys(RETRIEVE_FLAGS)).toContain(flag.slice(2));
      }
    }
  });

  it('U015: refuses to retrieve when no org is named, instead of falling back to the Salesforce CLI default org', async () => {
    const delta = new Map([['ApexClass', new Set(['A'])]]);
    await expect(parallelRetrieve(delta, CONFIG, { cwd: '/project' })).rejects.toThrow(/target org/i);
    await expect(parallelRetrieve(delta, CONFIG, { cwd: '/project', targetOrg: '' })).rejects.toThrow(/target org/i);
    expect(execa).not.toHaveBeenCalled();
  });

  it('U015: refuses an org value that sf would read as a flag', async () => {
    const delta = new Map([['ApexClass', new Set(['A'])]]);
    await expect(parallelRetrieve(delta, CONFIG, { cwd: '/project', targetOrg: '--json' })).rejects.toThrow(/target org/i);
    expect(execa).not.toHaveBeenCalled();
  });

  it('U015: accepts a username as the org, including one with a plus sign', async () => {
    const delta = new Map([['ApexClass', new Set(['A'])]]);
    await parallelRetrieve(delta, CONFIG, { cwd: '/project', targetOrg: 'user+sandbox@example.invalid' });
    const args = execa.mock.calls[0][1];
    expect(args[args.indexOf('--target-org') + 1]).toBe('user+sandbox@example.invalid');
  });

  it('U116: without outputDir no --output-dir is passed (pull and retrofit write into the source tree)', async () => {
    const delta = new Map([['ApexClass', new Set(['A'])]]);
    await parallelRetrieve(delta, CONFIG, { cwd: '/project', targetOrg: 'dev' });
    expect(execa.mock.calls[0][1]).not.toContain('--output-dir');
  });

  it('U015: without outputDir no batch ignores source conflicts, the retry included, and the conflict is reported', async () => {
    execa.mockRejectedValue(cliFailure(SOURCE_CONFLICT_ERROR, { json: false }));

    const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, { cwd: '/project', targetOrg: 'dev' });

    const expected = ['project', 'retrieve', 'start', '--metadata', 'ApexClass:A', '--target-org', 'dev'];
    expect(execa.mock.calls.map(([, args]) => args)).toEqual([expected, expected]);
    expect(result.retrieved).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].error).toMatch(/Retried once on its own and failed again: .*3 conflicts detected/s);
  });

  describe('components that share one file, without outputDir (pull, retrofit, dashboard pull)', () => {
    const metadataOf = (args) => args.filter((_, i) => args[i - 1] === '--metadata');

    it('U015: they are retrieved by one sf process: two side by side would each write the file and one would win', async () => {
      const delta = new Map([
        ['ApexClass', ['One']],
        ['CustomLabel', ['A', 'B']],
        ['MatchingRule', ['Lead.M1', 'Account.M1', 'Lead.M2']],
        ['ApexTrigger', ['T']],
      ]);
      const result = await parallelRetrieve(delta, CONFIG, { cwd: '/project', targetOrg: 'dev' });

      expect(execa.mock.calls.map(([, args]) => metadataOf(args))).toEqual([
        ['ApexClass:One'],
        ['CustomLabel:A', 'CustomLabel:B'],
        ['MatchingRules:Lead'],
        ['MatchingRules:Account', 'ApexTrigger:T'],
      ]);
      expect(result.retrieved).toBe(7);
    });

    it('U015: more of them than a batch holds are named by a manifest, which is deleted also when the retrieve fails', async () => {
      const seen = [];
      execa.mockImplementation(async (_bin, args) => {
        const file = args[args.indexOf('--manifest') + 1];
        seen.push({ file, xml: fs.readFileSync(file, 'utf8'), args });
        throw cliFailure(TRACKING_STORE_ERROR, { json: false });
      });
      const result = await parallelRetrieve(new Map([['CustomLabel', ['A', 'B', 'C']]]), CONFIG, { cwd: '/project', targetOrg: 'dev' });

      expect(seen).toHaveLength(2);
      for (const { file, xml, args } of seen) {
        expect(xml.match(/<members>.<\/members>/g)).toEqual(['<members>A</members>', '<members>B</members>', '<members>C</members>']);
        expect(xml).toContain('<name>CustomLabel</name>');
        expect(args).toEqual(['project', 'retrieve', 'start', '--manifest', file, '--target-org', 'dev']);
        expect(fs.existsSync(path.dirname(file))).toBe(false);
      }
      expect(result.errors.map((e) => e.batch)).toEqual([['CustomLabel:A', 'CustomLabel:B', 'CustomLabel:C']]);
    });

    it('#126: a part of a shared file is retrieved with its whole file, so the other parts stay', async () => {
      const parts = ['Account.A1', 'Account.A2', 'Account.A3'];
      const delta = new Map([['WorkflowAlert', parts], ['Workflow', ['Account']], ['SharingOwnerRule', ['Case.R1']]]);
      const result = await parallelRetrieve(delta, CONFIG, { cwd: '/project', targetOrg: 'dev' });
      expect(execa.mock.calls.map(([, args]) => metadataOf(args))).toEqual([['Workflow:Account'], ['SharingRules:Case']]);
      expect(result.successfulMembers).toEqual([...parts.map((p) => `WorkflowAlert:${p}`), 'Workflow:Account', 'SharingOwnerRule:Case.R1']);
    });

    it('U015: without such components the batches are cut by number alone, as before', async () => {
      const delta = new Map([['CustomField', ['Account.A__c', 'Account.B__c', 'Account.C__c']], ['Workflow', ['Case', 'Lead']]]);
      await parallelRetrieve(delta, CONFIG, { cwd: '/project', targetOrg: 'dev' });
      expect(execa.mock.calls.map(([, args]) => metadataOf(args))).toEqual([
        ['CustomField:Account.A__c', 'CustomField:Account.B__c'],
        ['CustomField:Account.C__c', 'Workflow:Case'],
        ['Workflow:Lead'],
      ]);
    });
  });

  describe('a batch that failed as a whole, without outputDir (pull, retrofit, dashboard pull)', () => {
    const membersOf = (args) => args.filter((_, i) => args[i - 1] === '--metadata');
    const delta = () => new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);

    it('U015: a batch the Salesforce CLI failed in the parallel pass is run again on its own and then counts normally', async () => {
      let running = 0;
      const overlaps = [];
      const sideBySide = untilTwoRun();
      execa.mockImplementation(async (_bin, args) => {
        running += 1;
        overlaps.push(running);
        await sideBySide();
        running -= 1;
        const firstTime = execa.mock.calls.filter(([, a]) => membersOf(a).includes('ApexClass:A')).length === 1;
        if (membersOf(args).includes('ApexClass:A') && firstTime) throw cliFailure(TRACKING_STORE_ERROR, { json: false });
        return { exitCode: 0 };
      });
      const onProgress = vi.fn();

      const result = await parallelRetrieve(delta(), CONFIG, { cwd: '/project', targetOrg: 'named-org', onProgress });

      expect(execa).toHaveBeenCalledTimes(3);
      const [first, second, again] = execa.mock.calls.map(([, args]) => args);
      expect(overlaps).toEqual([1, 2, 1]);
      expect(membersOf(again)).toEqual(membersOf(first));
      expect(membersOf(second)).toEqual(['ApexClass:C']);
      expect(again[again.indexOf('--target-org') + 1]).toBe('named-org');
      expect(again).toEqual(first);
      expect(result.errors).toEqual([]);
      expect(result.retrieved).toBe(3);
      expect(result.total).toBe(3);
      expect([...result.successfulMembers].sort()).toEqual(['ApexClass:A', 'ApexClass:B', 'ApexClass:C']);
      expect(onProgress).toHaveBeenLastCalledWith({ retrieved: 3, total: 3 });
    });

    it('U015: a batch that fails again on its own is reported once, with the error and the fact that it was retried', async () => {
      execa.mockImplementation(async (_bin, args) => {
        if (membersOf(args).includes('ApexClass:A')) throw cliFailure(TRACKING_STORE_ERROR, { json: false });
        return { exitCode: 0 };
      });

      const result = await parallelRetrieve(delta(), CONFIG, { cwd: '/project', targetOrg: 'named-org' });

      expect(execa).toHaveBeenCalledTimes(3);
      expect(result.retrieved).toBe(1);
      expect(result.successfulMembers).toEqual(['ApexClass:C']);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].batch).toEqual(['ApexClass:A', 'ApexClass:B']);
      expect(result.errors[0].error).toMatch(/^Retried once on its own and failed again: /);
      expect(result.errors[0].error).toContain('isomorphic-git error');
    });

    it('U015: a batch that did not end with an exit code of the Salesforce CLI (timed out, cancelled, not started) is not run again', async () => {
      const failures = [
        Object.assign(new Error('Command timed out after 360000 milliseconds'), { timedOut: true, exitCode: undefined }),
        Object.assign(new Error('Command was canceled'), { isCanceled: true, exitCode: undefined }),
        Object.assign(new Error('spawn sf ENOENT'), { code: 'ENOENT' }),
      ];
      for (const failure of failures) {
        execa.mockReset();
        execa.mockRejectedValue(failure);
        const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, { cwd: '/project', targetOrg: 'named-org' });
        expect(execa).toHaveBeenCalledTimes(1);
        expect(result.errors).toEqual([{ batch: ['ApexClass:A'], error: failure.message }]);
      }
    });

    it('U015: a batch that fails on a metadata type the Salesforce CLI does not know is run again without that type', async () => {
      const unknown = [`${UNKNOWN_TYPE}:Author`, `${UNKNOWN_TYPE}:Viewer`];
      execa.mockImplementation(async (_bin, args) => {
        if (typesOf(args).includes(UNKNOWN_TYPE)) throw cliFailure(REGISTRY_ERROR, { json: false });
        return { exitCode: 0 };
      });
      const inventory = new Map([['ApexClass', new Set(['A'])], [UNKNOWN_TYPE, new Set(['Author', 'Viewer'])], ['Role', new Set(['CEO', 'CFO'])]]);

      const result = await parallelRetrieve(inventory, { pullCache: { batchSize: 4, parallelism: 2 } }, { cwd: '/project', targetOrg: 'named-org' });

      expect(execa).toHaveBeenCalledTimes(3);
      const again = execa.mock.calls[2][1];
      expect(membersOf(again)).toEqual(['ApexClass:A', 'Role:CEO']);
      expect(again[again.indexOf('--target-org') + 1]).toBe('named-org');
      expect(result.total).toBe(5);
      expect(result.retrieved).toBe(3);
      expect([...result.successfulMembers].sort()).toEqual(['ApexClass:A', 'Role:CEO', 'Role:CFO']);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].batch).toEqual(unknown);
      expect(result.errors[0].error).toMatch(/^Not retrievable with the Salesforce CLI: /);
      expect(result.errors[0].error).toContain(REGISTRY_ERROR.message);
      expect(result.errors[0].error).not.toContain('Command failed');
    });

    it('#126: a shared file whose parent type the Salesforce CLI does not know costs the batch nothing else', async () => {
      execa.mockImplementation(async (_bin, args) => {
        if (typesOf(args).includes('Form')) throw cliFailure(registryError('Form'), { json: false });
        return { exitCode: 0 };
      });
      const result = await parallelRetrieve(new Map([['FormSection', ['F.S']], ['ApexClass', ['A']]]), CONFIG, { cwd: '/project', targetOrg: 'named-org' });
      expect(result.successfulMembers).toEqual(['ApexClass:A']);
      expect(result.unknownTypes).toEqual(['FormSection']);
      expect(result.errors[0].batch).toEqual(['FormSection:F.S']);
    });

    it('#122: batches run one at a time unless the org is known to have no source tracking', async () => {
      const answers = [
        [NO_SOURCE_TRACKING, 2],
        [{ exitCode: 0, stdout: '{"status":0,"result":{}}' }, 1],
        [{ exitCode: 1, stdout: '{"message":"socket hang up"}' }, 1],
      ];
      for (const [answer, most] of answers) {
        let running = 0;
        let seen = 0;
        execa.mockReset();
        describeSourceMember.mockResolvedValue(answer);
        execa.mockImplementation(async () => {
          running += 1;
          seen = Math.max(seen, running);
          await new Promise((resolve) => setTimeout(resolve, 20));
          running -= 1;
          return { exitCode: 0 };
        });
        const result = await parallelRetrieve(delta(), CONFIG, { cwd: '/project', targetOrg: 'named-org' });
        expect([seen, result.retrieved]).toEqual([most, 3]);
        expect(describeSourceMember.mock.lastCall[1]).toEqual(['sobject', 'describe', '--sobject', 'SourceMember', '--use-tooling-api', '--target-org', 'named-org', '--json']);
      }
    });

    it('#122: a damaged tracking store is explained once, and the long sf command is left out', async () => {
      const command = `sf project retrieve start ${'--metadata ApexClass:A '.repeat(200)}`;
      const failure = cliFailure(TRACKING_STORE_ERROR, { json: false });
      failure.message = failure.message.replace('sf project retrieve start', () => command);
      execa.mockRejectedValue(Object.assign(failure, { command, escapedCommand: command }));
      const { errors } = await parallelRetrieve(delta(), CONFIG, { cwd: '/project', targetOrg: 'named-org' });
      expect(errors).toHaveLength(2);
      expect(errors[0].error).toContain('.sf/orgs/<id of the org>/localSourceTracking');
      expect(errors[0].error).toContain('sf project reset tracking --no-prompt --target-org named-org');
      expect(errors[1].error).not.toContain('localSourceTracking');
      for (const { error } of errors) {
        expect(error).toContain('Invalid checksum in GitIndex buffer');
        expect(error).not.toContain('--metadata');
      }
    });

    it.each([true, false])('U019: a cancel during the question about source tracking starts no batch (endRunning: %s)', async (endRunning) => {
      const controller = new AbortController();
      execa.mockReset();
      describeSourceMember.mockImplementation(async () => {
        controller.abort();
        return { exitCode: 0, stdout: '{"status":0,"result":{}}' };
      });
      const result = await parallelRetrieve(delta(), CONFIG, { cwd: '/project', targetOrg: 'named-org', signal: controller.signal, endRunning });
      expect(execa).not.toHaveBeenCalled();
      expect(result.retrieved).toBe(0);
      expect(result.errors.map(({ error }) => error)).toEqual(['Cancelled before it was retrieved.', 'Cancelled before it was retrieved.']);
    });

    it('U019: with endRunning false a cancel leaves the running batch alone and starts no waiting one', async () => {
      const controller = new AbortController();
      describeSourceMember.mockResolvedValue({ exitCode: 0, stdout: '{"status":0,"result":{}}' });
      execa.mockReset();
      execa.mockImplementation(async () => {
        controller.abort();
        return { exitCode: 0 };
      });
      const result = await parallelRetrieve(delta(), CONFIG, { cwd: '/project', targetOrg: 'named-org', signal: controller.signal, endRunning: false });
      expect(execa).toHaveBeenCalledTimes(1);
      expect(execa.mock.calls[0][2]).not.toHaveProperty('cancelSignal');
      expect(result.successfulMembers).toHaveLength(2);
      expect(result.errors).toHaveLength(1);
    });

    it('U015: nothing is run again once the caller has cancelled', async () => {
      const controller = new AbortController();
      execa.mockImplementation(async () => {
        controller.abort();
        throw cliFailure(TRACKING_STORE_ERROR, { json: false });
      });

      const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, {
        cwd: '/project',
        targetOrg: 'named-org',
        signal: controller.signal,
      });

      expect(execa).toHaveBeenCalledTimes(1);
      expect(result.errors).toHaveLength(1);
      expect(result.retrieved).toBe(0);
    });
  });

  describe('with outputDir', () => {
    let dir;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-parallel-retrieve-'));
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const stagedFile = (args, rel, body) => {
      const at = args.indexOf('--output-dir');
      if (at === -1) throw new Error('retrieve ran without --output-dir');
      const staging = args[at + 1];
      const file = path.join(staging, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
    };

    const membersOf = (args) => args.filter((_, i) => args[i - 1] === '--metadata');
    const stagingOf = (args) => args[args.indexOf('--output-dir') + 1];
    const classFile = (args, name) => path.join(stagingOf(args), 'classes', `${name}.cls`);
    /** The captured result, with the `files` this retrieve reports. */
    const reportOf = (files, result = {}) => ({
      exitCode: 0,
      stdout: JSON.stringify({ ...WRITTEN, result: { ...WRITTEN.result, files, ...result } }),
    });
    /** One entry of `files`, with the keys of the captured ones. */
    const written = (args, name) => ({
      ...WRITTEN.result.files[0],
      fullName: name,
      type: 'ApexClass',
      filePath: classFile(args, name),
    });

    it('U116: gives each batch its own --output-dir, then moves the files into one tree under outputDir', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockImplementation(async (_bin, args) => {
        expect(RETRIEVE_FLAGS['output-dir'].exclusive).toEqual(['package-name', 'source-dir']);
        expect(args).not.toContain('--source-dir');
        const names = membersOf(args).map((member) => member.split(':')[1]);
        for (const name of names) stagedFile(args, path.join('classes', `${name}.cls`), name);
        return reportOf(names.map((name) => written(args, name)));
      });
      const delta = new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);

      const result = await parallelRetrieve(delta, CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.errors).toEqual([]);
      expect(result.retrieved).toBe(3);
      expect(result.files).toBe(3);
      const stagingDirs = execa.mock.calls.map(([, args]) => args[args.indexOf('--output-dir') + 1]);
      expect(new Set(stagingDirs).size).toBe(2);
      for (const [i, staging] of stagingDirs.entries()) {
        expect(path.isAbsolute(staging)).toBe(true);
        const { cwd } = execa.mock.calls[i][2];
        expect(path.relative(cwd, staging)).toMatch(/^backup[\\/]sfdt-batch-000[12]$/);
        expect(fs.existsSync(cwd)).toBe(false);
      }
      expect(fs.readdirSync(outputDir)).toEqual(['classes']);
      expect(fs.readdirSync(path.join(outputDir, 'classes')).sort()).toEqual(['A.cls', 'B.cls', 'C.cls']);
    });

    it('U115: no batch retrieves into a directory with a path part that starts with a dot', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockImplementation(async (_bin, args) => {
        for (const member of membersOf(args)) stagedFile(args, path.join('classes', `${member.split(':')[1]}.cls`), member);
        return { exitCode: 0 };
      });
      const delta = new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);

      await parallelRetrieve(delta, CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(execa).toHaveBeenCalledTimes(2);
      for (const [, args, { cwd }] of execa.mock.calls) {
        const below = path.relative(cwd, stagingOf(args)).split(path.sep);
        expect(below.filter((part) => part.startsWith('.'))).toEqual([]);
      }
    });

    it('U115: a batch the Salesforce CLI reports as successful but that wrote no file is an error, not a success', async () => {
      const outputDir = path.join(dir, 'backup');
      expect(NOTHING_WRITTEN).toMatchObject({ status: 0, result: { success: true, status: 'Succeeded', files: [] } });
      expect(NOTHING_WRITTEN.result.fileProperties.length).toBeGreaterThan(0);
      execa.mockResolvedValue({ exitCode: 0, stdout: JSON.stringify(NOTHING_WRITTEN) });
      const delta = new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);
      const onProgress = vi.fn();

      const result = await parallelRetrieve(delta, CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir, onProgress });

      expect(result.retrieved).toBe(0);
      expect(result.total).toBe(3);
      expect(result.files).toBe(0);
      expect(result.successfulMembers).toEqual([]);
      expect(onProgress).toHaveBeenLastCalledWith({ retrieved: 0, total: 3 });
      expect(result.errors.map((e) => e.batch)).toEqual([['ApexClass:A', 'ApexClass:B'], ['ApexClass:C']]);
      for (const { error } of result.errors) {
        expect(error).toMatch(/wrote no file/);
        expect(error).toMatch(/\.forceignore/);
      }
      expect(fs.existsSync(outputDir) ? fs.readdirSync(outputDir) : []).toEqual([]);
    });

    it('U115: retrieving into an output directory asks the Salesforce CLI for its JSON report', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockImplementation(async (_bin, args) => {
        stagedFile(args, path.join('classes', 'A.cls'), 'A');
        return reportOf([written(args, 'A')]);
      });

      await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      const args = execa.mock.calls[0][1];
      expect(args).toContain('--json');
      expect(RETRIEVE_FLAGS.json.type).toBe('boolean');
    });

    it('U115: every retrieve runs in a throwaway project of its own, outside the project, and ignores no conflict', async () => {
      const outputDir = path.join(dir, 'backup');
      const seen = [];
      const sideBySide = untilTwoRun();
      execa.mockImplementation(async (_bin, args, { cwd }) => {
        const names = membersOf(args).map((member) => member.split(':')[1]);
        const { packageDirectories } = JSON.parse(fs.readFileSync(path.join(cwd, 'sfdx-project.json'), 'utf8'));
        const empty = packageDirectories.map((d) => fs.readdirSync(path.join(cwd, d.path)));
        seen.push({ cwd, empty });
        await sideBySide();
        if (names.includes('A') && execa.mock.calls.length < 3) throw cliFailure(TRACKING_STORE_ERROR);
        for (const name of names) stagedFile(args, path.join('classes', `${name}.cls`), name);
        return reportOf(names.map((name) => written(args, name)));
      });

      const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A', 'B', 'C'])]]), CONFIG, {
        cwd: dir,
        targetOrg: 'named-org',
        outputDir,
      });

      expect(result).toMatchObject({ retrieved: 3, total: 3, files: 3, errors: [] });
      expect(seen).toHaveLength(3);
      expect(new Set(seen.map((s) => s.cwd)).size).toBe(3);
      for (const { cwd, empty } of seen) {
        expect(path.relative(fs.realpathSync(dir), cwd).startsWith('..')).toBe(true);
        expect(empty).toEqual([[]]);
        expect(fs.existsSync(cwd)).toBe(false);
      }
      for (const [, args] of execa.mock.calls) {
        expect(args).toEqual([
          'project', 'retrieve', 'start', ...membersOf(args).flatMap((m) => ['--metadata', m]),
          '--target-org', 'named-org', '--output-dir', stagingOf(args), '--json',
        ]);
      }
    });

    describe('the throwaway projects', () => {
      let temp;
      beforeEach(() => {
        temp = path.join(dir, 'temp');
        fs.mkdirSync(temp);
        vi.stubEnv('TMPDIR', temp);
        vi.stubEnv('TEMP', temp);
        vi.stubEnv('TMP', temp);
      });
      afterEach(() => vi.unstubAllEnvs());
      const listeners = () => ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'].map((name) => process.listenerCount(name));
      const run = (options = {}) =>
        parallelRetrieve(new Map([['ApexClass', new Set(['A', 'B', 'C'])]]), CONFIG, {
          cwd: dir, targetOrg: 'named-org', outputDir: path.join(dir, 'backup'), ...options,
        });
      const retrieveAll = async (_bin, args) => {
        expect(fs.readdirSync(temp).length).toBeGreaterThan(0);
        const names = membersOf(args).map((member) => member.split(':')[1]);
        for (const name of names) stagedFile(args, path.join('classes', `${name}.cls`), name);
        return reportOf(names.map((name) => written(args, name)));
      };

      it('U115: are gone after a retrieve that worked, a batch that failed, and a sf that could not be started', async () => {
        const before = listeners();
        execa.mockImplementation(retrieveAll);
        expect((await run()).errors).toEqual([]);
        expect(fs.readdirSync(temp)).toEqual([]);

        for (const error of [cliFailure(TRACKING_STORE_ERROR), Object.assign(new Error('spawn sf ENOENT'), { code: 'ENOENT' })]) {
          execa.mockImplementation(async (bin, args) => {
            await retrieveAll(bin, args);
            throw error;
          });
          expect((await run()).errors).toHaveLength(2);
          expect(fs.readdirSync(temp)).toEqual([]);
        }
        expect(listeners()).toEqual(before);
      });

      it('U115: are gone when the caller throws in the middle of the run', async () => {
        execa.mockImplementation(retrieveAll);
        const onProgress = () => {
          throw new Error('the progress line broke');
        };
        await expect(run({ onProgress })).rejects.toThrow('the progress line broke');
        expect(fs.readdirSync(temp)).toEqual([]);
      });

      it('U115: one that cannot be made fails its batch, and no retrieve runs in the project instead', async () => {
        fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{ not json');
        const result = await run();
        expect(execa).not.toHaveBeenCalled();
        expect(result.retrieved).toBe(0);
        expect(result.errors.map((e) => e.batch)).toEqual([['ApexClass:A', 'ApexClass:B'], ['ApexClass:C']]);
        for (const { error } of result.errors) expect(error).toMatch(/sfdx-project\.json could not be read/);
        expect(fs.readdirSync(temp)).toEqual([]);
      });
    });

    it('U115: only a component with a reported file that is on disk counts as retrieved', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockImplementation(async (_bin, args) => {
        const members = membersOf(args).map((m) => m.split(':')[1]);
        for (const name of members.filter((n) => n !== 'B')) stagedFile(args, path.join('classes', `${name}.cls`), name);
        return reportOf(members.map((name) => written(args, name)));
      });
      const delta = new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);

      const result = await parallelRetrieve(delta, CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.retrieved).toBe(2);
      expect(result.total).toBe(3);
      expect(result.files).toBe(2);
      expect(result.successfulMembers.sort()).toEqual(['ApexClass:A', 'ApexClass:C']);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].batch).toEqual(['ApexClass:B']);
      expect(result.errors[0].error).toMatch(/no file for 1 of 2 component\(s\)/);
      expect(result.errors[0].error).toContain('ApexClass:B');
      expect(fs.readdirSync(path.join(outputDir, 'classes')).sort()).toEqual(['A.cls', 'C.cls']);
    });

    it('U115: a component the Salesforce CLI does not report at all is not counted either', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockImplementation(async (_bin, args) => {
        stagedFile(args, path.join('classes', 'A.cls'), 'A');
        return reportOf([written(args, 'A')]);
      });
      const delta = new Map([['ApexClass', new Set(['A', 'B'])]]);

      const result = await parallelRetrieve(delta, CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.retrieved).toBe(1);
      expect(result.successfulMembers).toEqual(['ApexClass:A']);
      expect(result.errors.map((e) => e.batch)).toEqual([['ApexClass:B']]);
    });

    it('U115: a name with percent-encoded characters matches its file whichever way the report spells it', async () => {
      const outputDir = path.join(dir, 'backup');
      const listed = ['Account-Account %28Marketing%29 Layout', 'Case-Case %28Support%29 Layout'];
      execa.mockImplementation(async (_bin, args) => {
        stagedFile(args, path.join('layouts', 'one.layout-meta.xml'), 'one');
        stagedFile(args, path.join('layouts', 'two.layout-meta.xml'), 'two');
        const entry = (fullName, file) => ({
          ...WRITTEN.result.files[0],
          fullName,
          type: 'Layout',
          filePath: path.join(stagingOf(args), 'layouts', file),
        });
        return reportOf([entry(listed[0], 'one.layout-meta.xml'), entry('Case-Case (Support) Layout', 'two.layout-meta.xml')]);
      });

      const result = await parallelRetrieve(new Map([['Layout', new Set(listed)]]), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.retrieved).toBe(2);
      expect(result.errors).toEqual([]);
    });

    it("U115: a component the Salesforce CLI could not retrieve carries the CLI's own reason", async () => {
      const outputDir = path.join(dir, 'backup');
      const problem = "Entity of type 'ApexClass' named 'B' cannot be found";
      execa.mockImplementation(async (_bin, args) => {
        stagedFile(args, path.join('classes', 'A.cls'), 'A');
        return reportOf([
          { fullName: 'B', type: 'ApexClass', state: 'Failed', error: problem, problemType: 'Error' },
          written(args, 'A'),
        ]);
      });
      const delta = new Map([['ApexClass', new Set(['A', 'B'])]]);

      const result = await parallelRetrieve(delta, CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.retrieved).toBe(1);
      expect(result.errors).toEqual([{ batch: ['ApexClass:B'], error: `ApexClass:B: ${problem}` }]);
    });

    it('U115: a retrieve that ends unsuccessful is an error even when the exit code is 0', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockImplementation(async (_bin, args) => {
        stagedFile(args, path.join('classes', 'A.cls'), 'A');
        return reportOf([written(args, 'A')], { success: false, status: 'Failed', errorMessage: 'UNKNOWN_EXCEPTION: boom' });
      });

      const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.retrieved).toBe(0);
      expect(result.files).toBe(0);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].error).toMatch(/Failed/);
      expect(result.errors[0].error).toContain('UNKNOWN_EXCEPTION: boom');
      expect(fs.existsSync(outputDir) ? fs.readdirSync(outputDir) : []).toEqual([]);
    });

    it('U115: a batch the Salesforce CLI refuses reports the message of its error, not the whole JSON', async () => {
      const outputDir = path.join(dir, 'backup');
      const envelope = CLI_ERRORS.namedOrgNotFound;
      execa.mockRejectedValue(
        Object.assign(new Error(`Command failed with exit code 2: sf project retrieve start\n${JSON.stringify(envelope)}`), {
          exitCode: 2,
          stdout: JSON.stringify(envelope, null, 2),
        }),
      );

      const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, { cwd: dir, targetOrg: 'no-such-alias', outputDir });

      expect(result.retrieved).toBe(0);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].error).toContain('No authorization information found for no-such-alias');
      expect(result.errors[0].error).not.toContain('"exitCode"');
    });

    it('U116: a failed batch leaves nothing behind and does not stop the others', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockImplementation(async (_bin, args) => {
        const names = membersOf(args).map((member) => member.split(':')[1]);
        for (const name of names) stagedFile(args, path.join('classes', `${name}.cls`), name);
        if (names.includes('A')) throw new Error('retrieve failed');
        return reportOf(names.map((name) => written(args, name)));
      });
      const delta = new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);

      const result = await parallelRetrieve(delta, CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].batch).toEqual(['ApexClass:A', 'ApexClass:B']);
      expect(result.retrieved).toBe(1);
      expect(result.successfulMembers).toEqual(['ApexClass:C']);
      expect(fs.readdirSync(outputDir)).toEqual(['classes']);
      expect(fs.readdirSync(path.join(outputDir, 'classes'))).toEqual(['C.cls']);
    });

    const UNREADABLE_REPORTS = {
      'no stdout at all': undefined,
      'an empty stdout': '',
      'text that is not JSON': 'Warning: something\nnot json at all\n',
      'JSON with no result': JSON.stringify({ status: 0, warnings: [] }),
      'a result with no files key': JSON.stringify({ status: 0, result: { done: true, status: 'Succeeded', success: true } }),
      'files that is not a list': JSON.stringify({ status: 0, result: { success: true, files: { 0: 'classes/A.cls' } } }),
      'files that is a number': JSON.stringify({ status: 0, result: { success: true, files: 2 } }),
    };

    for (const [what, stdout] of Object.entries(UNREADABLE_REPORTS)) {
      it(`U115: with ${what} no component is confirmed, the files are kept and the batch says why`, async () => {
        const outputDir = path.join(dir, 'backup');
        execa.mockImplementation(async (_bin, args) => {
          const [first] = membersOf(args).map((member) => member.split(':')[1]);
          stagedFile(args, path.join('classes', `${first}.cls`), first);
          return { exitCode: 0, ...(stdout === undefined ? {} : { stdout }) };
        });
        const delta = new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);
        const onProgress = vi.fn();

        const result = await parallelRetrieve(delta, CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir, onProgress });

        expect(result.retrieved).toBe(0);
        expect(result.successfulMembers).toEqual([]);
        expect(onProgress).toHaveBeenLastCalledWith({ retrieved: 0, total: 3 });
        expect(result.total).toBe(3);
        expect(result.files).toBe(2);
        expect(result.errors.map((e) => e.batch)).toEqual([['ApexClass:A', 'ApexClass:B'], ['ApexClass:C']]);
        for (const { error } of result.errors) {
          expect(error).toMatch(/report .*could not be read/);
          expect(error).toMatch(/1 file\(s\)/);
        }
        expect(fs.readdirSync(path.join(outputDir, 'classes')).sort()).toEqual(['A.cls', 'C.cls']);
      });
    }

    it('U115: with no readable report and no file on disk the batch is an error that says both', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockResolvedValue({ exitCode: 0, stdout: '' });

      const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.retrieved).toBe(0);
      expect(result.files).toBe(0);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].error).toMatch(/report .*could not be read/);
      expect(result.errors[0].error).toMatch(/wrote no file/);
      expect(result.errors[0].error).not.toMatch(/reported success/);
    });

    it('U115: a reported path outside the batch folder confirms nothing', async () => {
      const outputDir = path.join(dir, 'backup');
      const outside = path.join(dir, 'force-app', 'classes', 'A.cls');
      fs.mkdirSync(path.dirname(outside), { recursive: true });
      fs.writeFileSync(outside, 'the working copy');
      execa.mockImplementation(async (_bin, args) => {
        stagedFile(args, path.join('classes', 'A.cls'), 'A');
        return reportOf([{ ...written(args, 'A'), filePath: outside }]);
      });

      const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.retrieved).toBe(0);
      expect(result.successfulMembers).toEqual([]);
      expect(result.errors.map((e) => e.batch)).toEqual([['ApexClass:A']]);
      expect(fs.readFileSync(outside, 'utf8')).toBe('the working copy');
    });

    it('U115: a link in the batch folder to a file outside it is not a retrieved file', async () => {
      const outputDir = path.join(dir, 'backup');
      const outside = path.join(dir, 'force-app', 'classes', 'A.cls');
      fs.mkdirSync(path.dirname(outside), { recursive: true });
      fs.writeFileSync(outside, 'the working copy');
      execa.mockImplementation(async (_bin, args) => {
        fs.mkdirSync(path.dirname(classFile(args, 'A')), { recursive: true });
        fs.symlinkSync(outside, classFile(args, 'A'));
        return reportOf([written(args, 'A'), { ...written(args, 'A'), filePath: outside }]);
      });

      const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.retrieved).toBe(0);
      expect(result.files).toBe(0);
      expect(result.errors).toHaveLength(1);
      expect(fs.existsSync(outputDir) ? fs.readdirSync(outputDir) : []).toEqual([]);
      expect(fs.readFileSync(outside, 'utf8')).toBe('the working copy');
    });

    it('U115: entries of the report that are not objects, or have no path, confirm nothing', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockImplementation(async (_bin, args) => {
        for (const name of ['A', 'B']) stagedFile(args, path.join('classes', `${name}.cls`), name);
        const { filePath: _dropped, ...noPath } = written(args, 'A');
        return reportOf([null, 'classes/A.cls', 7, noPath, { ...written(args, 'A'), filePath: 42 }, { filePath: classFile(args, 'B') }]);
      });
      const delta = new Map([['ApexClass', new Set(['A', 'B'])]]);

      const result = await parallelRetrieve(delta, CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.retrieved).toBe(0);
      expect(result.files).toBe(2);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].batch).toEqual(['ApexClass:A', 'ApexClass:B']);
    });

    it('U115: a component the report names several times counts once, and so does its file', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockImplementation(async (_bin, args) => {
        stagedFile(args, path.join('classes', 'A.cls'), 'A');
        return reportOf([written(args, 'A'), written(args, 'A'), written(args, 'A')]);
      });
      const delta = new Map([['ApexClass', new Set(['A', 'B'])]]);

      const result = await parallelRetrieve(delta, CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.retrieved).toBe(1);
      expect(result.successfulMembers).toEqual(['ApexClass:A']);
      expect(result.files).toBe(1);
      expect(result.errors.map((e) => e.batch)).toEqual([['ApexClass:B']]);
    });

    it('U115: a member listed twice is retrieved and counted once', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockImplementation(async (_bin, args) => {
        const names = membersOf(args).map((member) => member.split(':')[1]);
        for (const name of names) stagedFile(args, path.join('classes', `${name}.cls`), name);
        return reportOf(names.map((name) => written(args, name)));
      });

      const result = await parallelRetrieve(new Map([['ApexClass', ['A', 'A', 'B']]]), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.total).toBe(2);
      expect(result.retrieved).toBe(2);
      expect(result.successfulMembers).toEqual(['ApexClass:A', 'ApexClass:B']);
      expect(result.files).toBe(2);
    });

    it('U115: a file two batches both write is one file in the output', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockImplementation(async (_bin, args) => {
        const names = membersOf(args).map((member) => member.split(':')[1]);
        stagedFile(args, path.join('classes', 'Shared.cls'), names.join(','));
        return reportOf(names.map((name) => ({ ...written(args, name), filePath: classFile(args, 'Shared') })));
      });
      const delta = new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);

      const result = await parallelRetrieve(delta, CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(execa).toHaveBeenCalledTimes(2);
      expect(fs.readdirSync(path.join(outputDir, 'classes'))).toEqual(['Shared.cls']);
      expect(result.files).toBe(1);
    });

    describe('components that share one file', () => {
      const NS = 'xmlns="http://soap.sforce.com/2006/04/metadata"';
      const LABELS = path.join('labels', 'CustomLabels.labels-meta.xml');
      const ELEMENTS = { CustomLabel: 'labels', WorkflowAlert: 'alerts', WorkflowRule: 'rules' };
      const xmlOf = (root, children) =>
        `<?xml version="1.0" encoding="UTF-8"?>\n<${root} ${NS}>\n` +
        children.map(([element, name]) => `    <${element}>\n        <fullName>${name}</fullName>\n    </${element}>\n`).join('') +
        `</${root}>\n`;
      const namesIn = (file) => [...fs.readFileSync(file, 'utf8').matchAll(/<fullName>([^<]*)</g)].map((m) => m[1]).sort();
      /** The members a call asks for, by --metadata or by the package.xml of --manifest. */
      const requested = (args) => {
        const at = args.indexOf('--manifest');
        if (at === -1) return membersOf(args);
        const xml = fs.readFileSync(args[at + 1], 'utf8');
        return [...xml.matchAll(/<types>([\s\S]*?)<\/types>/g)].flatMap(([, block]) =>
          [...block.matchAll(/<members>(.*?)<\/members>/g)].map((m) => `${/<name>(.*?)<\/name>/.exec(block)[1]}:${m[1]}`),
        );
      };
      /** A Salesforce CLI that leaves `missing` out of the shared files without a word. */
      const cli = ({ missing = [] } = {}) => async (_bin, args) => {
        const files = [];
        const shared = new Map();
        for (const member of requested(args)) {
          const [type, name] = member.split(':');
          if (!ELEMENTS[type]) {
            stagedFile(args, path.join('classes', `${name}.cls`), name);
            files.push(written(args, name));
            continue;
          }
          const [parent, fullName, child, rel] =
            type === 'CustomLabel'
              ? ['CustomLabels', 'CustomLabels', name, LABELS]
              : ['Workflow', name.split('.')[0], name.split('.')[1], path.join('workflows', `${name.split('.')[0]}.workflow-meta.xml`)];
          if (!shared.has(rel)) shared.set(rel, { parent, fullName, children: [] });
          if (!missing.includes(member)) shared.get(rel).children.push([ELEMENTS[type], child]);
        }
        for (const [rel, { parent, fullName, children }] of shared) {
          stagedFile(args, rel, xmlOf(parent, children));
          files.push({ ...WRITTEN.result.files[0], type: parent, fullName, filePath: path.join(stagingOf(args), rel) });
        }
        return reportOf(files);
      };
      const run = (delta, config = CONFIG) =>
        parallelRetrieve(new Map(Object.entries(delta)), config, { cwd: dir, targetOrg: 'named-org', outputDir: path.join(dir, 'backup') });

      it('U115: labels that would fall into two batches are all in the one labels file of the output, and count', async () => {
        execa.mockImplementation(cli());

        const result = await run({ ApexClass: ['One'], CustomLabel: ['A', 'B', 'C'], ApexTrigger: [] });

        expect(namesIn(path.join(dir, 'backup', LABELS))).toEqual(['A', 'B', 'C']);
        expect(result.errors).toEqual([]);
        expect(result.retrieved).toBe(4);
        expect(result.files).toBe(2);
      });

      it('U115: the parts of one workflow file are retrieved together, also when they are of different types', async () => {
        execa.mockImplementation(cli());

        const result = await run({
          WorkflowAlert: ['Case.A1', 'Lead.L1', 'Case.A2'],
          ApexClass: ['One'],
          WorkflowRule: ['Case.R1', 'Lead.R2'],
        });

        expect(namesIn(path.join(dir, 'backup', 'workflows', 'Case.workflow-meta.xml'))).toEqual(['A1', 'A2', 'R1']);
        expect(namesIn(path.join(dir, 'backup', 'workflows', 'Lead.workflow-meta.xml'))).toEqual(['L1', 'R2']);
        expect(result.errors).toEqual([]);
        expect(result.retrieved).toBe(6);
      });

      it('U115: a component that is missing from the shared file is not counted, although the file is there', async () => {
        execa.mockImplementation(cli({ missing: ['CustomLabel:B'] }));

        const result = await run({ CustomLabel: ['A', 'B', 'C'] });

        expect(result.successfulMembers).toEqual(['CustomLabel:A', 'CustomLabel:C']);
        expect(result.retrieved).toBe(2);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].batch).toEqual(['CustomLabel:B']);
        expect(result.errors[0].error).toMatch(/file .*written.*does not hold/);
        expect(result.errors[0].error).toContain('CustomLabel:B');
      });

      it('a label the report names is not counted when the labels file does not hold it', async () => {
        execa.mockImplementation(async (_bin, args) => {
          stagedFile(args, LABELS, xmlOf('CustomLabels', [['labels', 'A']]));
          return reportOf(['A', 'B'].map((fullName) => ({
            ...WRITTEN.result.files[0], type: 'CustomLabel', fullName, filePath: path.join(stagingOf(args), LABELS),
          })));
        });
        const result = await run({ CustomLabel: ['A', 'B'] });
        expect(result.successfulMembers).toEqual(['CustomLabel:A']);
      });

      it('components whose files could not be moved into the output are not counted', async () => {
        fs.writeFileSync(path.join(dir, 'backup'), 'a file where the output folder should be');
        execa.mockImplementation(cli());
        const result = await run({ ApexClass: ['One'] });
        expect(result.errors[0].error).toMatch(/Could not move retrieved files/);
        expect(result.retrieved).toBe(0);
      });

      it('U115: a component is looked for as an element of its own type, by its whole name', async () => {
        execa.mockImplementation(async (_bin, args) => {
          const rel = path.join('workflows', 'Case.workflow-meta.xml');
          stagedFile(args, rel, xmlOf('Workflow', [['rules', 'Same'], ['alerts', 'Longer &amp; Name']]));
          return reportOf([{ ...WRITTEN.result.files[0], type: 'Workflow', fullName: 'Case', filePath: path.join(stagingOf(args), rel) }]);
        });

        const result = await run({ WorkflowAlert: ['Case.Same', 'Case.Longer', 'Case.Longer %26 Name'], WorkflowRule: ['Case.Same'] });

        expect(result.successfulMembers).toEqual(['WorkflowAlert:Case.Longer %26 Name', 'WorkflowRule:Case.Same']);
        expect(result.errors.flatMap((e) => e.batch)).toEqual(['WorkflowAlert:Case.Same', 'WorkflowAlert:Case.Longer']);
      });

      it('U115: a component that cannot be looked up in its shared file is not counted, and the file is not said to lack it', async () => {
        const rel = path.join('managedTopics', 'Site.managedTopics-meta.xml');
        execa.mockImplementation(async (_bin, args) => {
          stagedFile(args, rel, `<ManagedTopics ${NS}><managedTopic><name>One</name></managedTopic></ManagedTopics>`);
          return reportOf([{ ...WRITTEN.result.files[0], type: 'ManagedTopics', fullName: 'Site', filePath: path.join(stagingOf(args), rel) }]);
        });

        const result = await run({ ManagedTopics: ['Site'], ManagedTopic: ['Site.One'] });

        expect(result.successfulMembers).toEqual(['ManagedTopics:Site']);
        expect(result.errors.map((e) => e.batch)).toEqual([['ManagedTopic:Site.One']]);
        expect(result.errors[0].error).toMatch(/reported no file for 1 of 2/);
      });

      it('U115: a component the report names with a file of its own (a project with a decomposition preset) counts', async () => {
        execa.mockImplementation(async (_bin, args) => {
          const names = requested(args).map((member) => member.split(':')[1]);
          for (const name of names) {
            stagedFile(args, path.join('labels', `${name}.label-meta.xml`), `<CustomLabel><fullName>${name}</fullName></CustomLabel>`);
          }
          return reportOf(
            names.map((name) => ({
              ...WRITTEN.result.files[0],
              type: 'CustomLabel',
              fullName: name,
              filePath: path.join(stagingOf(args), 'labels', `${name}.label-meta.xml`),
            })),
          );
        });

        const result = await run({ CustomLabel: ['A', 'B'] });

        expect(result.retrieved).toBe(2);
        expect(result.errors).toEqual([]);
      });

      it('U115: a group larger than a batch is one retrieve, named by a manifest that is gone afterwards', async () => {
        const labels = Array.from({ length: 5 }, (_, i) => `Label_${i}`);
        const manifests = [];
        const answer = cli();
        execa.mockImplementation(async (bin, args) => {
          if (args.includes('--manifest')) {
            const file = args[args.indexOf('--manifest') + 1];
            manifests.push({ file, asked: requested(args) });
            expect(membersOf(args)).toEqual([]);
          }
          return answer(bin, args);
        });

        const result = await run({ CustomLabel: labels, ApexClass: ['One', 'Two'] });

        expect(manifests.map((m) => m.asked)).toEqual([labels.map((name) => `CustomLabel:${name}`)]);
        expect(fs.existsSync(manifests[0].file)).toBe(false);
        expect(execa).toHaveBeenCalledTimes(2);
        expect(namesIn(path.join(dir, 'backup', LABELS))).toEqual(labels);
        expect(result.retrieved).toBe(7);
      });

      it('U115: they stay together when their batch is retrieved again, as it is and without an unknown type', async () => {
        const answers = [cliFailure(registryError('NoSuchType')), cliFailure(TRACKING_STORE_ERROR)];
        const seen = [];
        const answer = cli();
        execa.mockImplementation(async (bin, args) => {
          const asked = requested(args);
          seen.push(asked);
          if (asked.some((member) => member.startsWith('CustomLabel:')) && answers.length > 0) throw answers.shift();
          return answer(bin, args);
        });

        const result = await run(
          { NoSuchType: ['X'], CustomLabel: ['A', 'B', 'C'], ApexClass: ['One'] },
          { pullCache: { batchSize: 4, parallelism: 2 } },
        );

        const withLabels = seen.filter((asked) => asked.some((member) => member.startsWith('CustomLabel:')));
        expect(withLabels).toEqual([
          ['NoSuchType:X', 'CustomLabel:A', 'CustomLabel:B', 'CustomLabel:C'],
          ['CustomLabel:A', 'CustomLabel:B', 'CustomLabel:C'],
          ['CustomLabel:A', 'CustomLabel:B', 'CustomLabel:C'],
        ]);
        expect(namesIn(path.join(dir, 'backup', LABELS))).toEqual(['A', 'B', 'C']);
        expect(result.retrieved).toBe(4);
        expect(result.errors.map((e) => e.batch)).toEqual([['NoSuchType:X']]);
      });
    });

    describe('a failure the report names no component for', () => {
      const NAMELESS = FAILED_WITHOUT_NAMES.result.files.filter((file) => file.state === 'Failed');
      const [FIRST_REASON, SECOND_REASON] = NAMELESS.map((file) => file.error);
      const ONE_BATCH = { pullCache: { batchSize: 10, parallelism: 2 } };
      /** The captured report, its written entries moved into this retrieve's folder, and those files written. */
      const captured = (args, { write = true } = {}) => {
        const files = FAILED_WITHOUT_NAMES.result.files.map((file) => {
          if (typeof file.filePath !== 'string') return file;
          const rel = file.filePath.split('sfdt-batch-0001/')[1];
          if (write) stagedFile(args, rel, file.fullName);
          return { ...file, filePath: path.join(stagingOf(args), rel) };
        });
        return { exitCode: 0, stdout: JSON.stringify({ ...FAILED_WITHOUT_NAMES, result: { ...FAILED_WITHOUT_NAMES.result, files } }) };
      };

      it('U115: the capture is a successful retrieve whose Failed entries have an empty type and an empty name', () => {
        expect(FAILED_WITHOUT_NAMES).toMatchObject({ status: 0, result: { success: true, status: 'Succeeded' } });
        expect(NAMELESS).toHaveLength(2);
        for (const file of NAMELESS) expect(file).toMatchObject({ fullName: '', type: '', state: 'Failed' });
        expect(FIRST_REASON).not.toBe(SECOND_REASON);
        expect(FIRST_REASON).toMatch(/^Not a registered filter type: /);
      });

      it('U115: its reasons are given for the components of the batch that have no file', async () => {
        const outputDir = path.join(dir, 'backup');
        execa.mockImplementation(async (_bin, args) => captured(args));
        const delta = new Map([
          ['CustomObject', new Set(['ConversationEntryCopy', 'ConvEntryRelatedRecordCopy'])],
          ['LightningComponentBundle', new Set(['orgMarker'])],
          ['Role', new Set(['SVPSalesMarketing'])],
        ]);

        const result = await parallelRetrieve(delta, ONE_BATCH, { cwd: dir, targetOrg: 'named-org', outputDir });

        expect(result.successfulMembers.sort()).toEqual(['LightningComponentBundle:orgMarker', 'Role:SVPSalesMarketing']);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].batch).toEqual(['CustomObject:ConversationEntryCopy', 'CustomObject:ConvEntryRelatedRecordCopy']);
        expect(result.errors[0].error).toMatch(/reported no file for 2 of 4 component\(s\)/);
        expect(result.errors[0].error).toMatch(/without naming a component/);
        expect(result.errors[0].error).toContain(FIRST_REASON);
        expect(result.errors[0].error).toContain(SECOND_REASON);
        expect(result.errors[0].error).not.toMatch(/\.forceignore/);
      });

      it('U115: they are reported also when every component of the batch has a file', async () => {
        const outputDir = path.join(dir, 'backup');
        execa.mockImplementation(async (_bin, args) => captured(args));
        const delta = new Map([
          ['LightningComponentBundle', new Set(['orgMarker'])],
          ['Role', new Set(['SVPSalesMarketing'])],
        ]);

        const result = await parallelRetrieve(delta, ONE_BATCH, { cwd: dir, targetOrg: 'named-org', outputDir });

        expect(result.retrieved).toBe(2);
        expect(result.files).toBe(4);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].batch).toEqual([]);
        expect(result.errors[0].error).toMatch(/2 failure\(s\) .*without naming a component/);
        expect(result.errors[0].error).toContain(FIRST_REASON);
        expect(result.errors[0].error).toContain(SECOND_REASON);
      });

      it('U115: when the batch wrote nothing, every one of them is given, not only the last', async () => {
        const outputDir = path.join(dir, 'backup');
        execa.mockImplementation(async (_bin, args) => {
          const report = JSON.parse(captured(args, { write: false }).stdout);
          report.result.files = report.result.files.filter((file) => file.state === 'Failed');
          return { exitCode: 0, stdout: JSON.stringify(report) };
        });
        const delta = new Map([['CustomObject', new Set(['ConversationEntryCopy', 'ConvEntryRelatedRecordCopy'])]]);

        const result = await parallelRetrieve(delta, ONE_BATCH, { cwd: dir, targetOrg: 'named-org', outputDir });

        expect(result.retrieved).toBe(0);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].error).toMatch(/^The Salesforce CLI wrote no file for this batch: /);
        expect(result.errors[0].error).toContain(FIRST_REASON);
        expect(result.errors[0].error).toContain(SECOND_REASON);
      });

      it('U115: a reason given for a named component stays with that component', async () => {
        const outputDir = path.join(dir, 'backup');
        execa.mockImplementation(async (_bin, args) => {
          const report = JSON.parse(captured(args).stdout);
          report.result.files.push({ ...ONE_MISSING_MEMBER.result.files[0], type: 'ApexClass', fullName: 'Gone', error: 'the org does not have it' });
          return { exitCode: 0, stdout: JSON.stringify(report) };
        });
        const delta = new Map([
          ['ApexClass', new Set(['Gone'])],
          ['CustomObject', new Set(['ConversationEntryCopy'])],
          ['Role', new Set(['SVPSalesMarketing'])],
        ]);

        const result = await parallelRetrieve(delta, ONE_BATCH, { cwd: dir, targetOrg: 'named-org', outputDir });

        expect(result.errors.map((e) => e.batch)).toEqual([['ApexClass:Gone'], ['CustomObject:ConversationEntryCopy']]);
        expect(result.errors[0].error).toBe('ApexClass:Gone: the org does not have it');
        expect(result.errors[1].error).toContain(FIRST_REASON);
        expect(result.errors[1].error).not.toContain('the org does not have it');
      });
    });

    it('U115: a reported path that is a link inside the batch folder, to a file of the batch folder, confirms nothing', async () => {
      const outputDir = path.join(dir, 'backup');
      execa.mockImplementation(async (_bin, args) => {
        stagedFile(args, path.join('classes', 'B.cls'), 'B');
        fs.symlinkSync(classFile(args, 'B'), classFile(args, 'A'));
        return reportOf([written(args, 'A'), written(args, 'B')]);
      });

      const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A', 'B'])]]), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.successfulMembers).toEqual(['ApexClass:B']);
      expect(result.errors.map((e) => e.batch)).toEqual([['ApexClass:A']]);
      expect(fs.readdirSync(path.join(outputDir, 'classes'))).toEqual(['B.cls']);
    });

    it('U115: a reported path that reaches a file of the batch folder through a link to a folder outside it confirms nothing', async () => {
      const outputDir = path.join(dir, 'backup');
      const outside = path.join(dir, 'force-app', 'classes');
      fs.mkdirSync(outside, { recursive: true });
      fs.writeFileSync(path.join(outside, 'A.cls'), 'the working copy');
      execa.mockImplementation(async (_bin, args) => {
        fs.mkdirSync(stagingOf(args), { recursive: true });
        fs.symlinkSync(outside, path.join(stagingOf(args), 'classes'));
        return reportOf([written(args, 'A')]);
      });

      const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.retrieved).toBe(0);
      expect(result.files).toBe(0);
      expect(fs.readFileSync(path.join(outside, 'A.cls'), 'utf8')).toBe('the working copy');
    });

    it('U115: a project that is reached through a link gets the files of its batches', async () => {
      const link = `${fs.realpathSync(dir)}-link`;
      fs.symlinkSync(fs.realpathSync(dir), link);
      try {
        const outputDir = path.join(link, 'backup');
        execa.mockImplementation(async (_bin, args) => {
          stagedFile(args, path.join('classes', 'A.cls'), 'A');
          return reportOf([written(args, 'A')]);
        });

        const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, { cwd: link, targetOrg: 'named-org', outputDir });

        expect(result.successfulMembers).toEqual(['ApexClass:A']);
        expect(result.errors).toEqual([]);
        expect(fs.readdirSync(path.join(dir, 'backup', 'classes'))).toEqual(['A.cls']);
      } finally {
        fs.rmSync(link, { force: true });
      }
    });

    describe('a batch that failed as a whole', () => {
      /** Writes the files of the batch and reports them, as a retrieve that worked does. */
      const retrieveAll = (args) => {
        const names = membersOf(args).map((member) => member.split(':')[1]);
        for (const name of names) stagedFile(args, path.join('classes', `${name}.cls`), name);
        return reportOf(names.map((name) => written(args, name)));
      };
      const delta = () => new Map([['ApexClass', new Set(['A', 'B', 'C'])]]);
      const callsWith = (member) => execa.mock.calls.filter(([, args]) => membersOf(args).includes(member));

      it('U115: the capture is an error of the whole batch, with no result', () => {
        expect(TRACKING_STORE_ERROR).toMatchObject({ exitCode: 1, status: 1, name: 'MetadataTransferError', result: null });
        expect(TRACKING_STORE_ERROR.message).toMatch(/isomorphic-git error:\nInvalid checksum in GitIndex buffer/);
      });

      it('U115: the capture of a source conflict is an error of the whole batch that lists each conflict', () => {
        expect(SOURCE_CONFLICT_ERROR).toMatchObject({ exitCode: 1, status: 1, name: 'SourceConflictError', message: '3 conflicts detected' });
        expect(SOURCE_CONFLICT_ERROR.data).toHaveLength(3);
        for (const conflict of SOURCE_CONFLICT_ERROR.data) {
          expect(Object.keys(conflict)).toEqual(['state', 'fullName', 'type', 'filePath']);
          expect(conflict.state).toBe('Conflict');
        }
      });

      it('U115: a batch the Salesforce CLI failed in the parallel pass is retrieved again on its own, into an empty folder, and counts once', async () => {
        const outputDir = path.join(dir, 'backup');
        let running = 0;
        const overlaps = [];
        const foundInStaging = [];
        const sideBySide = untilTwoRun();
        execa.mockImplementation(async (_bin, args) => {
          running += 1;
          overlaps.push(running);
          await sideBySide();
          running -= 1;
          if (membersOf(args).includes('ApexClass:A')) {
            const staging = stagingOf(args);
            foundInStaging.push(fs.existsSync(staging) ? fs.readdirSync(staging) : []);
            if (callsWith('ApexClass:A').length === 1) {
              stagedFile(args, path.join('classes', 'A.cls'), 'from the failed attempt');
              stagedFile(args, path.join('classes', 'Stray.cls'), 'from the failed attempt');
              throw cliFailure({ ...TRACKING_STORE_ERROR, outputDir: staging });
            }
          }
          return retrieveAll(args);
        });
        const onProgress = vi.fn();

        const result = await parallelRetrieve(delta(), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir, onProgress });

        expect(execa).toHaveBeenCalledTimes(3);
        const calls = execa.mock.calls.map(([, args]) => args);
        const again = calls[2];
        const first = calls.slice(0, 2).find((args) => membersOf(args).includes('ApexClass:A'));
        expect(overlaps).toEqual([1, 2, 1]);
        expect(membersOf(again)).toEqual(membersOf(first));
        expect(again[again.indexOf('--target-org') + 1]).toBe('named-org');
        expect(foundInStaging).toEqual([[], []]);
        expect(result.errors).toEqual([]);
        expect(result.retrieved).toBe(3);
        expect(result.successfulMembers.sort()).toEqual(['ApexClass:A', 'ApexClass:B', 'ApexClass:C']);
        expect(result.files).toBe(3);
        expect(onProgress).toHaveBeenLastCalledWith({ retrieved: 3, total: 3 });
        expect(fs.readdirSync(outputDir)).toEqual(['classes']);
        expect(fs.readdirSync(path.join(outputDir, 'classes')).sort()).toEqual(['A.cls', 'B.cls', 'C.cls']);
        expect(fs.readFileSync(path.join(outputDir, 'classes', 'A.cls'), 'utf8')).toBe('A');
      });

      it('U115: a batch that fails again on its own keeps its error, says it was retried, and is reported once', async () => {
        const outputDir = path.join(dir, 'backup');
        execa.mockImplementation(async (_bin, args) => {
          if (membersOf(args).includes('ApexClass:A')) {
            stagedFile(args, path.join('classes', 'A.cls'), 'from a failed attempt');
            throw cliFailure({ ...TRACKING_STORE_ERROR, outputDir: stagingOf(args) });
          }
          return retrieveAll(args);
        });

        const result = await parallelRetrieve(delta(), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

        expect(execa).toHaveBeenCalledTimes(3);
        expect(result.retrieved).toBe(1);
        expect(result.successfulMembers).toEqual(['ApexClass:C']);
        expect(result.files).toBe(1);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].batch).toEqual(['ApexClass:A', 'ApexClass:B']);
        expect(result.errors[0].error).toMatch(/^Retried once on its own and failed again: Metadata API request failed: /);
        expect(result.errors[0].error).toContain('isomorphic-git error');
        expect(result.errors[0].error).not.toContain('"exitCode"');
        expect(fs.readdirSync(outputDir)).toEqual(['classes']);
        expect(fs.readdirSync(path.join(outputDir, 'classes'))).toEqual(['C.cls']);
      });

      it('U115: a batch whose report only lists some members as failed is not retrieved again', async () => {
        const outputDir = path.join(dir, 'backup');
        const [failed] = ONE_MISSING_MEMBER.result.files.filter((file) => file.state === 'Failed');
        expect(ONE_MISSING_MEMBER).toMatchObject({ status: 0, result: { success: true, status: 'Succeeded' } });
        expect(failed).toMatchObject({ type: 'ApexClass', state: 'Failed', problemType: 'Error' });
        execa.mockImplementation(async (_bin, args) => {
          const names = membersOf(args).map((member) => member.split(':')[1]).filter((name) => name !== 'B');
          for (const name of names) stagedFile(args, path.join('classes', `${name}.cls`), name);
          const entries = names.map((name) => written(args, name));
          if (membersOf(args).includes('ApexClass:B')) {
            entries.unshift({ ...failed, fullName: 'B', error: failed.error.replace(failed.fullName, 'B') });
          }
          return reportOf(entries);
        });

        const result = await parallelRetrieve(delta(), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

        expect(execa).toHaveBeenCalledTimes(2);
        expect(result.retrieved).toBe(2);
        expect(result.errors).toEqual([
          { batch: ['ApexClass:B'], error: "ApexClass:B: Entity of type 'ApexClass' named 'B' cannot be found" },
        ]);
      });

      it('U115: an error envelope printed with exit code 0 is a failed batch too, not an unreadable report', async () => {
        const outputDir = path.join(dir, 'backup');
        execa.mockImplementation(async (_bin, args) => {
          if (callsWith('ApexClass:A').length === 1 && membersOf(args).includes('ApexClass:A')) {
            return { exitCode: 0, stdout: JSON.stringify({ ...TRACKING_STORE_ERROR, outputDir: stagingOf(args) }) };
          }
          return retrieveAll(args);
        });

        const result = await parallelRetrieve(delta(), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

        expect(execa).toHaveBeenCalledTimes(3);
        expect(result.errors).toEqual([]);
        expect(result.retrieved).toBe(3);
      });

      describe('on a metadata type the Salesforce CLI does not know', () => {
        const BIG = { pullCache: { batchSize: 6, parallelism: 2 } };
        /** A retrieve that fails like the real CLI while its batch names a type the registry lacks. */
        const cliWithout = (...unknownTypes) => async (_bin, args) => {
          const named = typesOf(args).find((type) => unknownTypes.includes(type));
          if (named) throw cliFailure({ ...registryError(named), outputDir: stagingOf(args) });
          const members = membersOf(args);
          for (const member of members) stagedFile(args, path.join(member.split(':')[0], `${member.split(':')[1]}.xml`), member);
          return reportOf(
            members.map((member) => ({
              ...WRITTEN.result.files[0],
              type: member.split(':')[0],
              fullName: member.split(':')[1],
              filePath: path.join(stagingOf(args), member.split(':')[0], `${member.split(':')[1]}.xml`),
            })),
          );
        };

        it('U115: the capture names the type and is an error of the whole batch', () => {
          expect(REGISTRY_ERROR).toMatchObject({ exitCode: 1, status: 1, name: 'RegistryError', result: null });
          expect(REGISTRY_ERROR.message).toBe(`Missing metadata type definition in registry for id '${UNKNOWN_TYPE}'.`);
        });

        it('U115: the batch is retrieved again without the members of that type, which are reported with the reason of the Salesforce CLI', async () => {
          const outputDir = path.join(dir, 'backup');
          execa.mockImplementation(cliWithout(UNKNOWN_TYPE));
          const inventory = new Map([
            ['ApexClass', new Set(['A', 'B'])],
            [UNKNOWN_TYPE, new Set(['Author', 'Viewer', 'Library Administrator'])],
            ['Role', new Set(['CEO', 'CFO'])],
          ]);
          const onProgress = vi.fn();

          const result = await parallelRetrieve(inventory, BIG, { cwd: dir, targetOrg: 'named-org', outputDir, onProgress });

          expect(execa).toHaveBeenCalledTimes(3);
          const calls = execa.mock.calls.map(([, args]) => args);
          const again = calls[2];
          expect(calls.slice(0, 2).map((args) => membersOf(args).length).sort()).toEqual([1, 6]);
          expect(membersOf(again)).toEqual(['ApexClass:A', 'ApexClass:B', 'Role:CEO']);
          expect(again[again.indexOf('--target-org') + 1]).toBe('named-org');
          expect(result.total).toBe(7);
          expect(result.retrieved).toBe(4);
          expect(result.successfulMembers.sort()).toEqual(['ApexClass:A', 'ApexClass:B', 'Role:CEO', 'Role:CFO']);
          expect(result.files).toBe(4);
          expect(onProgress).toHaveBeenLastCalledWith({ retrieved: 4, total: 7 });
          expect(result.errors).toEqual([
            {
              batch: [`${UNKNOWN_TYPE}:Author`, `${UNKNOWN_TYPE}:Viewer`, `${UNKNOWN_TYPE}:Library Administrator`],
              error:
                `Not retrievable with the Salesforce CLI: ${REGISTRY_ERROR.message} ` +
                `The 3 component(s) of the type ${UNKNOWN_TYPE} were left out and the rest of their batch was retrieved again.`,
            },
          ]);
          expect(fs.readdirSync(outputDir).sort()).toEqual(['ApexClass', 'Role']);
        });

        it('U115: a batch that holds nothing but that type is not run again', async () => {
          const outputDir = path.join(dir, 'backup');
          execa.mockImplementation(cliWithout(UNKNOWN_TYPE));

          const result = await parallelRetrieve(new Map([[UNKNOWN_TYPE, new Set(['Author', 'Viewer'])]]), BIG, { cwd: dir, targetOrg: 'named-org', outputDir });

          expect(execa).toHaveBeenCalledTimes(1);
          expect(result.retrieved).toBe(0);
          expect(result.errors).toHaveLength(1);
          expect(result.errors[0].batch).toEqual([`${UNKNOWN_TYPE}:Author`, `${UNKNOWN_TYPE}:Viewer`]);
          expect(result.errors[0].error).toContain(REGISTRY_ERROR.message);
        });

        it('U115: up to three such types are left out of one batch; a fourth fails what is left of it', async () => {
          const outputDir = path.join(dir, 'backup');
          execa.mockImplementation(cliWithout('TypeOne', 'TypeTwo', 'TypeThree', 'TypeFour'));
          const inventory = new Map([
            ['ApexClass', new Set(['A'])],
            ['TypeOne', new Set(['x'])],
            ['TypeTwo', new Set(['x'])],
            ['TypeThree', new Set(['x'])],
            ['TypeFour', new Set(['x'])],
          ]);

          const result = await parallelRetrieve(inventory, BIG, { cwd: dir, targetOrg: 'named-org', outputDir });

          expect(execa).toHaveBeenCalledTimes(4);
          expect(result.retrieved).toBe(0);
          expect(result.errors.map((e) => e.batch)).toEqual([['TypeOne:x'], ['TypeTwo:x'], ['TypeThree:x'], ['ApexClass:A', 'TypeFour:x']]);
          expect(result.errors[3].error).toContain("Missing metadata type definition in registry for id 'TypeFour'.");
          expect(result.errors[3].error).toMatch(/3 other type\(s\)/);
        });

        it('U115: with three types left out, the rest of the batch counts', async () => {
          const outputDir = path.join(dir, 'backup');
          execa.mockImplementation(cliWithout('TypeOne', 'TypeTwo', 'TypeThree'));
          const inventory = new Map([
            ['ApexClass', new Set(['A', 'B'])],
            ['TypeOne', new Set(['x'])],
            ['TypeTwo', new Set(['x'])],
            ['TypeThree', new Set(['x'])],
          ]);

          const result = await parallelRetrieve(inventory, BIG, { cwd: dir, targetOrg: 'named-org', outputDir });

          expect(execa).toHaveBeenCalledTimes(4);
          expect(result.retrieved).toBe(2);
          expect(result.successfulMembers.sort()).toEqual(['ApexClass:A', 'ApexClass:B']);
          expect(result.errors.map((e) => e.batch)).toEqual([['TypeOne:x'], ['TypeTwo:x'], ['TypeThree:x']]);
        });

        it('U115: the batch without the type still gets its one retry when it then fails as a whole', async () => {
          const outputDir = path.join(dir, 'backup');
          const healthy = cliWithout(UNKNOWN_TYPE);
          let failedOnce = false;
          execa.mockImplementation(async (bin, args) => {
            if (!typesOf(args).includes(UNKNOWN_TYPE) && !failedOnce) {
              failedOnce = true;
              throw cliFailure({ ...TRACKING_STORE_ERROR, outputDir: stagingOf(args) });
            }
            return healthy(bin, args);
          });
          const inventory = new Map([['ApexClass', new Set(['A'])], [UNKNOWN_TYPE, new Set(['Author'])]]);

          const result = await parallelRetrieve(inventory, BIG, { cwd: dir, targetOrg: 'named-org', outputDir });

          expect(execa).toHaveBeenCalledTimes(3);
          expect(result.retrieved).toBe(1);
          expect(result.successfulMembers).toEqual(['ApexClass:A']);
          expect(result.errors.map((e) => e.batch)).toEqual([[`${UNKNOWN_TYPE}:Author`]]);
        });

        it('U115: a registry error that names a type the batch does not hold is an ordinary failure of the batch', async () => {
          const outputDir = path.join(dir, 'backup');
          execa.mockImplementation(async (_bin, args) => {
            throw cliFailure({ ...registryError('SomethingElse'), outputDir: stagingOf(args) });
          });

          const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), BIG, { cwd: dir, targetOrg: 'named-org', outputDir });

          expect(execa).toHaveBeenCalledTimes(2);
          expect(result.errors).toEqual([
            {
              batch: ['ApexClass:A'],
              error: "Retried once on its own and failed again: Missing metadata type definition in registry for id 'SomethingElse'.",
            },
          ]);
        });
      });

      it('U115: a batch that timed out is not retrieved again', async () => {
        const outputDir = path.join(dir, 'backup');
        execa.mockRejectedValue(Object.assign(new Error('Command timed out after 360000 milliseconds'), { timedOut: true }));

        const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

        expect(execa).toHaveBeenCalledTimes(1);
        expect(result.errors).toEqual([{ batch: ['ApexClass:A'], error: 'Command timed out after 360000 milliseconds' }]);
      });
    });

    it("U115: a file that is in outputDir already is not taken for one of this run's", async () => {
      const outputDir = path.join(dir, 'backup');
      const stale = path.join(outputDir, 'sfdt-batch-0001', 'classes', 'A.cls');
      fs.mkdirSync(path.dirname(stale), { recursive: true });
      fs.writeFileSync(stale, 'left by an earlier run');
      execa.mockResolvedValue({ exitCode: 0, stdout: JSON.stringify(NOTHING_WRITTEN) });

      const result = await parallelRetrieve(new Map([['ApexClass', new Set(['A'])]]), CONFIG, { cwd: dir, targetOrg: 'named-org', outputDir });

      expect(result.retrieved).toBe(0);
      expect(result.files).toBe(0);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].error).toMatch(/wrote no file/);
    });
  });
});
