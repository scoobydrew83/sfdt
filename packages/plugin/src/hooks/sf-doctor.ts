/**
 * `sf doctor` hook (event `sf-doctor-@sfdt/plugin`, declared in package.json
 * `oclif.hooks`). `sf doctor` fires it for every installed plugin that declares
 * it, and `sf doctor --plugin @sfdt/plugin` fires only this one.
 *
 * Thin like the commands: it runs the bundled `sfdt doctor --core --json` and
 * hands each check to sf's Doctor (status, suggestion, plugin data). It never
 * throws: a doctor that fails would hide the rest of the diagnosis.
 */

import { execa } from 'execa';
import { entrypoint } from '../lib/forward.js';

const PLUGIN_NAME = '@sfdt/plugin';
const COMMAND = ['doctor', '--core', '--json'];

/** The part of sf's Doctor (plugin-info `lib/doctor.js`) this hook uses. */
export interface SfDoctor {
  addDiagnosticStatus(status: { testName: string; status: 'pass' | 'fail' | 'warn' | 'unknown' }): void;
  addPluginData(pluginName: string, data: unknown): void;
  addSuggestion(suggestion: string): void;
}

interface CheckResult {
  name: string;
  status: string;
  detail?: string;
}

const STATUS: Record<string, 'pass' | 'fail' | 'warn'> = { ok: 'pass', warn: 'warn', fail: 'fail' };

/** The `{ status: 0, result: { ok, results } }` envelope, or null. */
function readEnvelope(stdout: string): { ok: boolean; results: CheckResult[] } | null {
  const start = stdout.indexOf('{');
  if (start === -1) return null;
  try {
    const env = JSON.parse(stdout.slice(start)) as { result?: { ok?: unknown; results?: unknown } };
    const results = env.result?.results;
    if (!Array.isArray(results)) return null;
    return {
      ok: env.result?.ok === true,
      results: results.filter(
        (r): r is CheckResult => !!r && typeof r.name === 'string' && typeof r.status === 'string',
      ),
    };
  } catch {
    return null;
  }
}

/** sf prints its own checks as `<status> - <name>`; do the same, on stderr so `sf doctor --json` stays clean. */
function report(doctor: SfDoctor, testName: string, status: 'pass' | 'fail' | 'warn' | 'unknown'): void {
  doctor.addDiagnosticStatus({ testName, status });
  process.stderr.write(`${status} - ${testName}\n`);
}

export default async function sfDoctorHook(this: unknown, options: { doctor: SfDoctor }): Promise<void> {
  const { doctor } = options;
  let stdout = '';
  let failure = '';
  try {
    const res = await execa(process.execPath, [entrypoint(), ...COMMAND], {
      reject: false,
      timeout: 120_000,
      env: { ...process.env, SFDT_NON_INTERACTIVE: 'true' },
    });
    stdout = String(res.stdout ?? '');
    failure = String(res.stderr ?? '').trim();
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }

  const env = readEnvelope(stdout);
  if (!env) {
    report(doctor, 'sfdt: doctor', 'unknown');
    doctor.addSuggestion(
      `sfdt doctor --core --json printed no result${failure ? ` (${failure.split('\n')[0]})` : ''}; run \`sf sfdt doctor --core\` to see why.`,
    );
    return;
  }

  for (const r of env.results) {
    const status = STATUS[r.status] ?? 'unknown';
    report(doctor, `sfdt: ${r.name}`, status);
    if (status !== 'pass' && r.detail) doctor.addSuggestion(`sfdt: ${r.name} — ${r.detail}`);
  }
  doctor.addPluginData(PLUGIN_NAME, { command: `sfdt ${COMMAND.join(' ')}`, ok: env.ok, results: env.results });
}
