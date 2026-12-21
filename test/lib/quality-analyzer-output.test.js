/**
 * The Code Analyzer v5 result reaches the dashboard through scripts/quality/code-analyzer.sh
 * (stdout) and parseQualityLines (src/lib/gui-server/parsers.js).
 *
 * Fixtures (test/fixtures/code-analyzer-core-0.54.0): the Salesforce CLI's code-analyzer plugin is
 * a just-in-time plugin and is not installed here, so the files are written in the form its
 * results formatter produces. plugin-code-analyzer 5.17.0 (the version the installed Salesforce CLI
 * 2.161.16 lists) pins @salesforce/code-analyzer-core 0.54.0, whose JsonRunResultsFormatter
 * (dist/output-formats/results/json-run-results-format.js) writes
 * JSON.stringify({ runDir, violationCounts, versions, violations }, undefined, 2): indented,
 * over many lines. The package was read, not run. Paths and messages are placeholders.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseQualityLines } from '../../src/lib/gui-server/parsers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'quality', 'code-analyzer.sh');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'code-analyzer-core-0.54.0');
const RESULTS = fs.readFileSync(path.join(FIXTURES, 'results.json'), 'utf8');
const CLEAN = fs.readFileSync(path.join(FIXTURES, 'results-clean.json'), 'utf8');

// What the script printed before it ran the analyzer, then the results file as it was written.
const scriptLines = (json) => [
  'Example Project - Code Quality Analyzer',
  '[INFO] Checking project structure...',
  '  Apex Classes: 1',
  '[INFO] Running Salesforce Code Analyzer v5 (sf code-analyzer run)...',
  ...json.split('\n'),
];

describe('parseQualityLines reads the Code Analyzer v5 result', () => {
  it('U087: indented (multi-line) JSON with violations is FAIL, not PASS', () => {
    const r = parseQualityLines(scriptLines(RESULTS));
    expect(r.status).toBe('FAIL');
    expect(r.violations).toHaveLength(2);
    expect(r.violations[0]).toMatchObject({ rule: 'ApexCRUDViolation', engine: 'pmd', severity: 2, line: 12 });
    expect(r.summary).toEqual({ critical: 0, high: 1, medium: 1, low: 0 });
  });

  it('U087: indented JSON with no violations is PASS', () => {
    expect(parseQualityLines(scriptLines(CLEAN)).status).toBe('PASS');
  });

  it('U087: output with no result JSON is never PASS', () => {
    const r = parseQualityLines(['[INFO] Running Salesforce Code Analyzer v5 (sf code-analyzer run)...', 'no json here']);
    expect(r.status).not.toBe('PASS');
    expect(r.status).toBe('SKIPPED');
    expect(r.unavailableMessage).toMatch(/no Code Analyzer result/i);
  });
});

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const scriptSuite = hasJq ? describe : describe.skip;

scriptSuite('code-analyzer.sh prints the result on one line', () => {
  let dir;
  let bin;

  // Fake `sf`: `code-analyzer --help` succeeds (plugin present) and `code-analyzer run` writes the
  // fixture to the --output-file it is given, as the plugin does.
  const FAKE_SF = `#!/usr/bin/env bash
if [ "$1" = "code-analyzer" ] && [ "$2" = "run" ]; then
  out=""
  while [ $# -gt 0 ]; do
    if [ "$1" = "--output-file" ]; then out="$2"; fi
    shift
  done
  cp "$FAKE_RESULTS" "$out"
  exit 0
fi
exit 0
`;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-analyzer-'));
    bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
    fs.mkdirSync(path.join(dir, 'force-app', 'main', 'default', 'classes'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U087: the dashboard parser reads the script output as FAIL with the violations', () => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    const res = spawnSync('bash', [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...clean,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_RESULTS: path.join(FIXTURES, 'results.json'),
        SFDT_PROJECT_ROOT: dir,
        SFDT_SOURCE_PATH: 'force-app/main/default',
      },
    });
    const lines = res.stdout.split('\n');
    const jsonLines = lines.filter((l) => l.startsWith('{'));
    expect(jsonLines).toHaveLength(1);
    expect(JSON.parse(jsonLines[0]).violations).toHaveLength(2);
    expect(parseQualityLines(lines).status).toBe('FAIL');
  });
});
