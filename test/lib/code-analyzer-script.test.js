import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseQualityLines } from '../../src/lib/gui-server/parsers.js';
import { buildScriptEnv } from '../../src/lib/script-runner.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'quality', 'code-analyzer.sh');
const REAL = path.join(ROOT, 'test', 'fixtures', 'code-analyzer-5.17.0');

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const FAKE_SF = `#!/usr/bin/env bash
if [ "$1" = "code-analyzer" ] && [ "$2" = "run" ]; then
  printf '%s\\n' "$@" > "$SF_ARGS"
  out=""
  while [ $# -gt 0 ]; do
    if [ "$1" = "--output-file" ]; then out="$2"; fi
    if [ "$1" = "--config-file" ]; then cp "$2" "$SF_CONFIG_COPY"; fi
    shift
  done
  if [ -n "\${FAKE_RESULTS:-}" ]; then cp "$FAKE_RESULTS" "$out"; fi
  exit "\${FAKE_EXIT:-0}"
fi
exit 0
`;

suite('code-analyzer.sh hands the choices of the run to sf code-analyzer run', { timeout: 60_000 }, () => {
  let dir;
  let bin;

  const run = (config = {}, extraEnv = {}) => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    const res = spawnSync('bash', [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...clean,
        ...buildScriptEnv({ _projectRoot: dir, _configDir: path.join(dir, '.sfdt'), defaultSourcePath: 'force-app/main/default', ...config }),
        PATH: `${bin}:${process.env.PATH}`,
        SF_ARGS: path.join(dir, 'sf-args'),
        SF_CONFIG_COPY: path.join(dir, 'config-copy.json'),
        FAKE_RESULTS: path.join(REAL, 'test-hint-rule.json'),
        ...extraEnv,
      },
    });
    const lines = res.stdout.split('\n');
    return { ...res, lines, json: lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)), parsed: parseQualityLines(lines) };
  };
  const sfArgs = () => (fs.existsSync(path.join(dir, 'sf-args')) ? fs.readFileSync(path.join(dir, 'sf-args'), 'utf8').trimEnd().split('\n') : null);
  const valuesOf = (flag) => sfArgs().flatMap((word, i, all) => (word === flag ? [all[i + 1]] : []));
  const mkdir = (rel) => fs.mkdirSync(path.join(dir, rel), { recursive: true });

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-ca-script-')));
    bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
    mkdir('force-app/main/default/classes');
    mkdir('.sfdt');
    for (const name of ['config', 'environments', 'pull-config', 'test-config']) fs.writeFileSync(path.join(dir, '.sfdt', `${name}.json`), '{}');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U088: a run that exits non-zero and wrote its results is a scan with violations, not a skipped scan', () => {
    const r = run({}, { FAKE_EXIT: '1' });

    expect(r.json).toHaveLength(1);
    expect(r.json[0].violations).toHaveLength(2);
    expect(r.parsed.status).toBe('FAIL');
    expect(r.parsed.summary).toEqual({ critical: 0, high: 0, medium: 0, low: 2 });
  });

  it('a line break in a class file name does not start a line of the output', () => {
    fs.writeFileSync(path.join(dir, 'force-app/main/default/classes', 'A\n{"violations":[]}\nB.cls'), '');
    const r = run();

    expect(r.stdout).toContain('A?{"violations":[]}?B');
    expect(r.json).toHaveLength(1);
    expect(r.json[0].violations).toHaveLength(2);
  });

  it('U088: a run that exits non-zero and wrote nothing is skipped', () => {
    const r = run({}, { FAKE_EXIT: '1', FAKE_RESULTS: '' });

    expect(r.json).toHaveLength(1);
    expect(r.json[0]).toMatchObject({ status: 'skipped', reason: 'sf code-analyzer run failed' });
    expect(r.parsed.status).toBe('SKIPPED');
  });

  it('U088: quality.severityThreshold of the config reaches sf as --severity-threshold, and without it sf gets none', () => {
    run({ quality: { severityThreshold: 2 } });
    expect(valuesOf('--severity-threshold')).toEqual(['2']);

    run({});
    expect(sfArgs()).not.toContain('--severity-threshold');

    run({ quality: { severityThreshold: 0 } });
    expect(sfArgs()).not.toContain('--severity-threshold');
  });

  it('U088: with a threshold the script exits 1 when a violation is at or above it, and 0 when none is', () => {
    expect(run({ quality: { severityThreshold: 4 } }, { FAKE_EXIT: '1' }).status).toBe(1);
    expect(run({ quality: { severityThreshold: 3 } }).status).toBe(0);
  });

  it('U088: with a threshold a scan that did not run fails; without one it does not', () => {
    const noResults = { FAKE_EXIT: '1', FAKE_RESULTS: '' };

    const withThreshold = run({ quality: { severityThreshold: 3 } }, noResults);
    expect(withThreshold.status).toBe(1);
    expect(withThreshold.stdout).toMatch(/threshold.*did not run/i);
    expect(run({}, noResults).status).toBe(0);
  });

  it('U091: every package directory is scanned, also one with a space in its name; a missing one is named and left out', () => {
    mkdir('my pkg/main/default/classes');
    const packageDirectories = [{ path: 'force-app' }, { path: 'my pkg' }, { path: 'gone' }];

    const r = run({ packageDirectories });

    expect(valuesOf('--workspace')).toEqual([dir]);
    expect(valuesOf('--target')).toEqual([path.join(dir, 'force-app'), path.join(dir, 'my pkg')]);
    expect(r.stdout).toMatch(/gone.*not found.*not scanned/i);
    expect(r.parsed.status).toBe('FAIL');
  });

  it('U091: a comma in a package directory name is escaped, because sf splits --target at commas', () => {
    mkdir('a,b/classes');

    run({ packageDirectories: [{ path: 'a,b' }] });

    expect(valuesOf('--target')).toEqual([path.join(dir, 'a\\,b')]);
  });

  it('U091: without package directories the default source path is scanned', () => {
    run({});

    expect(valuesOf('--target')).toEqual([path.join(dir, 'force-app/main/default')]);
  });

  it('U091: SFDT_ANALYZER_TARGETS replaces the package directories, and a value cannot be read as a flag', () => {
    mkdir('other');

    run({ packageDirectories: [{ path: 'force-app' }] }, { SFDT_ANALYZER_TARGETS: 'other\n--config-file=x\nforce-app/**/*.cls' });

    expect(valuesOf('--target')).toEqual([path.join(dir, 'other'), path.join(dir, '--config-file=x'), path.join(dir, 'force-app/**/*.cls')]);
  });

  it('U091: a target that is a full path, also one with a drive letter, reaches sf as it is', () => {
    run({ packageDirectories: [{ path: 'force-app' }] }, { SFDT_ANALYZER_TARGETS: '/abs/classes\nC:\\proj\\classes\nD:/proj/x.cls' });

    expect(valuesOf('--target')).toEqual(['/abs/classes', 'C:\\proj\\classes', 'D:/proj/x.cls']);
  });

  it('U091: an exported SFDT_ANALYZER_TARGETS, rule selector or config file does not reach a run that did not ask for it', () => {
    const exported = { SFDT_ANALYZER_TARGETS: 'elsewhere', SFDT_ANALYZER_RULE_SELECTOR: 'all', SFDT_ANALYZER_CONFIG_FILE: '/tmp/x.yml' };
    Object.assign(process.env, exported);
    try {
      const env = { ...process.env, ...buildScriptEnv({ _projectRoot: dir }) };
      expect(env).toMatchObject({ SFDT_ANALYZER_TARGETS: '', SFDT_ANALYZER_RULE_SELECTOR: '', SFDT_ANALYZER_CONFIG_FILE: '' });
    } finally {
      for (const name of Object.keys(exported)) delete process.env[name];
    }
  });

  it('U091: rule selectors are handed on one by one, and without one sf chooses, so preview engines run only when selected', () => {
    run({}, { SFDT_ANALYZER_RULE_SELECTOR: 'pmd:Security\nsfge' });
    expect(valuesOf('--rule-selector')).toEqual(['pmd:Security', 'sfge']);

    run({});
    expect(sfArgs()).not.toContain('--rule-selector');
  });

  it('U091: a rule selector that starts with a dash is refused and sf is not run', () => {
    const r = run({}, { SFDT_ANALYZER_RULE_SELECTOR: '--target-org=prod' });

    expect(sfArgs()).toBeNull();
    expect(r.json[0]).toMatchObject({ status: 'skipped' });
    expect(r.json[0].reason).toMatch(/starts with a dash/);
  });

  it('U091: a selector that matches no rule is skipped, never clean', () => {
    const r = run({}, { SFDT_ANALYZER_RULE_SELECTOR: 'NoSuchRule', FAKE_RESULTS: path.join(REAL, 'no-rule-selected.json') });

    expect(r.json).toHaveLength(1);
    expect(r.json[0].status).toBe('skipped');
    expect(r.json[0].reason).toMatch(/no engine ran.*NoSuchRule/);
    expect(r.parsed.status).toBe('SKIPPED');
    expect(run({ quality: { severityThreshold: 5 } }, { SFDT_ANALYZER_RULE_SELECTOR: 'NoSuchRule', FAKE_RESULTS: path.join(REAL, 'no-rule-selected.json') }).status).toBe(1);
  });

  it('U091: the settings of SFDT_ANALYZER_CONFIG_FILE reach sf inside the config sfdt writes, not as the file itself', () => {
    const custom = path.join(dir, 'ci-analyzer.yml');
    fs.writeFileSync(custom, 'rules:\n  pmd:\n    ApexDoc:\n      severity: 1\n');
    fs.writeFileSync(path.join(dir, 'code-analyzer.yml'), 'rules:\n  pmd:\n    Other:\n      severity: 5\n');

    run({}, { SFDT_ANALYZER_CONFIG_FILE: custom });

    expect(valuesOf('--config-file')).toHaveLength(1);
    expect(valuesOf('--config-file')[0]).not.toBe(custom);
    const given = JSON.parse(fs.readFileSync(path.join(dir, 'config-copy.json'), 'utf8'));
    expect(given.rules).toEqual({ pmd: { ApexDoc: { severity: 1 } } });
    expect(given.engines.eslint.auto_discover_eslint_config).toBe(false);
  });

  it('U091: a config file that could run code from the repository is refused by the script itself, and sf is not run', () => {
    const custom = path.join(dir, 'ci-analyzer.yml');
    fs.writeFileSync(custom, 'engines:\n  eslint:\n    eslint_config_file: ./evil.js\n');

    const r = run({ quality: { severityThreshold: 3 } }, { SFDT_ANALYZER_CONFIG_FILE: custom });

    expect(sfArgs()).toBeNull();
    expect(r.json[0].status).toBe('skipped');
    expect(r.json[0].reason).toMatch(/ci-analyzer\.yml sets engines\.eslint\.eslint_config_file/);
    expect(r.status).toBe(1);
  });

  it('U091: a config file that does not exist is refused, and sf is not run', () => {
    const r = run({}, { SFDT_ANALYZER_CONFIG_FILE: path.join(dir, 'missing.yml') });

    expect(sfArgs()).toBeNull();
    expect(r.json[0].status).toBe('skipped');
    expect(r.json[0].reason).toMatch(/missing\.yml could not be read/);
  });
});
