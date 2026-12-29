import path from 'path';
import { execa } from './exec.js';
import { failure, plainOutput } from './script-json.js';
import { safeParse } from './org-query.js';
import { wholeFileOf } from './shared-metadata-files.js';

/** `Type` or `Type:Name`. A name may hold spaces, slashes and `*`, no control characters. */
const METADATA_RE = /^[A-Za-z][A-Za-z0-9]*(:[^\u0000-\u001f\u007f]+)?$/;

/**
 * The argv (after `sf`) that retrieves the named metadata, or the metadata of a
 * manifest, into the project.
 *
 * @throws when nothing, both, or something that is not metadata is named
 */
export function buildRetrieveArgs({ metadata = [], manifest }, org) {
  if (!org) throw new Error('No org specified: pass --org <alias> or set defaultOrg in .sfdt/config.json.');
  if (metadata.length && manifest) throw new Error('Use --metadata or --manifest, not both.');
  if (!metadata.length && !manifest) throw new Error('Name what to retrieve: --metadata <Type[:Name]> or --manifest <file>.');
  for (const item of metadata) {
    if (!METADATA_RE.test(item)) throw new Error(`Not a metadata type or component: "${item}". Use Type or Type:Name, e.g. ApexClass:MyClass.`);
  }
  const what = manifest ? ['--manifest', manifest] : [...new Set(metadata.map(wholeFileOf))].flatMap((m) => ['--metadata', m]);
  return ['project', 'retrieve', 'start', ...what, '--target-org', org];
}

/**
 * Retrieve and return what was written, for `sfdt pull --json`.
 *
 * With --json, `sf project retrieve start` exits 0 also when the org could not
 * give a component: it is then only a file with the state Failed. So the files
 * decide, not the exit code.
 *
 * @returns {Promise<{ org: string, retrieved: number, files: object[] }>}
 * @throws with `data` when a component failed, nothing came, or sf failed
 */
export async function runRetrieveJson(selection, { org, projectRoot }) {
  const args = [...buildRetrieveArgs(selection, org), '--json'];
  const res = await execa('sf', args, { cwd: projectRoot, reject: false });
  if (!Number.isInteger(res.exitCode)) throw new Error(`sf could not be run: ${res.shortMessage ?? res.message ?? 'unknown error'}`);

  const reply = safeParse(res.stdout);
  if (!reply || typeof reply !== 'object') {
    throw failure('The answer of sf project retrieve start could not be read, so it is unknown what was retrieved.', {
      data: { org, output: plainOutput(res.stdout || res.stderr) },
      exitCode: res.exitCode || 1,
    });
  }
  const result = reply.result ?? {};
  const rows = Array.isArray(result.files) ? result.files : [];
  const isFailed = (f) => f?.state === 'Failed';
  const files = rows.filter((f) => !isFailed(f)).map(({ type, fullName, state, filePath }) => ({
    type, fullName, state, filePath: filePath ? path.relative(projectRoot, path.resolve(projectRoot, filePath)) : null,
  }));
  const failed = rows.filter(isFailed).map(({ type, fullName, error }) => ({ type, fullName, error }));
  const data = { org, retrieved: files.length, files, failed };
  const exitCode = res.exitCode || 1;

  if (res.exitCode !== 0 || (reply.status ?? 0) !== 0) {
    throw failure(`Retrieve failed: ${reply.message ?? `sf exited ${res.exitCode}`}`, { data, exitCode });
  }
  if (failed.length || result.success === false) {
    const reasons = failed.map((f) => `${[f.type, f.fullName].filter(Boolean).join(' ') || 'metadata'}: ${f.error}`);
    throw failure(`Retrieve failed: ${reasons.join('; ') || result.errorMessage || result.status || 'the org reported no success'}`, { data, exitCode });
  }
  if (!files.length) throw failure('Nothing was retrieved.', { data, exitCode });
  return { org, retrieved: files.length, files };
}
