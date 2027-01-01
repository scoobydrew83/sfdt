import { execa } from './exec.js';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { print } from './output.js';
import { defaultApiVersion } from './api-version-default.js';
import { assertOwnFile } from './safe-path.js';
import { refusedAnalyzerConfig } from './code-analyzer-config.js';
import { packageDirsOf } from './source-dirs.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SCRIPTS_DIR = path.resolve(__dirname, '..', '..', 'scripts');

const SCRIPT_RESULTS = {
  'ops/drift.sh': 'drift-latest.json',
  'ops/rollback.sh': path.join('rollback-backups', 'entry'),
  'core/enhanced-test-runner.sh': path.join('test-results', 'entry'),
};

/** Throws when the script would write its results in the log folder through a link (see assertOwnFile). */
export function assertScriptResults(scriptPath, config) {
  const result = SCRIPT_RESULTS[scriptPath];
  if (result) assertOwnFile(path.join(config.logDir ?? path.join(config._projectRoot ?? process.cwd(), 'logs'), result));
}

/**
 * Build an object of SFDT_ environment variables from a config object.
 * Flattens nested config keys into SFDT_UPPER_SNAKE_CASE vars.
 */
export function buildScriptEnv(config) {
  const env = {};

  if (!config || typeof config !== 'object') return env;

  env.SFDT_PROJECT_ROOT = config._projectRoot || '';
  env.SFDT_CONFIG_DIR = config._configDir || '';
  env.SFDT_PROJECT_NAME = config.projectName || 'Salesforce Project';
  env.SFDT_DEFAULT_ORG = config.defaultOrg || '';
  env.SFDT_SOURCE_PATH = config.defaultSourcePath || 'force-app/main/default';
  env.SFDT_MANIFEST_DIR = config.manifestDir || 'manifest/release';
  env.SFDT_RELEASE_NOTES_DIR = config.releaseNotesDir || 'release-notes';
  // GUARD(test: test/script-runner.test.js::U008: hands the deployment assistant the api-version registry value when the): scripts that write manifests need a version
  env.SFDT_API_VERSION = config.sourceApiVersion || defaultApiVersion();
  env.SFDT_COVERAGE_THRESHOLD = String(config.deployment?.coverageThreshold || 75);
  env.SFDT_LOG_DIR = config.logDir || '';
  // GUARD(test: test/script-runner.test.js::blanks the per-run rollback inputs, so an exported value cannot confirm or): an exported value could confirm a production redeploy or redirect it
  env.SFDT_ROLLBACK_MANIFEST = '';
  env.SFDT_DEPLOY_OUTPUT_FILE = '';
  env.SFDT_CONFIRM_ORG = '';
  // GUARD(test: test/script-runner.test.js::U023: blanks the drift direction, so an exported value cannot turn a run of the dashboard or the bridge around): only sfdt drift --direction sets it
  env.SFDT_DRIFT_DIRECTION = '';
  // GUARD(test: test/lib/script-runner.test.js::lets user-exported SFDT_DEFAULT_BRANCH and SFDT_PARALLEL_DELAY win over config): scripts used to read this from the environment, so it wins
  env.SFDT_DEFAULT_BRANCH = process.env.SFDT_DEFAULT_BRANCH || config.defaultBranch || 'main';
  env.SFDT_PREFLIGHT_ENFORCE_TESTS = config.deployment?.preflight?.enforceTests ? 'true' : '';
  env.SFDT_PREFLIGHT_ENFORCE_BRANCH = config.deployment?.preflight?.enforceBranchNaming ? 'true' : '';
  env.SFDT_PREFLIGHT_ENFORCE_CHANGELOG = config.deployment?.preflight?.enforceChangelog ? 'true' : '';
  env.SFDT_PREFLIGHT_ENFORCE_GIT_CLEAN = config.deployment?.preflight?.enforceGitClean !== false ? 'true' : 'false';
  env.SFDT_PREFLIGHT_ENFORCE_SFDX_PROJECT = config.deployment?.preflight?.enforceSfdxProject !== false ? 'true' : 'false';
  env.SFDT_PREFLIGHT_ENFORCE_UNTRACKED = config.deployment?.preflight?.enforceUntrackedFiles ? 'true' : '';
  env.SFDT_PREFLIGHT_STRICT = config.deployment?.preflight?.strict ? 'true' : '';

  if (config.features && typeof config.features === 'object') {
    for (const [key, value] of Object.entries(config.features)) {
      const envKey = `SFDT_FEATURE_${key.replace(/([A-Z])/g, '_$1').toUpperCase()}`;
      env[envKey] = String(value);
    }
  }

  if (config.environments && typeof config.environments === 'object') {
    if (config.environments.default) {
      env.SFDT_DEFAULT_ENV = config.environments.default;
    }
    if (Array.isArray(config.environments.orgs)) {
      env.SFDT_ENV_ORGS = config.environments.orgs.map((o) => o.alias || o.name || '').join(',');
    }
  }

  if (config.testConfig && typeof config.testConfig === 'object') {
    if (config.testConfig.coverageThreshold !== undefined) {
      env.SFDT_TEST_COVERAGE_THRESHOLD = String(config.testConfig.coverageThreshold);
    }
    if (config.testConfig.testLevel) {
      env.SFDT_TEST_LEVEL = config.testConfig.testLevel;
    }
    if (Array.isArray(config.testConfig.suites)) {
      env.SFDT_TEST_SUITES = config.testConfig.suites.join(',');
    }
    if (Array.isArray(config.testConfig.testClasses)) {
      env.SFDT_TEST_CLASSES = config.testConfig.testClasses.join(',');
    }
    if (Array.isArray(config.testConfig.apexClasses)) {
      env.SFDT_APEX_CLASSES = config.testConfig.apexClasses.join(',');
    }
    if (config.testConfig.parallelDelay !== undefined && !process.env.SFDT_PARALLEL_DELAY) {
      env.SFDT_PARALLEL_DELAY = String(config.testConfig.parallelDelay);
    }
  }

  env.SFDT_ANALYZER_REFUSED = refusedAnalyzerConfig(config._projectRoot) || '';
  env.SFDT_SOURCE_DIRS = packageDirsOf(config).join('\n');
  // GUARD(test: test/lib/code-analyzer-script.test.js::U091: an exported SFDT_ANALYZER_TARGETS, rule selector or config file does not reach a run that did not ask for it): an exported value would change what a run of the dashboard scans, with which rules and config
  env.SFDT_ANALYZER_TARGETS = '';
  env.SFDT_ANALYZER_RULE_SELECTOR = '';
  env.SFDT_ANALYZER_CONFIG_FILE = '';
  const severityThreshold = Number(config.quality?.severityThreshold);
  env.SFDT_ANALYZER_SEVERITY_THRESHOLD = Number.isInteger(severityThreshold) && severityThreshold >= 1 && severityThreshold <= 5 ? String(severityThreshold) : '';
  env.SFDT_MANIFEST_LAYOUT = config.manifestLayout || 'flat';
  env.SFDT_CHANGELOG_DIR = config.changelogDir || 'changelogs';

  return env;
}

/**
 * Run a shell script from the sfdt package's scripts/ directory.
 *
 * @param {string} scriptPath - Relative path within scripts/ (e.g., 'deploy/push.sh')
 * @param {object} config - The merged sfdt config object
 * @param {object} [options] - Execution options
 * @param {string[]} [options.args] - Arguments to pass to the script
 * @param {string} [options.cwd] - Working directory (defaults to project root)
 * @param {object} [options.env] - Additional environment variables
 * @param {boolean} [options.interactive] - Use stdio inherit for TTY passthrough (default: true)
 * @param {boolean} [options.capture] - For `--json`: run without a terminal (SFDT_NON_INTERACTIVE=true, stdin closed), show the output on stderr and return it, stdout and stderr interleaved, as `all` (also on the error)
 * @param {boolean} [options.dryRun] - Print what would be executed without running (default: false)
 */
export async function runScript(scriptPath, config, options = {}) {
  const {
    args = [],
    cwd,
    env: extraEnv = {},
    interactive = true,
    captureStdout = false,
    capture = false,
    dryRun = false,
  } = options;

  const fullPath = path.resolve(SCRIPTS_DIR, scriptPath);

  if (!dryRun && !(await fs.pathExists(fullPath))) {
    throw new Error(`Script not found: ${fullPath}`);
  }

  if (dryRun) {
    const workDir = cwd || config._projectRoot || process.cwd();
    const scriptEnv = buildScriptEnv(config);
    const mergedEnv = { ...scriptEnv, ...extraEnv };
    const sfdtVars = Object.entries(mergedEnv)
      .filter(([k, v]) => k.startsWith('SFDT_') && v)
      .sort(([a], [b]) => a.localeCompare(b));

    print.info(`[dry-run] Script : ${scriptPath}`);
    print.info(`[dry-run] Full path: ${fullPath}`);
    print.info(`[dry-run] Working dir: ${workDir}`);
    if (args.length) print.info(`[dry-run] Args: ${args.join(' ')}`);
    if (sfdtVars.length) {
      print.info('[dry-run] SFDT_ environment:');
      for (const [k, v] of sfdtVars) {
        print.step(`           ${k}=${v}`);
      }
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  }

  assertScriptResults(scriptPath, config);

  try {
    await fs.chmod(fullPath, 0o755);
  } catch (err) {
    throw new Error(`Failed to set executable permission on ${fullPath}: ${err.message}`);
  }

  const scriptEnv = buildScriptEnv(config);
  const mergedEnv = {
    ...process.env,
    ...scriptEnv,
    SFDT_NON_INTERACTIVE: !process.stdin.isTTY || options.interactive === false || capture ? 'true' : 'false',
    ...extraEnv,
  };

  const execOptions = {
    cwd: cwd || config._projectRoot || process.cwd(),
    env: mergedEnv,
    reject: false,
  };

  if (capture) {
    execOptions.stdio = ['ignore', ['pipe', 2], ['pipe', 2]];
    execOptions.all = true;
  } else if (captureStdout) {
    execOptions.stdio = ['inherit', 'pipe', 'inherit'];
  } else if (interactive) {
    execOptions.stdio = 'inherit';
  }

  const result = await execa(fullPath, args, execOptions);

  if (result.exitCode !== 0) {
    const error = new Error(
      `Script "${scriptPath}" exited with code ${result.exitCode}` +
        (result.stderr ? `\n${result.stderr}` : ''),
    );
    error.exitCode = result.exitCode;
    error.signal = result.signal;
    error.stdout = result.stdout;
    error.stderr = result.stderr;
    error.all = result.all;
    throw error;
  }

  return result;
}
