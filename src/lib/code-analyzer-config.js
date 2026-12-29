import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { TRUST_ENV_VAR } from './config-trust.js';

const CONFIG_FILES = ['code-analyzer.yaml', 'code-analyzer.yml'];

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

/**
 * Why Code Analyzer must not run in this project, or null. It loads `code-analyzer.yml` from the
 * folder it runs in, and settings such as `eslint_config_file` and `python_command` make it run
 * code from that repository; a PMD ruleset can read environment variables and send them to a server.
 * Only settings known to do neither are accepted.
 *
 * @param {string} projectRoot
 * @returns {string|null}
 */
export function refusedAnalyzerConfig(projectRoot) {
  if (!projectRoot || process.env[TRUST_ENV_VAR] === '1') return null;
  for (const name of CONFIG_FILES) {
    const file = path.join(projectRoot, name);
    if (!fs.existsSync(file)) continue;
    let settings;
    try {
      settings = unsafeSettings(yaml.load(fs.readFileSync(file, 'utf8')));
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
