import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_SCHEMA, loadAll, mergeTag } from 'js-yaml';
import { showControlChars } from './control-chars.js';
import { TRUST_ENV_VAR } from './config-trust.js';

const CONFIG_FILES = ['code-analyzer.yaml', 'code-analyzer.yml'];

const eslintConfig = (name) => fileURLToPath(new URL(`../templates/code-analyzer/${name}`, import.meta.url));

const SAFE_SETTINGS = new Set(['log_level', 'rules', 'ignores', 'suppressions']);

const SAFE_ENGINE_SETTINGS = new Set([
  'disable_engine',
  'file_extensions',
  'rule_languages',
  'custom_rules',
  'minimum_tokens',
  'skip_duplicate_files',
  'eslint_ignore_file',
  'disable_javascript_base_config',
  'disable_lwc_base_config',
  'disable_slds_base_config',
  'disable_typescript_base_config',
  'disable_react_base_config',
  'disable_limit_reached_violations',
  'java_max_heap_size',
  'java_thread_count',
  'java_thread_timeout',
  'api_timeout_ms',
  'api_initial_retry_ms',
  'api_max_retry_ms',
  'api_backoff_multiplier',
]);

const isUnset = (value) => value === null || value === undefined || value === false || (Array.isArray(value) && !value.length);

const entriesOf = (value) => (value && typeof value === 'object' ? Object.entries(value) : []);

function unsafeSettings(config) {
  const found = [];
  for (const [key, value] of entriesOf(config)) {
    const name = key.toLowerCase();
    if (name === 'engines') {
      for (const [engine, settings] of entriesOf(value)) {
        for (const [setting, set] of entriesOf(settings)) {
          if (!SAFE_ENGINE_SETTINGS.has(setting.toLowerCase()) && !isUnset(set)) found.push(`engines.${engine}.${setting}`);
        }
      }
    } else if (!SAFE_SETTINGS.has(name) && !isUnset(value)) {
      found.push(key);
    }
  }
  return found;
}

const ANALYZER_SCHEMA = CORE_SCHEMA.withTags(mergeTag);

function readConfig(file) {
  const documents = loadAll(fs.readFileSync(file, 'utf8'), { schema: ANALYZER_SCHEMA });
  if (documents.length > 1) throw new Error('expected a single document');
  return documents[0];
}

function readConfigs(projectRoot) {
  return CONFIG_FILES.map((name) => ({ name, file: path.join(projectRoot, name) }))
    .filter(({ file }) => fs.existsSync(file))
    .map(({ name, file }) => ({ name, config: readConfig(file) }));
}

function lowerCaseKeys(value) {
  return Object.fromEntries(entriesOf(value).map(([key, set]) => [key.toLowerCase(), set]));
}

export function analyzerConfigFiles(projectRoot) {
  let ignoreFile;
  try {
    ignoreFile = lowerCaseKeys(lowerCaseKeys(lowerCaseKeys(readConfigs(projectRoot)[0]?.config).engines).eslint).eslint_ignore_file;
  } catch {
    ignoreFile = null;
  }
  return [...CONFIG_FILES, ...(typeof ignoreFile === 'string' && ignoreFile ? [ignoreFile] : [])];
}

/**
 * The config to give Code Analyzer with `--config-file`, as JSON, or '' to let it read the project's own
 * (with the opt-in). Its ESLint rules load `react` and `eslint-import-resolver-node` from the project; the
 * ESLint config named here prevents both. Call it only when `refusedAnalyzerConfig` is null.
 */
export function analyzerConfigText(projectRoot, configFile) {
  if (!projectRoot || process.env[TRUST_ENV_VAR] === '1') return '';
  const config = lowerCaseKeys(configFile ? readConfig(path.resolve(projectRoot, configFile)) : readConfigs(projectRoot)[0]?.config);
  const engines = Object.fromEntries(Object.entries(lowerCaseKeys(config.engines)).map(([name, set]) => [name, lowerCaseKeys(set)]));
  // GUARD(test: test/lib/code-analyzer-config.test.js::uses the older ESLint config for a project with an ESLint ignore file): next to the newer kind Code Analyzer does not read the ignore file
  const file = eslintConfig(engines.eslint?.eslint_ignore_file ? '.eslintrc.cjs' : 'eslint.config.cjs');
  engines.eslint = { ...engines.eslint, eslint_config_file: file, auto_discover_eslint_config: false };
  return JSON.stringify({ ...config, config_root: path.resolve(projectRoot), engines });
}

/**
 * Why Code Analyzer must not run in this project, or null. It loads `code-analyzer.yml` from the
 * folder it runs in, and settings such as `eslint_config_file` and `python_command` make it run
 * code from that repository; a PMD ruleset can read environment variables and send them to a server.
 * Only settings known to do neither are accepted.
 *
 * @param {string} projectRoot
 * @returns {string|null}
 */
export function refusedAnalyzerConfig(projectRoot, configFile) {
  if (!projectRoot) return null;
  // GUARD(test: test/lib/code-analyzer-config.test.js::U091: a config file named for one run goes through the same check as code-analyzer.yml): a config file named for one run can run code as code-analyzer.yml can
  const named = configFile ? path.resolve(projectRoot, configFile) : null;
  if (named && !fs.existsSync(named)) return `${path.basename(named)} could not be read`;
  if (process.env[TRUST_ENV_VAR] === '1') return null;
  for (const name of named ? [path.basename(named)] : CONFIG_FILES) {
    const file = named ?? path.join(projectRoot, name);
    if (!fs.existsSync(file)) continue;
    let settings;
    try {
      settings = unsafeSettings(readConfig(file));
    } catch {
      return `${name} could not be read`;
    }
    if (settings.length) {
      const names = settings.map((s) => JSON.stringify(s).slice(1, -1).slice(0, 100)).slice(0, 5).join(', ');
      return `${name} sets ${names}, not on the list of settings known to be safe (some run code from the repository); set ${TRUST_ENV_VAR}=1 if you trust it`;
    }
  }
  return null;
}

/** A path as a value of `--target` or `--workspace`, which `sf` splits at every comma without a backslash and trims. */
export function analyzerPath(file) {
  // GUARD(test: test/lib/code-analyzer-paths.test.js::passes a path with a comma as one path): Code Analyzer would scan other files and miss this one
  return `${path.isAbsolute(file) ? '' : './'}${file.replaceAll(',', '\\,')}`;
}

const isMisreadPath = (file) => /[*?\\]/.test(file);

function pathsHiddenByCase(files) {
  const byKey = new Map();
  for (const file of files) byKey.set(file.toLowerCase(), [...(byKey.get(file.toLowerCase()) ?? []), file]);
  const hides = (other, file) => other !== file && other !== '.' && !file.startsWith(`${other}/`);
  return files.filter((file) => {
    const parts = file.toLowerCase().split('/');
    return parts.some((_, i) => byKey.get(parts.slice(0, i + 1).join('/'))?.some((other) => hides(other, file)));
  });
}

export const unscannablePaths = (files) => [...new Set([...files.filter(isMisreadPath), ...pathsHiddenByCase(files)])];

/** Why Code Analyzer cannot be told to scan exactly these paths; null when it can. */
export function refusedAnalyzerPaths(files) {
  const named = (list) => `${showControlChars(list[0]).slice(0, 200)}${list.length > 1 ? ` and ${list.length - 1} more` : ''}`;
  const reasons = [];
  // GUARD(test: test/lib/code-analyzer-paths.test.js::does not scan a path that Code Analyzer reads as another one): it would scan other files and miss this one
  const misread = files.filter(isMisreadPath);
  if (misread.length) reasons.push(`Code Analyzer reads *, ? and \\ in a path in its own way, so it cannot scan ${named(misread)}: rename it`);
  // GUARD(test: test/lib/code-analyzer-paths.test.js::does not scan paths that differ only in letter case): it drops one of them without a word
  const hidden = pathsHiddenByCase(files);
  if (hidden.length) reasons.push(`Code Analyzer ignores letter case in paths, so it does not scan every one of ${named(hidden)}: rename them`);
  return reasons.join('; ') || null;
}
