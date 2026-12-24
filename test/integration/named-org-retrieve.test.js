/**
 * Retrieves act on the org the user named (pull, retrofit, monitor backup).
 *
 * Each test runs the real `sfdt` CLI in a throwaway project where the Salesforce
 * CLI's default target org (`default-org`: .sf/config.json and $SF_TARGET_ORG)
 * is a DIFFERENT org than the one named to sfdt (`named-org`). A fake `sf` on
 * PATH records every call and writes "retrieved" files that name the org they
 * came from (test/helpers/fake-sf.js, test/helpers/fake-sf-cli.mjs).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { createFakeSfProject, flagValue, SFDT_BIN, NAMED_ORG, DEFAULT_ORG, NAMED_ORG_ID } from '../helpers/fake-sf.js';

// Each test starts the real CLI and several `sf` processes: more than the default 5 seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const retrieves = (project) => project.calls().filter((c) => c.command === 'project:retrieve:start');
const sourceTree = 'force-app';
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Which orgs the "retrieved" files under a directory say they came from. */
function orgsOfRetrievedFiles(project, rel) {
  const base = path.isAbsolute(rel) ? rel : path.join(project.dir, rel);
  return [...new Set(project.filesUnder(rel).map((f) => readJson(path.join(base, f)).org))];
}

let project;
afterEach(() => project?.cleanup());

describe('sfdt pull', () => {
  beforeEach(() => {
    // pull has no --org flag: the org it names is defaultOrg of .sfdt/config.json.
    project = createFakeSfProject({ sfdtDefaultOrg: NAMED_ORG });
  });

  it('U015: every batched retrieve of sfdt pull names the configured org, not the Salesforce CLI default org', () => {
    const res = project.sfdt(['pull', '--full']);
    expect(res.status, res.stderr + res.stdout).toBe(0);

    const calls = retrieves(project);
    // 3 members, batchSize 2 → two batches.
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(flagValue(call.argv, '--target-org')).toBe(NAMED_ORG);
      expect(call.orgSource).toBe('flag');
      // The trap is armed: without the flag this call would have gone to default-org.
      expect(call.env.SF_TARGET_ORG).toBe(DEFAULT_ORG);
      expect(call.cwd).toBe(project.dir);
    }
    expect(project.filesUnder(sourceTree)).toHaveLength(3);
    expect(orgsOfRetrievedFiles(project, sourceTree)).toEqual([NAMED_ORG]);
  });

  it('U015: the delta pull (no --full) also names the configured org on every retrieve', () => {
    const res = project.sfdt(['pull']);
    expect(res.status, res.stderr + res.stdout).toBe(0);
    const calls = retrieves(project);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.map((c) => flagValue(c.argv, '--target-org'))).toEqual(calls.map(() => NAMED_ORG));
    expect(orgsOfRetrievedFiles(project, sourceTree)).toEqual([NAMED_ORG]);
  });
});

// Parallel retrieves against a source-tracked org share the Salesforce CLI's local
// source-tracking store, and a batch can fail on it as a whole (the stand-in's `failRetrieve`
// answers with the error captured from such a batch).
describe('sfdt pull, when a batch fails as a whole', () => {
  beforeEach(() => {
    project = createFakeSfProject({ sfdtDefaultOrg: NAMED_ORG });
  });
  const batchOf = (call) => call.argv.filter((_, i) => call.argv[i - 1] === '--metadata');

  it('U015: sfdt pull retrieves a batch again, on its own and from the configured org, when the parallel pass lost it', () => {
    project.setState({ failRetrieve: [{ member: 'ApexClass:Alpha', times: 1 }] });
    const res = project.sfdt(['pull', '--full']);
    expect(res.status, res.stderr + res.stdout).toBe(0);

    const calls = retrieves(project);
    // Two batches, then the failed one once more.
    expect(calls).toHaveLength(3);
    expect(calls.filter((c) => batchOf(c).includes('ApexClass:Alpha'))).toHaveLength(2);
    expect(batchOf(calls[2])).toEqual(['ApexClass:Alpha', 'ApexClass:Beta']);
    for (const call of calls) {
      expect(flagValue(call.argv, '--target-org')).toBe(NAMED_ORG);
      expect(call.orgSource).toBe('flag');
      expect(call.env.SF_TARGET_ORG).toBe(DEFAULT_ORG);
    }
    expect(res.stdout + res.stderr).toMatch(/Retrieved 3\/3 component\(s\)/);
    expect(res.stdout + res.stderr).not.toMatch(/had errors/);
    expect(project.filesUnder(sourceTree)).toHaveLength(3);
    expect(orgsOfRetrievedFiles(project, sourceTree)).toEqual([NAMED_ORG]);
  });

  it('U015: sfdt pull reports a batch that failed twice once, with its error and the note that it was retried', () => {
    project.setState({ failRetrieve: [{ member: 'ApexClass:Alpha', times: 2 }] });
    const res = project.sfdt(['pull', '--full']);
    const shown = res.stdout + res.stderr;

    expect(retrieves(project)).toHaveLength(3);
    expect(shown).toMatch(/Retrieved 1\/3 component\(s\)/);
    expect(shown).toMatch(/1 batch\(es\) had errors/);
    expect(shown).toMatch(/Retried once on its own and failed again/);
    expect(shown).toContain('isomorphic-git error');
  });
});

// One metadata type the registry of the Salesforce CLI does not know fails every batch that
// names it (the stand-in's `unknownTypes` answers with the RegistryError captured from a real org).
const WITH_UNKNOWN_TYPE = {
  orgs: { [NAMED_ORG]: { members: { ApexClass: ['Alpha', 'Beta', 'Gamma'], ContentWorkspacePermission: ['Author'] } } },
};

describe('sfdt pull, when the org lists a metadata type the Salesforce CLI does not know', () => {
  beforeEach(() => {
    project = createFakeSfProject({ sfdtDefaultOrg: NAMED_ORG, ...WITH_UNKNOWN_TYPE });
    project.setState({ unknownTypes: ['ContentWorkspacePermission'] });
  });

  it('U015: sfdt pull retrieves the rest of the batch without that type and names what it left out', () => {
    const res = project.sfdt(['pull', '--full']);
    const shown = res.stdout + res.stderr;

    const calls = retrieves(project);
    const batchOf = (call) => call.argv.filter((_, i) => call.argv[i - 1] === '--metadata');
    // Two batches, then the one that named the unknown type again, without it.
    expect(calls).toHaveLength(3);
    const lost = calls.slice(0, 2).find((c) => batchOf(c).includes('ContentWorkspacePermission:Author'));
    expect(batchOf(lost)).toHaveLength(2);
    expect(batchOf(calls[2])).toEqual(batchOf(lost).filter((member) => member !== 'ContentWorkspacePermission:Author'));
    for (const call of calls) expect(flagValue(call.argv, '--target-org')).toBe(NAMED_ORG);
    expect(shown).toMatch(/Retrieved 3\/4 component\(s\)/);
    expect(shown).toMatch(/1 batch\(es\) had errors/);
    expect(shown).toContain(
      "Not retrievable with the Salesforce CLI: Missing metadata type definition in registry for id 'ContentWorkspacePermission'.",
    );
    expect(project.filesUnder(sourceTree)).toEqual([
      path.join('main', 'default', 'ApexClass', 'Alpha.retrieved.json'),
      path.join('main', 'default', 'ApexClass', 'Beta.retrieved.json'),
      path.join('main', 'default', 'ApexClass', 'Gamma.retrieved.json'),
    ]);
  });
});

// A project whose source has local changes that conflict with changes in a source-tracked org:
// the Salesforce CLI refuses a retrieve that names such a component unless it is told to ignore
// conflicts (the stand-in's `sourceConflicts` answers with the captured SourceConflictError).
// These commands write into the project's source, so the conflict has to stay visible.
describe('a source conflict, for the commands that write into the source tree', () => {
  const ALPHA = path.join(sourceTree, 'main', 'default', 'ApexClass', 'Alpha.retrieved.json');
  const LOCAL_CHANGE = 'my local change';
  const makeConflict = () => {
    fs.mkdirSync(path.dirname(path.join(project.dir, ALPHA)), { recursive: true });
    fs.writeFileSync(path.join(project.dir, ALPHA), LOCAL_CHANGE);
    project.setState({ sourceConflicts: ['ApexClass:Alpha'] });
  };
  /** Exactly these arguments, for these members, and nothing about conflicts. */
  const batchArgs = (...members) => [
    'project', 'retrieve', 'start', ...members.flatMap((m) => ['--metadata', m]), '--target-org', NAMED_ORG,
  ];
  const expectUnchangedArguments = () => {
    const calls = retrieves(project).map((c) => c.argv);
    // Two batches side by side, then the one that failed once more on its own.
    expect(calls).toHaveLength(3);
    expect(calls.slice(0, 2)).toEqual(
      expect.arrayContaining([batchArgs('ApexClass:Alpha', 'ApexClass:Beta'), batchArgs('ApexClass:Gamma')]),
    );
    expect(calls[2]).toEqual(batchArgs('ApexClass:Alpha', 'ApexClass:Beta'));
    expect(fs.readFileSync(path.join(project.dir, ALPHA), 'utf8')).toBe(LOCAL_CHANGE);
  };

  it.each([
    ['--full', ['pull', '--full']],
    ['the delta', ['pull']],
  ])('U015: sfdt pull (%s) does not ignore a source conflict: same arguments, the batch fails and the local change stays', (_what, args) => {
    project = createFakeSfProject({ sfdtDefaultOrg: NAMED_ORG });
    makeConflict();
    const res = project.sfdt(args);
    const shown = res.stdout + res.stderr;

    expectUnchangedArguments();
    expect(shown).toMatch(/Retrieved 1\/3 component\(s\)/);
    expect(shown).toMatch(/Retried once on its own and failed again: .*1 conflicts detected/s);
  });

  it('U041: sfdt retrofit does not ignore a source conflict: same arguments, the batch fails and the local change stays', () => {
    project = createFakeSfProject();
    makeConflict();
    const res = project.sfdt([
      'retrofit', '--source', NAMED_ORG, '--metadata', 'ApexClass', '--no-commit', '--no-deploy', '--json',
    ]);

    expectUnchangedArguments();
    const out = JSON.parse(res.stdout.trim().split('\n').pop());
    expect(out.retrieved).toBe(1);
    expect(out.retrieveErrors).toHaveLength(1);
    expect(out.retrieveErrors[0]).toMatch(/1 conflicts detected/);
  });

  describe('the dashboard', () => {
    let server;
    let base;
    let csrf;
    beforeEach(async () => {
      project = createFakeSfProject({ sfdtDefaultOrg: NAMED_ORG });
      makeConflict();
      const home = path.join(project.root, 'home');
      fs.mkdirSync(home, { recursive: true });
      const port = await new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
          const free = probe.address().port;
          probe.close(() => resolve(free));
        });
      });
      base = `http://127.0.0.1:${port}`;
      let output = '';
      server = spawn(process.execPath, [SFDT_BIN, 'ui', '--port', String(port), '--no-open'], {
        cwd: project.dir,
        env: project.env({ HOME: home, USERPROFILE: home }),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      server.stdout.on('data', (d) => (output += d));
      server.stderr.on('data', (d) => (output += d));
      const deadline = Date.now() + 30_000;
      csrf = undefined;
      while (!csrf && Date.now() < deadline) {
        // `sfdt ui` prints the address to open, with the launch token of this start.
        const launch = /\?token=([A-Za-z0-9_-]+)\s/.exec(output)?.[1];
        const res = launch
          ? await fetch(`${base}/api/csrf-token`, { headers: { Authorization: `Bearer ${launch}` } }).catch(() => null)
          : null;
        if (res?.ok) csrf = (await res.json()).token;
        else await new Promise((r) => setTimeout(r, 150));
      }
      if (!csrf) throw new Error(`sfdt ui did not start:\n${output}`);
    }, 60_000);
    afterEach(async () => {
      if (server && server.exitCode === null) {
        const gone = new Promise((r) => server.once('exit', r));
        server.kill('SIGTERM');
        await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]);
        if (server.exitCode === null) server.kill('SIGKILL');
      }
    });
    const pull = async (mode) => {
      const res = await fetch(`${base}/api/pull`, {
        method: 'POST',
        // As the dashboard's own page sends it.
        headers: { 'Content-Type': 'application/json', 'X-SFDT-CSRF': csrf, Origin: base },
        body: JSON.stringify({ mode, targetOrg: NAMED_ORG }),
      });
      expect(res.status).toBe(200);
      return (await res.text())
        .split('\n\n')
        .filter((chunk) => chunk.startsWith('data:'))
        .map((chunk) => JSON.parse(chunk.replace(/^data:\s*/, '')));
    };

    it('U015: the dashboard pull does not ignore a source conflict: same arguments, the batch fails and the local change stays', async () => {
      const events = await pull('delta');

      expectUnchangedArguments();
      expect(events.at(-1)).toMatchObject({ type: 'result', exitCode: 1, retrieved: 1 });
      expect(events.filter((e) => e.type === 'log').map((e) => e.line).join('\n')).toMatch(/1 conflicts detected/);

      // The dashboard's full pull is one retrieve of the source directory, as before.
      await pull('full');
      expect(retrieves(project).slice(3).map((c) => c.argv)).toEqual([
        ['project', 'retrieve', 'start', '--source-dir', 'force-app', '--target-org', NAMED_ORG],
      ]);
    }, 60_000);
  });
});

// Custom labels have no file of their own: every label is in CustomLabels.labels-meta.xml, which the
// Salesforce CLI reads, adds to and writes again. `sfdt retrofit` retrieves CustomLabel by default.
const LABEL_FILE = path.join('labels', 'CustomLabels.labels-meta.xml');
const labelsIn = (file) => [...fs.readFileSync(file, 'utf8').matchAll(/<fullName>([^<]*)</g)].map((m) => m[1]).sort();
const WITH_LABELS = { orgs: { [NAMED_ORG]: { members: { ApexClass: ['Alpha'], CustomLabel: ['A', 'B', 'C', 'D', 'E'] } } } };

// Each runs the CLI and a dozen `sf` processes: more than the default 5 seconds on a busy machine.
describe('labels, which share one file', { timeout: 30_000 }, () => {
  beforeEach(() => {
    project = createFakeSfProject({ sfdtDefaultOrg: NAMED_ORG, ...WITH_LABELS });
    project.setState({ sharedFileDelayMs: 400 });
  });

  it('U015: sfdt retrofit ends with every label in the labels file of the project', () => {
    const res = project.sfdt(['retrofit', '--source', NAMED_ORG, '--no-commit', '--no-deploy', '--json']);
    expect(res.status, res.stderr + res.stdout).toBe(0);
    expect(JSON.parse(res.stdout.trim().split('\n').pop())).toMatchObject({ ok: true, retrieved: 5 });
    expect(labelsIn(path.join(project.dir, sourceTree, 'main', 'default', LABEL_FILE))).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('U015: sfdt pull does too, when pull-config.json names CustomLabel', () => {
    fs.writeFileSync(path.join(project.dir, '.sfdt', 'pull-config.json'), JSON.stringify({ metadataTypes: ['ApexClass', 'CustomLabel'] }));
    const res = project.sfdt(['pull', '--full']);
    expect(res.status, res.stderr + res.stdout).toBe(0);
    expect(res.stdout + res.stderr).toMatch(/Retrieved 6\/6 component\(s\)/);
    expect(labelsIn(path.join(project.dir, sourceTree, 'main', 'default', LABEL_FILE))).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  // No org was seen listing CustomLabel among its metadata types (it lists CustomLabels, one component).
  it('U115: a backup of an org that lists single labels holds all of them, and is ok', () => {
    const res = project.sfdt(['monitor', 'backup', '--org', NAMED_ORG, '--json']);
    expect(res.status, res.stderr + res.stdout).toBe(0);
    const { result } = JSON.parse(res.stdout);
    expect(result).toMatchObject({ status: 'ok', retrieved: 6, total: 6, files: 2 });
    expect(labelsIn(path.join(result.outDir, LABEL_FILE))).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('U115: a backup whose labels file lacks a label is a warning that names the label', () => {
    project.setState({ missingFromSharedFile: ['CustomLabel:D'] });
    const res = project.sfdt(['monitor', 'backup', '--org', NAMED_ORG, '--json']);
    const { result } = JSON.parse(res.stdout);
    expect(result).toMatchObject({ status: 'warn', retrieved: 5, total: 6, files: 2 });
    expect(result.findings.map((f) => f.batch)).toEqual([['CustomLabel:D']]);
    expect(labelsIn(path.join(result.outDir, LABEL_FILE))).toEqual(['A', 'B', 'C', 'E']);
  });
});

describe('sfdt retrofit', () => {
  beforeEach(() => {
    project = createFakeSfProject();
  });

  it('U041: sfdt retrofit --source retrieves from the source org, not the Salesforce CLI default org', () => {
    const res = project.sfdt([
      'retrofit', '--source', NAMED_ORG, '--metadata', 'ApexClass', '--no-commit', '--no-deploy', '--json',
    ]);
    expect(res.status, res.stderr + res.stdout).toBe(0);
    expect(JSON.parse(res.stdout.trim().split('\n').pop())).toMatchObject({ ok: true, retrieved: 3 });

    const calls = retrieves(project);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(flagValue(call.argv, '--target-org')).toBe(NAMED_ORG);
      expect(call.env.SF_TARGET_ORG).toBe(DEFAULT_ORG);
    }
    expect(orgsOfRetrievedFiles(project, sourceTree)).toEqual([NAMED_ORG]);
  });
});

describe('sfdt monitor backup', () => {
  beforeEach(() => {
    project = createFakeSfProject();
  });

  const runBackup = (args = ['monitor', 'backup', '--org', NAMED_ORG, '--json'], env = {}) => {
    const res = project.sfdt(args, { env });
    let out = null;
    try {
      out = JSON.parse(res.stdout);
    } catch {
      /* asserted by the caller */
    }
    // --json prints the envelope { status, result, warnings }.
    return { res, out: out?.result ?? out, envelope: out };
  };

  it('U115: sfdt monitor backup --org reads the named org, not the Salesforce CLI default org', () => {
    const { res } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(0);

    const calls = retrieves(project);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(flagValue(call.argv, '--target-org')).toBe(NAMED_ORG);
      expect(call.orgSource).toBe('flag');
      expect(call.env.SF_TARGET_ORG).toBe(DEFAULT_ORG);
    }
    const everything = [...project.filesUnder('monitoring-backup'), ...project.filesUnder(sourceTree)];
    expect(everything.length).toBe(3);
    const orgs = new Set([
      ...orgsOfRetrievedFiles(project, 'monitoring-backup'),
      ...orgsOfRetrievedFiles(project, sourceTree),
    ]);
    expect([...orgs]).toEqual([NAMED_ORG]);
  });

  // What the live org check found: the Salesforce CLI writes nothing into a directory that
  // .forceignore excludes (a hidden one always is) and still exits 0 with success true. The
  // stand-in does the same and answers with the result captured from that org.
  const hiddenParts = (call) => {
    const into = path.resolve(call.cwd, flagValue(call.argv, '--output-dir'));
    return path.relative(call.projectRoot, into).split(path.sep).filter((p) => p.startsWith('.'));
  };
  const appendForceignore = (rule) => fs.appendFileSync(path.join(project.dir, '.forceignore'), `${rule}\n`);

  it('U115: the backup folder holds every component the summary counts', () => {
    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(0);
    expect(out.status).toBe('ok');
    expect(out).toMatchObject({ retrieved: 3, total: 3, files: 3 });
    expect(out.summary).toBe(`Backed up 3/3 component(s) (3 file(s)) to ${out.outDir}`);
    expect(project.filesUnder(out.outDir)).toHaveLength(3);
    expect(orgsOfRetrievedFiles(project, out.outDir)).toEqual([NAMED_ORG]);
  });

  it('U115: no retrieve of the backup is given a hidden output directory', () => {
    const { res } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(0);
    const calls = retrieves(project);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(hiddenParts(call)).toEqual([]);
      expect(call.argv).toContain('--json');
    }
  });

  it('U115: a hidden backup directory is refused before any retrieve runs', () => {
    project.cleanup();
    project = createFakeSfProject({ config: { monitoring: { backupDir: '.backups' } } });
    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(1);
    expect(out.status).toBe('error');
    expect(out.summary).toMatch(/monitoring\.backupDir/);
    expect(out.summary).toMatch(/starts with a dot/);
    expect(project.calls()).toEqual([]);
    expect(fs.existsSync(path.join(project.dir, '.backups'))).toBe(false);
  });

  it('U115: a backup directory listed in .forceignore is refused before any retrieve runs', () => {
    appendForceignore('monitoring-backup');
    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(1);
    expect(out.status).toBe('error');
    expect(out.summary).toMatch(/monitoring\.backupDir/);
    expect(out.summary).toMatch(/\.forceignore/);
    expect(project.calls()).toEqual([]);
    expect(project.filesUnder('monitoring-backup')).toEqual([]);
  });

  it('U115: a component .forceignore keeps out of the backup is reported as not backed up', () => {
    appendForceignore('**/Beta.retrieved.json');
    const { res, out } = runBackup();
    // A partial backup is a warning: the exit code stays 0, the summary and the findings say what is missing.
    expect(res.status, res.stderr + res.stdout).toBe(0);
    expect(out.status).toBe('warn');
    expect(out).toMatchObject({ retrieved: 2, total: 3, files: 2 });
    expect(out.summary).toMatch(/^Partial backup: 2 of 3 component\(s\) \(2 file\(s\)\)/);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0].batch).toEqual(['ApexClass:Beta']);
    expect(out.findings[0].error).toContain('ApexClass:Beta');
    expect(project.filesUnder(out.outDir)).toEqual([
      path.join('ApexClass', 'Alpha.retrieved.json'),
      path.join('ApexClass', 'Gamma.retrieved.json'),
    ]);
  });

  it('U115: when the Salesforce CLI reports success and writes nothing, the backup fails instead of reporting success', () => {
    // The rule matches every file but not the backup directory, so nothing refuses the run up front.
    appendForceignore('*.retrieved.json');
    const { res, out } = runBackup();
    expect(retrieves(project)).toHaveLength(2);
    expect(res.status, res.stderr + res.stdout).toBe(1);
    expect(out.status).toBe('error');
    expect(out).toMatchObject({ retrieved: 0, total: 3, files: 0 });
    expect(out.summary).toMatch(/^Nothing was backed up/);
    expect(out.summary).not.toMatch(/Backed up 3\/3/);
    expect(out.findings.map((f) => f.batch)).toEqual([['ApexClass:Alpha', 'ApexClass:Beta'], ['ApexClass:Gamma']]);
    for (const finding of out.findings) expect(finding.error).toMatch(/wrote no file/);
    // No empty folder is left to be mistaken for a backup.
    expect(project.filesUnder('monitoring-backup')).toEqual([]);
    expect(fs.existsSync(path.join(project.dir, 'monitoring-backup'))
      ? fs.readdirSync(path.join(project.dir, 'monitoring-backup'))
      : []).toEqual([]);
  });

  it('U115: without --json a partial backup is shown as a warning with its reasons', () => {
    appendForceignore('**/Beta.retrieved.json');
    const res = project.sfdt(['monitor', 'backup', '--org', NAMED_ORG]);
    expect(res.status, res.stderr + res.stdout).toBe(0);
    const shown = res.stdout + res.stderr;
    expect(shown).toMatch(/Partial backup: 2 of 3 component\(s\)/);
    expect(shown).toContain('ApexClass:Beta');
    expect(shown).not.toMatch(/Backed up 3\/3/);
  });

  // Exit code 0 and files on disk do not say WHICH components were written: only the report
  // does. The stand-in loses its report here (test/helpers/fake-sf-cli.mjs, `retrieveReport`).
  for (const [lost, what] of [['none', 'prints nothing'], ['garbage', 'prints text that is not JSON'], ['no-files', 'returns a result without its files']]) {
    it(`U115: when the Salesforce CLI exits 0 and ${what}, no component is reported as backed up`, () => {
      project.setState({ retrieveReport: lost });
      const { res, out } = runBackup();
      expect(retrieves(project)).toHaveLength(2);
      expect(res.status, res.stderr + res.stdout).toBe(0);
      expect(out.status).toBe('warn');
      expect(out).toMatchObject({ retrieved: 0, total: 3, files: 3 });
      expect(out.summary).toMatch(/^Partial backup: 0 of 3 component\(s\) \(3 file\(s\)\)/);
      expect(out.summary).not.toMatch(/Backed up 3\/3/);
      expect(out.findings.map((f) => f.batch)).toEqual([['ApexClass:Alpha', 'ApexClass:Beta'], ['ApexClass:Gamma']]);
      for (const finding of out.findings) expect(finding.error).toMatch(/report of the Salesforce CLI could not be read/);
      // The files the retrieve wrote are kept: they are in the folder, they are only not vouched for.
      expect(project.filesUnder(out.outDir)).toHaveLength(3);
    });
  }

  // A batch can fail as a whole (the stand-in's `failRetrieve`, with the error of a real batch).
  const batchOf = (call) => call.argv.filter((_, i) => call.argv[i - 1] === '--metadata');

  it('U115: a backup batch that fails as a whole in the parallel pass is retrieved again on its own, and the backup is complete', () => {
    project.setState({ failRetrieve: [{ member: 'ApexClass:Alpha', times: 1 }] });
    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(0);

    const calls = retrieves(project);
    expect(calls).toHaveLength(3);
    const [failed, again] = calls.filter((c) => batchOf(c).includes('ApexClass:Alpha'));
    // The same members, from the same org, after the parallel pass, in a throwaway project of its own.
    expect(calls.indexOf(again)).toBe(2);
    expect(batchOf(again)).toEqual(batchOf(failed));
    expect(again.projectRoot).not.toBe(failed.projectRoot);
    expect(flagValue(again.argv, '--target-org')).toBe(NAMED_ORG);
    expect(again.orgSource).toBe('flag');

    expect(out.status).toBe('ok');
    expect(out.findings).toEqual([]);
    // Counted once: three components, three files, no batch folder left behind.
    expect(out).toMatchObject({ retrieved: 3, total: 3, files: 3 });
    expect(project.filesUnder(out.outDir)).toEqual([
      path.join('ApexClass', 'Alpha.retrieved.json'),
      path.join('ApexClass', 'Beta.retrieved.json'),
      path.join('ApexClass', 'Gamma.retrieved.json'),
    ]);
    expect(orgsOfRetrievedFiles(project, out.outDir)).toEqual([NAMED_ORG]);
  });

  it('U115: a backup batch that fails twice keeps its error, and the finding says it was retried', () => {
    project.setState({ failRetrieve: [{ member: 'ApexClass:Alpha', times: 2 }] });
    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(0);

    // One retry, not a loop.
    expect(retrieves(project)).toHaveLength(3);
    expect(out.status).toBe('warn');
    expect(out).toMatchObject({ retrieved: 1, total: 3, files: 1 });
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0].batch).toEqual(['ApexClass:Alpha', 'ApexClass:Beta']);
    expect(out.findings[0].error).toMatch(/^Retried once on its own and failed again: Metadata API request failed: /);
    expect(out.findings[0].error).toContain('isomorphic-git error');
    // What the failed attempts wrote is not in the backup.
    expect(project.filesUnder(out.outDir)).toEqual([path.join('ApexClass', 'Gamma.retrieved.json')]);
  });

  it('U115: a backup batch whose report lists a member as failed is not retrieved again', () => {
    project.setState({ notInOrg: ['ApexClass:Beta'] });
    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(0);

    expect(retrieves(project)).toHaveLength(2);
    expect(out.status).toBe('warn');
    expect(out).toMatchObject({ retrieved: 2, total: 3, files: 2 });
    expect(out.findings).toEqual([
      { batch: ['ApexClass:Beta'], error: "ApexClass:Beta: Entity of type 'ApexClass' named 'Beta' cannot be found" },
    ]);
  });

  it('U115: a failure the Salesforce CLI reports without naming a component is the reason given for the component that has no file', () => {
    project.setState({ unnamedFailures: ['ApexClass:Beta'] });
    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(0);

    expect(out.status).toBe('warn');
    expect(out).toMatchObject({ retrieved: 2, total: 3, files: 2 });
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0].batch).toEqual(['ApexClass:Beta']);
    expect(out.findings[0].error).toMatch(/reported no file for 1 of 2 component\(s\) in this batch: ApexClass:Beta\./);
    expect(out.findings[0].error).toMatch(/without naming a component: Not a registered filter type: Beta \(see FilterType\.java\)$/);
  });

  describe('the JSON envelope and the exit code', () => {
    it('U116: a refused backup prints the exit code as the status of its envelope, with the result', () => {
      project.cleanup();
      project = createFakeSfProject({ config: { monitoring: { backupDir: 'force-app/backups' } } });
      const { res, envelope } = runBackup();

      expect(res.status, res.stderr + res.stdout).toBe(1);
      expect(Object.keys(envelope)).toEqual(['status', 'result', 'warnings']);
      expect(envelope.status).toBe(1);
      expect(envelope.result).toMatchObject({ id: 'backup', status: 'error' });
      expect(envelope.result.summary).toMatch(/package directory/);
      expect(envelope.warnings).toEqual([]);
    });

    it('U115: a backup that left nothing in its folder prints the exit code as the status of its envelope', () => {
      project.setState({ failRetrieve: [{ member: 'ApexClass:Alpha', times: 9 }, { member: 'ApexClass:Beta', times: 9 }, { member: 'ApexClass:Gamma', times: 9 }] });
      const { res, envelope } = runBackup();

      expect(res.status, res.stderr + res.stdout).toBe(1);
      expect(envelope.status).toBe(1);
      expect(envelope.result.status).toBe('error');
      expect(envelope.result.summary).toMatch(/^Nothing was backed up/);
    });

    it('U115: a complete backup and a partial one exit 0 with status 0 in the envelope', () => {
      const whole = runBackup();
      expect(whole.res.status, whole.res.stderr + whole.res.stdout).toBe(0);
      expect(whole.envelope).toMatchObject({ status: 0, result: { status: 'ok' } });

      project.setState({ notInOrg: ['ApexClass:Beta'] });
      const partial = runBackup();
      expect(partial.res.status, partial.res.stderr + partial.res.stdout).toBe(0);
      expect(partial.envelope).toMatchObject({ status: 0, result: { status: 'warn' } });
    });

    it('U116: a backup that cannot start at all prints the error envelope, with the same exit code', () => {
      const res = project.sfdt(['monitor', 'backup', '--org', '', '--json']);
      const envelope = JSON.parse(res.stdout);

      expect(res.status, res.stderr + res.stdout).toBe(1);
      expect(envelope).toMatchObject({ status: 1, exitCode: 1, name: 'Error' });
      expect(envelope.message).toMatch(/No org specified/);
      expect(envelope).not.toHaveProperty('result');
      expect(project.calls()).toEqual([]);
    });
  });

  it('U116: a refusal keeps its advice when the configured path is long', () => {
    project.cleanup();
    const backupDir = `force-app/${'a-folder-with-a-long-name/'.repeat(12)}backups`;
    project = createFakeSfProject({ config: { monitoring: { backupDir } } });
    const { res, out } = runBackup();

    expect(res.status, res.stderr + res.stdout).toBe(1);
    expect(out.status).toBe('error');
    expect(out.summary).toContain(`monitoring.backupDir ("${backupDir}")`);
    expect(out.summary).toMatch(/Use a directory outside your package directories, such as "monitoring-backup"\.$/);
    expect(project.calls()).toEqual([]);

    const plain = project.sfdt(['monitor', 'backup', '--org', NAMED_ORG]);
    expect(plain.status).toBe(1);
    expect(plain.stdout + plain.stderr).toMatch(/such as "monitoring-backup"\./);
  });

  it('U115: a metadata type the Salesforce CLI does not know costs the backup that type only, not its whole batch', () => {
    project.cleanup();
    project = createFakeSfProject(WITH_UNKNOWN_TYPE);
    project.setState({ unknownTypes: ['ContentWorkspacePermission'] });
    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(0);

    const calls = retrieves(project);
    expect(calls).toHaveLength(3);
    const lost = calls.slice(0, 2).find((c) => batchOf(c).includes('ContentWorkspacePermission:Author'));
    expect(batchOf(lost)).toHaveLength(2);
    expect(batchOf(calls[2])).toEqual(batchOf(lost).filter((member) => member !== 'ContentWorkspacePermission:Author'));
    expect(flagValue(calls[2].argv, '--target-org')).toBe(NAMED_ORG);

    expect(out.status).toBe('warn');
    expect(out).toMatchObject({ retrieved: 3, total: 4, files: 3 });
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0].batch).toEqual(['ContentWorkspacePermission:Author']);
    expect(out.findings[0].error).toMatch(
      /^Not retrievable with the Salesforce CLI: Missing metadata type definition in registry for id 'ContentWorkspacePermission'\./,
    );
    expect(project.filesUnder(out.outDir)).toEqual([
      path.join('ApexClass', 'Alpha.retrieved.json'),
      path.join('ApexClass', 'Beta.retrieved.json'),
      path.join('ApexClass', 'Gamma.retrieved.json'),
    ]);
  });

  // A Profile or PermissionSet file holds the access for the components of the SAME retrieve
  // request only (the stand-in writes that list into the file as `access`), so a backup in
  // batches needs one more request, for the whole inventory, to get these files whole.
  describe('with Profiles and PermissionSets in the org', () => {
    const CLASSES = ['ApexClass:Alpha', 'ApexClass:Beta', 'ApexClass:Gamma'];
    const INVENTORY = [...CLASSES, 'Profile:Admin', 'PermissionSet:Sales'];
    beforeEach(() => {
      project.cleanup();
      project = createFakeSfProject({
        orgs: { [NAMED_ORG]: { members: { ApexClass: ['Alpha', 'Beta', 'Gamma'], Profile: ['Admin'], PermissionSet: ['Sales'] } } },
      });
    });
    const accessIn = (outDir, type, name) => readJson(path.join(outDir, type, `${name}.retrieved.json`)).access;
    const manifestCalls = () => retrieves(project).filter((c) => flagValue(c.argv, '--manifest') !== undefined);

    it('U115: the stand-in fills a Profile with the access for the components of its own request only', () => {
      const res = spawnSync(
        path.join(project.bin, 'sf'),
        ['project', 'retrieve', 'start', '--metadata', 'Profile:Admin', '--metadata', 'ApexClass:Gamma', '--target-org', NAMED_ORG, '--output-dir', 'one-batch', '--json'],
        { cwd: project.dir, encoding: 'utf8', env: project.env() },
      );
      expect(res.status, res.stderr + res.stdout).toBe(0);
      expect(accessIn(path.join(project.dir, 'one-batch'), 'Profile', 'Admin')).toEqual(['ApexClass:Gamma']);
    });

    it('U115: the Profile and PermissionSet files of a backup hold the access for the whole inventory, not for their batch', () => {
      const { res, out } = runBackup();
      expect(res.status, res.stderr + res.stdout).toBe(0);
      expect(out.status).toBe('ok');
      expect(out.findings).toEqual([]);
      expect(out).toMatchObject({ retrieved: 5, total: 5, files: 5 });

      expect(accessIn(out.outDir, 'Profile', 'Admin')).toEqual(CLASSES);
      expect(accessIn(out.outDir, 'PermissionSet', 'Sales')).toEqual(CLASSES);
      expect(readJson(path.join(out.outDir, 'Profile', 'Admin.retrieved.json'))).toMatchObject({ org: NAMED_ORG, orgId: NAMED_ORG_ID });

      // Three batches, then ONE request that names the whole inventory, from the named org.
      const calls = retrieves(project);
      expect(calls).toHaveLength(4);
      expect(manifestCalls()).toEqual([calls[3]]);
      const whole = calls[3];
      expect([...whole.manifestMembers].sort()).toEqual([...INVENTORY].sort());
      expect(flagValue(whole.argv, '--target-org')).toBe(NAMED_ORG);
      expect(whole.orgSource).toBe('flag');
      expect(whole.env.SF_TARGET_ORG).toBe(DEFAULT_ORG);
      expect(whole.argv).toContain('--json');
      expect(whole.argv).not.toContain('--metadata');
      expect(hiddenParts(whole)).toEqual([]);

      // Only the five files of the backup are left: no folder of that request, no manifest.
      expect(project.filesUnder(out.outDir)).toEqual([
        path.join('ApexClass', 'Alpha.retrieved.json'),
        path.join('ApexClass', 'Beta.retrieved.json'),
        path.join('ApexClass', 'Gamma.retrieved.json'),
        path.join('PermissionSet', 'Sales.retrieved.json'),
        path.join('Profile', 'Admin.retrieved.json'),
      ]);
      expect(fs.readdirSync(out.outDir).sort()).toEqual(['ApexClass', 'PermissionSet', 'Profile']);
      expect(fs.existsSync(flagValue(whole.argv, '--manifest'))).toBe(false);
      expect(project.filesUnder(sourceTree)).toEqual([]);
    });

    it("U115: a backup is complete in a project whose source conflicts with the org, and leaves that source as it is", () => {
      const local = path.join(project.dir, sourceTree, 'main', 'default', 'ApexClass', 'Alpha.retrieved.json');
      fs.mkdirSync(path.dirname(local), { recursive: true });
      fs.writeFileSync(local, 'my local change');
      project.setState({ sourceConflicts: ['ApexClass:Alpha', 'Profile:Admin'] });

      const { res, out } = runBackup();
      expect(res.status, res.stderr + res.stdout).toBe(0);
      expect(out.status).toBe('ok');
      expect(out.findings).toEqual([]);
      expect(out).toMatchObject({ retrieved: 5, total: 5, files: 5 });
      expect(accessIn(out.outDir, 'Profile', 'Admin')).toEqual(CLASSES);

      // Three batches and the request for the whole inventory: none failed, none was run again.
      expect(retrieves(project)).toHaveLength(4);
      expect(manifestCalls()).toHaveLength(1);
      expect(project.filesUnder(sourceTree)).toEqual([path.join('main', 'default', 'ApexClass', 'Alpha.retrieved.json')]);
      expect(fs.readFileSync(local, 'utf8')).toBe('my local change');
    });

    it("U115: a backup leaves the project's source-tracking store byte for byte as it was, so a conflict stays a conflict", () => {
      const local = path.join(project.dir, sourceTree, 'main', 'default', 'ApexClass', 'Alpha.retrieved.json');
      fs.mkdirSync(path.dirname(local), { recursive: true });
      fs.writeFileSync(local, 'my local change');
      project.setState({ sourceConflicts: ['ApexClass:Alpha'] });
      const sf = (...args) =>
        spawnSync(path.join(project.bin, 'sf'), ['project', 'retrieve', 'start', ...args, '--target-org', NAMED_ORG, '--json'], {
          cwd: project.dir,
          encoding: 'utf8',
          env: project.env(),
        });
      // The project has a store already: Beta was retrieved into its source.
      expect(sf('--metadata', 'ApexClass:Beta').status).toBe(0);
      const snapshot = () =>
        Object.fromEntries(
          project.filesUnder('.').filter((f) => !/^(monitoring-backup|logs|\.sfdt)\//.test(f)).map((f) => [f, fs.readFileSync(path.join(project.dir, f), 'utf8')]),
        );
      const before = snapshot();
      expect(Object.keys(before).filter((f) => f.includes('localSourceTracking'))).toHaveLength(1);

      const { res, out } = runBackup();
      expect(res.status, res.stderr + res.stdout).toBe(0);
      expect(out).toMatchObject({ status: 'ok', retrieved: 5, total: 5, files: 5 });

      expect(snapshot()).toEqual(before);
      // The next retrieve in the project still sees the conflict.
      const after = sf('--metadata', 'ApexClass:Alpha');
      expect(after.status).toBe(1);
      expect(JSON.parse(after.stdout).name).toBe('SourceConflictError');
    });

    it('U115: every retrieve of a backup runs in a throwaway project of its own, never in the project, and ignores no conflict', () => {
      const { res } = runBackup();
      expect(res.status, res.stderr + res.stdout).toBe(0);

      const calls = retrieves(project);
      expect(calls).toHaveLength(4);
      for (const call of calls) {
        expect(path.relative(project.dir, call.cwd).startsWith('..')).toBe(true);
        expect(call.projectRoot).toBe(call.cwd);
        // The Salesforce CLI only retrieves into a folder of the project it runs in, outside its package directories.
        const into = flagValue(call.argv, '--output-dir');
        expect(path.isAbsolute(into)).toBe(true);
        expect(path.relative(call.projectRoot, into)).toMatch(/^monitoring-backup[\\/]/);
        expect(call.projectFile.packageDirectories).toHaveLength(1);
        expect(call.projectFile.sourceApiVersion).toBe('68.0');
        // The org is named on every call; nothing there could name another one.
        expect(flagValue(call.argv, '--target-org')).toBe(NAMED_ORG);
        expect(call.localConfig?.['target-org']).toBeUndefined();
        expect(call.argv).not.toContain('--ignore-conflicts');
        if (process.platform !== 'win32') expect(call.mode).toBe(0o700);
      }
      // No two of them, so no two that run side by side, share a project and with it a tracking store.
      expect(new Set(calls.map((c) => c.projectRoot)).size).toBe(4);
    });

    it('U115: when the request for the whole inventory fails, the backup is a warning that says these files hold only part of their access', () => {
      project.setState({ failRetrieve: [{ manifest: true, times: 1 }] });
      const { res, out } = runBackup();
      expect(res.status, res.stderr + res.stdout).toBe(0);

      expect(manifestCalls()).toHaveLength(1);
      // Every component has a file, and the backup is still not `ok`.
      expect(out).toMatchObject({ retrieved: 5, total: 5, files: 5 });
      expect(out.status).toBe('warn');
      expect(out.summary).not.toMatch(/^Backed up/);
      expect(out.summary).toMatch(/2 Profile or PermissionSet file\(s\) hold only part of their access/);
      expect(out.findings).toHaveLength(1);
      expect([...out.findings[0].batch].sort()).toEqual(['PermissionSet:Sales', 'Profile:Admin']);
      expect(out.findings[0].error).toMatch(/^Only part of the access is in the backup for 2 component\(s\)/);
      expect(out.findings[0].error).toContain('isomorphic-git error');
      // The batch copies are kept as they were, and nothing of the failed request is left.
      expect(accessIn(out.outDir, 'Profile', 'Admin').length).toBeLessThan(CLASSES.length);
      expect(fs.readdirSync(out.outDir).sort()).toEqual(['ApexClass', 'PermissionSet', 'Profile']);
    });

    it('U115: without --json a backup with partial Profiles is shown as a warning that says so', () => {
      project.setState({ failRetrieve: [{ manifest: true, times: 1 }] });
      const res = project.sfdt(['monitor', 'backup', '--org', NAMED_ORG]);
      expect(res.status, res.stderr + res.stdout).toBe(0);
      const shown = res.stdout + res.stderr;
      expect(shown).toMatch(/hold only part of their access/);
      expect(shown).not.toMatch(/Backed up 5\/5/);
    });

    it('U115: the request for the whole inventory leaves out a metadata type the Salesforce CLI does not know', () => {
      project.cleanup();
      project = createFakeSfProject({
        orgs: { [NAMED_ORG]: { members: { ApexClass: ['Alpha'], Profile: ['Admin'], ContentWorkspacePermission: ['Author'] } } },
      });
      project.setState({ unknownTypes: ['ContentWorkspacePermission'] });
      const { res, out } = runBackup();
      expect(res.status, res.stderr + res.stdout).toBe(0);

      const [whole] = manifestCalls();
      expect(manifestCalls()).toHaveLength(1);
      expect([...whole.manifestMembers].sort()).toEqual(['ApexClass:Alpha', 'Profile:Admin']);
      expect(out.status).toBe('warn');
      expect(out).toMatchObject({ retrieved: 2, total: 3 });
      // The one finding is the unknown type; the Profile is whole.
      expect(out.findings.map((f) => f.batch)).toEqual([['ContentWorkspacePermission:Author']]);
      expect(accessIn(out.outDir, 'Profile', 'Admin')).toEqual(['ApexClass:Alpha']);
    });

    it('U115: an org with no Profile or PermissionSet gets no request for the whole inventory', () => {
      project.cleanup();
      project = createFakeSfProject();
      const { res, out } = runBackup();
      expect(res.status, res.stderr + res.stdout).toBe(0);
      expect(out.status).toBe('ok');
      expect(retrieves(project)).toHaveLength(2);
      expect(manifestCalls()).toEqual([]);
    });
  });

  it('U116: the backup lands in the timestamped backup folder and leaves the working source tree alone', () => {
    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(0);
    expect(out.outDir).toMatch(new RegExp(`monitoring-backup[\\\\/]${NAMED_ORG}-\\d{4}-`));

    // Every retrieve got an --output-dir, and none that is in the project.
    for (const call of retrieves(project)) {
      const outputDir = flagValue(call.argv, '--output-dir');
      expect(outputDir, 'retrieve without --output-dir').toBeTruthy();
      expect(path.relative(project.dir, path.resolve(call.cwd, outputDir)).startsWith('..')).toBe(true);
    }

    // The files are in the backup folder, as one tree, and nothing else is left in it.
    expect(project.filesUnder(out.outDir)).toEqual([
      path.join('ApexClass', 'Alpha.retrieved.json'),
      path.join('ApexClass', 'Beta.retrieved.json'),
      path.join('ApexClass', 'Gamma.retrieved.json'),
    ]);
    expect(readJson(path.join(out.outDir, 'ApexClass', 'Alpha.retrieved.json'))).toMatchObject({
      org: NAMED_ORG,
      orgId: NAMED_ORG_ID,
    });
    // The working source tree was not written to.
    expect(project.filesUnder(sourceTree)).toEqual([]);
  });

  describe('the temporary folders of a backup', () => {
    let temp;
    beforeEach(() => {
      temp = path.join(project.root, 'temp');
      fs.mkdirSync(temp);
    });
    const inTemp = () => ({ TMPDIR: temp, TMP: temp, TEMP: temp });
    const backup = () => runBackup(undefined, inTemp());
    const usedTemp = () => {
      const calls = retrieves(project);
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) expect(path.relative(temp, call.cwd).startsWith('..')).toBe(false);
    };

    it('U115: they are gone after a complete backup', () => {
      expect(backup().out.status).toBe('ok');
      usedTemp();
      expect(fs.readdirSync(temp)).toEqual([]);
    });

    it('U115: they are gone after a batch that failed twice, and after a backup that got nothing', () => {
      project.setState({ failRetrieve: [{ member: 'ApexClass:Alpha', times: 2 }] });
      expect(backup().out.status).toBe('warn');
      usedTemp();
      expect(fs.readdirSync(temp)).toEqual([]);

      project.setState({ failRetrieve: [{ member: 'ApexClass:Alpha', times: 9 }, { member: 'ApexClass:Gamma', times: 9 }] });
      expect(backup().out.status).toBe('error');
      expect(fs.readdirSync(temp)).toEqual([]);
    });

    it.skipIf(process.platform === 'win32').each(['SIGINT', 'SIGTERM', 'SIGQUIT'])('U115: they are gone when the backup is stopped by %s', async (signal) => {
      project.setState({ retrieveDelayMs: 20_000 });
      const child = spawn(process.execPath, [SFDT_BIN, 'monitor', 'backup', '--org', NAMED_ORG, '--json'], {
        cwd: project.dir,
        env: project.env(inTemp()),
        stdio: 'ignore',
      });
      const ended = new Promise((resolve) => child.once('exit', (code, by) => resolve({ code, by })));
      try {
        // Both batches have written their files and wait.
        const deadline = Date.now() + 30_000;
        while (project.filesUnder(temp).filter((f) => f.endsWith('.retrieved.json')).length < 3) {
          if (Date.now() > deadline) throw new Error('the retrieves did not start');
          await new Promise((r) => setTimeout(r, 50));
        }
        child.kill(signal);
        // Still ended by the signal, as without the clean-up.
        expect(await ended).toEqual({ code: null, by: signal });
        expect(fs.readdirSync(temp)).toEqual([]);
      } finally {
        child.kill('SIGKILL');
      }
    }, 60_000);

    it('U115: a system temporary folder that is reached through a link works too', () => {
      const linked = path.join(project.root, 'linked-temp');
      fs.symlinkSync(temp, linked, 'dir');
      const { out } = runBackup(undefined, { TMPDIR: linked, TMP: linked, TEMP: linked });
      expect(out.findings).toEqual([]);
      expect(out).toMatchObject({ status: 'ok', retrieved: 3, files: 3 });
      expect(fs.readdirSync(temp)).toEqual([]);
    });

    it("U115: a .forceignore above the temporary folder does not apply to a backup, whether or not the project has one", () => {
      fs.writeFileSync(path.join(temp, '.forceignore'), '**/Beta.retrieved.json\nmonitoring-backup\n');
      expect(backup().out).toMatchObject({ status: 'ok', retrieved: 3, files: 3 });
      fs.rmSync(path.join(project.dir, '.forceignore'));
      expect(backup().out).toMatchObject({ status: 'ok', retrieved: 3, files: 3 });
      expect(fs.readdirSync(temp)).toEqual(['.forceignore']);
    });
  });

  it('U115: a project whose sfdx-project.json starts with a byte order mark is backed up like any other', () => {
    const file = path.join(project.dir, 'sfdx-project.json');
    fs.writeFileSync(file, `\uFEFF${fs.readFileSync(file, 'utf8')}`);
    const { out } = runBackup();
    expect(out.findings).toEqual([]);
    expect(out).toMatchObject({ status: 'ok', retrieved: 3, files: 3 });
  });

  it('U115: a hidden backup directory still works in a project without a .forceignore', () => {
    project.cleanup();
    project = createFakeSfProject({ config: { monitoring: { backupDir: '.backups' } } });
    fs.rmSync(path.join(project.dir, '.forceignore'));
    const { out } = runBackup();
    expect(out).toMatchObject({ status: 'ok', retrieved: 3, files: 3 });
    expect(project.filesUnder('.backups')).toHaveLength(3);
  });

  it('U116: batches that run at the same time never share an --output-dir', () => {
    const { res } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(0);
    const dirs = retrieves(project).map((c) => path.resolve(c.cwd, flagValue(c.argv, '--output-dir') ?? '.'));
    expect(dirs).toHaveLength(2);
    expect(new Set(dirs).size).toBe(2);
  });

  it('U116: sfdt monitor all --backup uses the same backup folder', () => {
    const { res } = runBackup(['monitor', 'all', '--backup', '--org', NAMED_ORG, '--json']);
    // The other monitor checks have nothing to read from the fake; only the backup matters here.
    expect(res.stdout).toContain('"backup"');
    const calls = retrieves(project);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(flagValue(call.argv, '--target-org')).toBe(NAMED_ORG);
      expect(flagValue(call.argv, '--output-dir')).toBeTruthy();
    }
    expect(project.filesUnder(sourceTree)).toEqual([]);
    expect(project.filesUnder('monitoring-backup')).toHaveLength(3);
  });

  it('U116: a backup directory outside the project is refused before any retrieve runs', () => {
    project.cleanup();
    project = createFakeSfProject({ config: { monitoring: { backupDir: '../outside-backup' } } });
    // By default the config loader already drops a path that leaves the project, and the backup
    // stops on that (tested below). SFDT_ALLOW_UNSAFE_CONFIG=1 lets the path through to the backup.
    const { res, out } = runBackup(undefined, { SFDT_ALLOW_UNSAFE_CONFIG: '1' });
    expect(res.status).toBe(1);
    expect(out.status).toBe('error');
    expect(out.summary).toMatch(/monitoring\.backupDir/);
    expect(out.summary).toMatch(/inside the project/);
    expect(retrieves(project)).toHaveLength(0);
    expect(fs.existsSync(path.join(project.root, 'outside-backup'))).toBe(false);
  });

  // Without SFDT_ALLOW_UNSAFE_CONFIG the config loader drops a path that leaves the project and
  // warns. The backup must not then run into the default folder as if nothing had been configured.
  describe('a backup directory outside the project that config loading refused', () => {
    beforeEach(() => {
      project.cleanup();
      project = createFakeSfProject({ config: { monitoring: { backupDir: '../outside' } } });
    });
    const nothingWritten = () => {
      expect(project.calls()).toEqual([]);
      expect(fs.existsSync(path.join(project.dir, 'monitoring-backup'))).toBe(false);
      expect(fs.existsSync(path.join(project.root, 'outside'))).toBe(false);
      expect(project.filesUnder(sourceTree)).toEqual([]);
    };

    it('U116: sfdt monitor backup stops with exit code 1 and names the refused setting', () => {
      const { res, out } = runBackup();
      expect(res.status, res.stderr + res.stdout).toBe(1);
      expect(out.status).toBe('error');
      expect(out.summary).toMatch(/monitoring\.backupDir/);
      expect(out.summary).toMatch(/refused/);
      expect(out.summary).toMatch(/inside the project/);
      // The loader's own warning is still printed, with the value and the reason.
      expect(res.stderr).toMatch(/Refused 1 setting/);
      expect(res.stderr).toMatch(/monitoring\.backupDir/);
      expect(res.stderr).toMatch(/escapes the project root/);
      nothingWritten();
    });

    it('U116: without --json the refusal is shown and the exit code is 1', () => {
      const res = project.sfdt(['monitor', 'backup', '--org', NAMED_ORG]);
      expect(res.status, res.stderr + res.stdout).toBe(1);
      expect(res.stdout + res.stderr).toMatch(/monitoring\.backupDir .*refused/s);
      nothingWritten();
    });

    it('U116: sfdt monitor all --backup refuses the backup the same way', () => {
      const { res, out } = runBackup(['monitor', 'all', '--backup', '--org', NAMED_ORG, '--json']);
      expect(res.status, res.stderr + res.stdout).toBe(1);
      const backup = out.checks.find((check) => check.id === 'backup');
      expect(backup.status).toBe('error');
      expect(backup.summary).toMatch(/monitoring\.backupDir .*refused/);
      expect(retrieves(project)).toEqual([]);
      expect(fs.existsSync(path.join(project.dir, 'monitoring-backup'))).toBe(false);
    });

    it('U116: with SFDT_ALLOW_UNSAFE_CONFIG=1 the path is still refused, by the backup itself, as before', () => {
      const { res, out } = runBackup(undefined, { SFDT_ALLOW_UNSAFE_CONFIG: '1' });
      expect(res.status, res.stderr + res.stdout).toBe(1);
      expect(out.status).toBe('error');
      expect(out.summary).toMatch(/monitoring\.backupDir/);
      expect(out.summary).toMatch(/must be inside the project/);
      expect(res.stderr).not.toMatch(/Refused 1 setting/);
      nothingWritten();
    });

    it('U116: another command keeps the warning and carries on', () => {
      project.cleanup();
      project = createFakeSfProject({ sfdtDefaultOrg: NAMED_ORG, config: { monitoring: { backupDir: '../outside' } } });
      const res = project.sfdt(['pull', '--full']);
      expect(res.status, res.stderr + res.stdout).toBe(0);
      expect(res.stderr).toMatch(/Refused 1 setting/);
      expect(project.filesUnder(sourceTree)).toHaveLength(3);
    });
  });

  it('U116: a backup directory inside a package directory is refused before any retrieve runs', () => {
    project.cleanup();
    project = createFakeSfProject({ config: { monitoring: { backupDir: 'force-app/backups' } } });
    const { res, out } = runBackup();
    expect(res.status).toBe(1);
    expect(out.status).toBe('error');
    expect(out.summary).toMatch(/package director/);
    expect(retrieves(project)).toHaveLength(0);
    expect(project.filesUnder(sourceTree)).toEqual([]);
  });

  // A name inside the project says nothing about where the files land when that name is
  // a symbolic link: a write follows it. The link is what a cloned repository
  // can bring along, so these projects are set up the way a clone would leave them.
  const link = (target, name) => fs.symlinkSync(target, path.join(project.dir, name), 'dir');

  it('U116: a backup directory that is a symlink into a package directory is refused before any retrieve runs', () => {
    project.cleanup();
    project = createFakeSfProject({ config: { monitoring: { backupDir: 'backups' } } });
    link(path.join('force-app', 'main', 'default'), 'backups');

    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(1);
    expect(out.status).toBe('error');
    expect(out.summary).toMatch(/monitoring\.backupDir/);
    expect(out.summary).toMatch(/symbolic link/);
    expect(out.summary).toMatch(/package director/);
    expect(retrieves(project)).toHaveLength(0);
    // Nothing was written through the link: the working source tree is as it was.
    expect(project.filesUnder(sourceTree)).toEqual([]);
    expect(fs.readdirSync(path.join(project.dir, 'force-app', 'main', 'default'))).toEqual([]);
  });

  it('U116: a backup directory below a symlink into a package directory is refused too', () => {
    project.cleanup();
    project = createFakeSfProject({ config: { monitoring: { backupDir: 'backups/org' } } });
    link('force-app', 'backups');

    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(1);
    expect(out.summary).toMatch(/symbolic link/);
    expect(out.summary).toMatch(/package director/);
    expect(retrieves(project)).toHaveLength(0);
    expect(project.filesUnder(sourceTree)).toEqual([]);
    expect(fs.existsSync(path.join(project.dir, 'force-app', 'org'))).toBe(false);
  });

  it('U116: a backup directory that is a symlink out of the project is refused before any retrieve runs', () => {
    project.cleanup();
    project = createFakeSfProject({ config: { monitoring: { backupDir: 'backups' } } });
    const outside = path.join(project.root, 'outside-backup');
    fs.mkdirSync(outside);
    link(outside, 'backups');

    // No SFDT_ALLOW_UNSAFE_CONFIG here: the configured value is a plain name inside the project.
    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(1);
    expect(out.status).toBe('error');
    expect(out.summary).toMatch(/monitoring\.backupDir/);
    expect(out.summary).toMatch(/symbolic link/);
    expect(out.summary).toMatch(/inside the project/);
    expect(retrieves(project)).toHaveLength(0);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('U116: a backup directory that is a symlink leading nowhere is refused before any retrieve runs', () => {
    project.cleanup();
    project = createFakeSfProject({ config: { monitoring: { backupDir: 'backups' } } });
    link(path.join('force-app', 'not-there-yet'), 'backups');

    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(1);
    expect(out.status).toBe('error');
    expect(out.summary).toMatch(/monitoring\.backupDir/);
    expect(out.summary).toMatch(/symbolic link/);
    expect(retrieves(project)).toHaveLength(0);
    expect(project.filesUnder(sourceTree)).toEqual([]);
  });

  // The Salesforce CLI's file writer does not write through a symbolic link below the project
  // directory, wherever the link leads (source-deploy-retrieve 13.14.5; the stand-in does the same).
  it('U116: the stand-in refuses to write through a symbolic link below the project, as the Salesforce CLI does', () => {
    fs.mkdirSync(path.join(project.dir, 'archive', 'org-backups'), { recursive: true });
    link(path.join('archive', 'org-backups'), 'backups');
    const retrieveInto = (outputDir) =>
      spawnSync(
        path.join(project.bin, 'sf'),
        ['project', 'retrieve', 'start', '--metadata', 'ApexClass:Alpha', '--target-org', NAMED_ORG, '--output-dir', outputDir, '--json'],
        { cwd: project.dir, encoding: 'utf8', env: project.env() },
      );

    const through = retrieveInto(path.join('backups', 'one'));
    expect(through.status, through.stderr + through.stdout).toBe(1);
    // The envelope a retrieve from a real org printed (Salesforce CLI 2.161.16, scrubbed):
    // the writer's error arrives wrapped as a failed Metadata API request.
    expect(JSON.parse(through.stdout)).toEqual({
      name: 'MetadataTransferError',
      message:
        `Metadata API request failed: File '${path.join(project.dir, 'backups', 'one', 'main', 'default', 'ApexClass', 'Alpha.retrieved.json')}' ` +
        "would be written through a symbolic link ('backups'). Writing through symbolic links is not allowed during retrieve " +
        `because it can place files outside the project directory ('${project.dir}').`,
      exitCode: 1,
      context: 'RetrieveMetadata',
      data: { id: expect.any(String) },
      warnings: [],
      code: 'MetadataTransferError',
      status: 1,
      commandName: 'RetrieveMetadata',
    });
    expect(project.filesUnder(path.join('archive', 'org-backups'))).toEqual([]);

    // The same folder under its real name is written to.
    const direct = retrieveInto(path.join('archive', 'org-backups', 'one'));
    expect(direct.status, direct.stderr + direct.stdout).toBe(0);
    expect(project.filesUnder(path.join('archive', 'org-backups'))).toEqual([path.join('one', 'ApexClass', 'Alpha.retrieved.json')]);
  });

  // The other two refusals of --output-dir, as a retrieve from a real org printed them
  // (Salesforce CLI 2.161.16, scrubbed; test/fixtures/sf-2.161.16/errors.json).
  it('U116: the stand-in refuses an --output-dir inside a package directory or outside the project with the envelopes of the Salesforce CLI', () => {
    const retrieveInto = (outputDir) =>
      spawnSync(
        path.join(project.bin, 'sf'),
        ['project', 'retrieve', 'start', '--metadata', 'ApexClass:Alpha', '--target-org', NAMED_ORG, '--output-dir', outputDir, '--json'],
        { cwd: project.dir, encoding: 'utf8', env: project.env() },
      );
    const envelope = (name, message) => ({
      name,
      message,
      exitCode: 1,
      context: 'RetrieveMetadata',
      warnings: [],
      code: name,
      status: 1,
      commandName: 'RetrieveMetadata',
    });

    const overlapping = retrieveInto(path.join('force-app', 'x'));
    expect(overlapping.status, overlapping.stderr + overlapping.stdout).toBe(1);
    expect(JSON.parse(overlapping.stdout)).toEqual(
      envelope(
        'RetrieveTargetDirOverlapsPackageError',
        `The retrieve target directory [${path.join('force-app', 'x')}] overlaps one of your package directories. Specify a different retrieve target directory and try again.`,
      ),
    );

    const outside = retrieveInto(path.join('..', 'outside', 'x'));
    expect(outside.status, outside.stderr + outside.stdout).toBe(1);
    expect(JSON.parse(outside.stdout)).toEqual(
      envelope(
        'OutputDirOutsideProjectError',
        `The output directory must be inside the current project. The path relative you provided ${path.join('..', 'outside', 'x')} is outside the project root.`,
      ),
    );
    expect(project.filesUnder(sourceTree)).toEqual([]);
    expect(fs.existsSync(path.join(project.root, 'outside'))).toBe(false);
  });

  it('U116: the stand-in answers an org it does not know with the envelope of the Salesforce CLI, suggestion included', () => {
    const res = spawnSync(path.join(project.bin, 'sf'), ['org', 'display', '--target-org', 'named-orgg', '--json'], {
      cwd: project.dir,
      encoding: 'utf8',
      env: project.env(),
    });
    expect(res.status, res.stderr + res.stdout).toBe(2);
    expect(JSON.parse(res.stdout)).toEqual({
      actions: [expect.stringMatching(/^It looks like you mistyped the username or alias\. Did you mean "[^"<>]+"\?$/)],
      code: 'NamedOrgNotFoundError',
      commandName: 'OrgDisplayCommand',
      context: 'OrgDisplayCommand',
      exitCode: 2,
      message: 'Parsing --target-org \n\tNo authorization information found for named-orgg.\nSee more help with --help',
      name: 'NamedOrgNotFoundError',
      status: 2,
      warnings: [],
    });
  });

  it('U116: a backup directory that is a symlink to a plain folder of the project is refused before any retrieve runs', () => {
    project.cleanup();
    project = createFakeSfProject({ config: { monitoring: { backupDir: 'backups' } } });
    fs.mkdirSync(path.join(project.dir, 'archive', 'org-backups'), { recursive: true });
    link(path.join('archive', 'org-backups'), 'backups');

    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(1);
    expect(out.status).toBe('error');
    expect(out.summary).toMatch(/monitoring\.backupDir/);
    expect(out.summary).toMatch(/symbolic link/);
    expect(out.summary).toMatch(/does not write/);
    expect(out.summary).toContain('"backups"');
    // Refused by sfdt, with the config key named, not by a failed retrieve.
    expect(project.calls()).toEqual([]);
    expect(project.filesUnder(path.join('archive', 'org-backups'))).toEqual([]);
    expect(fs.readdirSync(path.join(project.dir, 'archive', 'org-backups'))).toEqual([]);
    expect(project.filesUnder(sourceTree)).toEqual([]);
  });

  it('U116: a backup directory below a symlink to a plain folder of the project is refused too', () => {
    project.cleanup();
    project = createFakeSfProject({ config: { monitoring: { backupDir: 'store/backups/org' } } });
    fs.mkdirSync(path.join(project.dir, 'archive'), { recursive: true });
    link('archive', 'store');

    const { res, out } = runBackup();
    expect(res.status, res.stderr + res.stdout).toBe(1);
    expect(out.status).toBe('error');
    expect(out.summary).toMatch(/symbolic link/);
    expect(out.summary).toContain('"store"');
    expect(project.calls()).toEqual([]);
    expect(fs.readdirSync(path.join(project.dir, 'archive'))).toEqual([]);
  });
});
