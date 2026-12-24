import { fileURLToPath } from 'url';
import fs from 'fs-extra';
import { readFileSync } from 'fs';
import path from 'path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { sanitizeUntrustedConfig, formatRefusals } from './config-trust.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONFIG_DIR_NAME = '.sfdt';
const SFDX_PROJECT_FILE = 'sfdx-project.json';

const CONFIG_FILES = {
  config: 'config.json',
  environments: 'environments.json',
  pullConfig: 'pull-config.json',
  testConfig: 'test-config.json',
};

const _ajv = new Ajv({ allErrors: true, strict: false });
addFormats(_ajv);

const _configSchema = JSON.parse(
  readFileSync(path.join(__dirname, 'config-schema.json'), 'utf8'),
);
const _validate = _ajv.compile(_configSchema);

function formatAjvErrors(errors) {
  const requiredErrors = errors.filter((e) => e.keyword === 'required');
  if (requiredErrors.length > 0) {
    const missing = requiredErrors.map((e) => e.params.missingProperty).join(', ');
    return (
      `Invalid configuration: missing required keys: ${missing}.\n` +
      `Run 'sfdt init' to regenerate the configuration.`
    );
  }
  const e = errors[0];
  const rawPath = e.instancePath.replace(/^\//, '').replace(/\//g, '.');
  const fieldPath = rawPath || '(root)';
  const more = errors.length > 1 ? ` (+ ${errors.length - 1} more errors)` : '';

  if (fieldPath === 'defaultOrg') {
    return (
      `Invalid configuration: "defaultOrg" must be a non-empty string (e.g. "my-org-alias")${more}.\n` +
      `Run 'sfdt init' to regenerate the configuration.`
    );
  }
  if (fieldPath.includes('coverageThreshold')) {
    return `Invalid configuration: "deployment.coverageThreshold" must be a number between 0 and 100${more}.`;
  }
  if (fieldPath === 'logDir') {
    return `Invalid configuration: "logDir" must be a string path when provided${more}.`;
  }
  if (fieldPath === 'environments.orgs') {
    return `Invalid configuration: "environments.orgs" must be an array of org objects${more}.`;
  }
  if (e.keyword === 'enum') {
    const allowed = e.params.allowedValues.join(', ');
    return (
      `Invalid configuration: "${fieldPath}" must be one of: ${allowed}${more}.\n` +
      `Run 'sfdt init' to regenerate the configuration.`
    );
  }
  if (e.keyword === 'type') {
    const article = ['a', 'e', 'i', 'o', 'u'].includes(e.params.type[0]) ? 'an' : 'a';
    return `Invalid configuration: "${fieldPath}" must be ${article} ${e.params.type}${more}.`;
  }
  if (e.keyword === 'minimum' || e.keyword === 'exclusiveMinimum') {
    return `Invalid configuration: "${fieldPath}" must be ≥ ${e.params.limit}${more}.`;
  }
  if (e.keyword === 'maximum' || e.keyword === 'exclusiveMaximum') {
    return `Invalid configuration: "${fieldPath}" must be ≤ ${e.params.limit}${more}.`;
  }
  if (e.keyword === 'minLength') {
    return (
      `Invalid configuration: "${fieldPath}" must be a non-empty string${more}.\n` +
      `Run 'sfdt init' to regenerate the configuration.`
    );
  }
  if (e.keyword === 'additionalProperties') {
    // `ai.apiKey` was accepted by the schema but read by nothing — the HTTP
    // provider has always taken its key from `process.env[ai.apiKeyEnv]`. It was
    // dropped rather than left as a place a secret could accumulate (golden
    // principle #4, sfdt-private#15 L4), so say what to do instead of leaving
    // an upgrader with a bare "unknown key".
    if (fieldPath === 'ai' && e.params.additionalProperty === 'apiKey') {
      return (
        `Invalid configuration: "ai.apiKey" is no longer a config key — config stores the NAME of ` +
        `an environment variable, never a secret value${more}.\n` +
        `Move the key into your environment and set "ai.apiKeyEnv" to that variable's name.`
      );
    }
    return `Invalid configuration: "${fieldPath}" contains unknown key "${e.params.additionalProperty}"${more}.`;
  }

  return `Invalid configuration: field "${fieldPath}" ${e.message}${more}.`;
}

/**
 * Config keys that an earlier release read and this one does not. A committed
 * `.sfdt/config.json` may still carry them (older `sfdt init` wrote them), so
 * they are dropped from the loaded config, before validation, instead of
 * failing the load. The file itself is left as it is. Returns the dotted paths
 * worth a warning: a key with `inUse` is dropped silently unless it asked for
 * something, because `sfdt init` wrote empty plugin keys into every project.
 */
const REMOVED_CONFIG_KEYS = [
  { path: 'mcp.enabled', parent: 'mcp', key: 'enabled' },
  { path: 'mcp.salesforce', parent: 'mcp', key: 'salesforce' },
  // `inUse` is what the removed plugin loader counted as on.
  {
    path: 'plugins',
    key: 'plugins',
    inUse: (value) => Array.isArray(value) && value.some((p) => typeof p === 'string' && p.trim()),
  },
  { path: 'pluginOptions', key: 'pluginOptions', inUse: (value) => value?.autoDiscover === true },
];

// Why each removed key is ignored, and what to use instead. One warning line per group.
const REMOVED_KEY_NOTES = [
  {
    matches: (dotted) => dotted.startsWith('mcp.'),
    note: 'which sfdt no longer reads (the bundled Salesforce MCP client was removed). The setting is ignored; delete it from the file.',
  },
  {
    matches: (dotted) => dotted.startsWith('plugin'),
    note:
      'ignored because the sfdt plugin system was removed. Build an sf plugin instead ' +
      '(`sf dev generate plugin`, then `sf plugins link`) and delete the plugin keys from the file.',
  },
];

// One load can happen several times in a process (command, audit logger, dashboard).
const warnedRemovedKeys = new Set();

function warnRemovedKeys(configPath, dropped) {
  for (const { matches, note } of REMOVED_KEY_NOTES) {
    const keys = dropped.filter(matches);
    if (keys.length === 0) continue;
    const message = `Warning: ${configPath} sets ${keys.join(', ')}, ${note}`;
    if (warnedRemovedKeys.has(message)) continue;
    warnedRemovedKeys.add(message);
    console.warn(message);
  }
}

export function dropRemovedConfigKeys(config) {
  const dropped = [];
  for (const { path: dotted, parent, key, inUse } of REMOVED_CONFIG_KEYS) {
    const holder = parent ? config?.[parent] : config;
    if (holder && typeof holder === 'object' && key in holder) {
      if (!inUse || inUse(holder[key])) dropped.push(dotted);
      delete holder[key];
    }
  }
  return dropped;
}

/**
 * Error subclass for configuration problems.
 * Carries exitCode 2 so the CLI entry point can set the correct exit status.
 */
export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
    this.exitCode = 2;
  }
}

/**
 * Walk up from startDir to find the directory containing both
 * sfdx-project.json and .sfdt/
 */
export function getConfigDir(startDir) {
  const root = findProjectWithConfig(startDir || process.cwd());
  return path.join(root, CONFIG_DIR_NAME);
}

/**
 * Load and merge all .sfdt/ configuration files into a single object.
 */
export async function loadConfig(startDir) {
  let configDir;
  try {
    configDir = getConfigDir(startDir);
  } catch (err) {
    throw new ConfigError(err.message);
  }

  const configPath = path.join(configDir, CONFIG_FILES.config);
  if (!(await fs.pathExists(configPath))) {
    throw new ConfigError(
      `Configuration file not found: ${configPath}\nRun 'sfdt init' first to create the .sfdt/ configuration directory.`,
    );
  }

  let config;
  try {
    config = await fs.readJson(configPath);
  } catch (err) {
    throw new ConfigError(
      `Failed to parse ${configPath}: ${err.message}\nEnsure the file contains valid JSON.`,
    );
  }

  warnRemovedKeys(configPath, dropRemovedConfigKeys(config));

  validateConfig(config);

  const merged = { ...config };

  for (const [key, filename] of Object.entries(CONFIG_FILES)) {
    if (key === 'config') continue;
    const filePath = path.join(configDir, filename);
    if (await fs.pathExists(filePath)) {
      try {
        merged[key] = await fs.readJson(filePath);
      } catch (err) {
        throw new ConfigError(`Failed to parse ${filePath}: ${err.message}`);
      }
    }
  }

  merged._configDir = configDir;
  merged._projectRoot = path.dirname(configDir);

  // Enrich with sfdx-project.json values if not already set
  const sfdxPath = path.join(merged._projectRoot, SFDX_PROJECT_FILE);
  if (await fs.pathExists(sfdxPath)) {
    // Committed file — a malformed one threw a raw SyntaxError here, which read as a crash
    // rather than a config problem at every call site.
    let sfdxProject;
    try {
      sfdxProject = await fs.readJson(sfdxPath);
    } catch (err) {
      throw new ConfigError(
        `Failed to parse ${sfdxPath}: ${err.message}\nEnsure the file contains valid JSON.`,
      );
    }
    if (!merged.sourceApiVersion && sfdxProject.sourceApiVersion) {
      merged.sourceApiVersion = sfdxProject.sourceApiVersion;
    }
    if (sfdxProject.packageDirectories?.length) {
      const dirs = sfdxProject.packageDirectories;
      if (!merged.defaultSourcePath) {
        const defaultPkg = dirs.find((d) => d.default) || dirs[0];
        merged.defaultSourcePath = defaultPkg.path + '/main/default';
      }
      merged.packageDirectories = dirs.map((d) => ({
        path: d.path,
        default: !!d.default,
        absolutePath: path.join(merged._projectRoot, d.path),
        name: d.name ?? d.path.split('/').at(-1),
      }));

      // Surface missing package directories at load time rather than letting
      // deploy/manifest/pull fail later with an opaque sf CLI error.
      const missing = merged.packageDirectories.filter(
        (d) => !fs.pathExistsSync(d.absolutePath),
      );
      if (missing.length > 0) {
        console.warn(
          `Warning: packageDirectories path(s) in ${SFDX_PROJECT_FILE} not found on disk: ` +
            missing.map((d) => d.path).join(', '),
        );
      }
    }
  }
  merged.manifestLayout = merged.manifestLayout || 'flat';
  merged.changelogDir = merged.changelogDir || 'changelogs';

  // `.sfdt/config.json` is committed and therefore arrives with whatever repo
  // was cloned. Strip the keys that are not safe to take from it before any
  // consumer can act on them. See config-trust.js for the list.
  const { config: safe, refused } = sanitizeUntrustedConfig(merged);
  if (refused.length > 0) {
    console.warn(formatRefusals(refused, configPath));
    // Which settings were dropped, by name only (the values are in the warning
    // above). Most commands carry on with the default; one for which the default
    // is not what was asked for (a backup into another folder) reads this and stops.
    safe._refusedSettings = refused.map((r) => r.path);
  }

  return safe;
}

/**
 * Validate that a config object has the required structure.
 * Throws ConfigError with a descriptive message on failure.
 */
export function validateConfig(config) {
  if (!config || typeof config !== 'object') {
    throw new ConfigError('Invalid configuration: config must be a non-null object.');
  }

  const valid = _validate(config);
  if (!valid) {
    throw new ConfigError(formatAjvErrors(_validate.errors));
  }
}

/**
 * The nearest ancestor of startDir that looks like a Salesforce DX project
 * (contains sfdx-project.json), or null if there is none. Never throws.
 *
 * Deliberately looser than findProjectWithConfig: a project whose `.sfdt/` is missing, or
 * whose committed config does not parse, is STILL a project. A security decision that asks
 * "was I launched inside a project?" must not depend on that project's files being
 * well-formed — `sfdx-project.json` and `.sfdt/config.json` are committed and arrive with
 * whatever repo was cloned, so a hostile repo could otherwise choose the answer by shipping
 * a broken one. See SfdtMcpServer#start.
 */
export function findProjectRoot(startDir) {
  let current = path.resolve(startDir || process.cwd());
  const { root } = path.parse(current);

  while (current !== root) {
    if (fs.pathExistsSync(path.join(current, SFDX_PROJECT_FILE))) return current;
    current = path.dirname(current);
  }

  return null;
}

/**
 * Walk up from startDir looking for a directory that contains
 * sfdx-project.json and .sfdt/. Returns the project root path.
 */
function findProjectWithConfig(startDir) {
  let current = path.resolve(startDir);
  const { root } = path.parse(current);

  while (current !== root) {
    const hasSfdxProject = fs.pathExistsSync(path.join(current, SFDX_PROJECT_FILE));
    const hasSfdtDir = fs.pathExistsSync(path.join(current, CONFIG_DIR_NAME));

    if (hasSfdxProject && hasSfdtDir) {
      return current;
    }

    if (hasSfdxProject && !hasSfdtDir) {
      throw new ConfigError(
        `Found Salesforce DX project at ${current} but no .sfdt/ directory.\n` +
          `Run 'sfdt init' first to initialize configuration.`,
      );
    }

    current = path.dirname(current);
  }

  throw new ConfigError(
    `Could not find a Salesforce DX project with .sfdt/ configuration.\n` +
      `Run 'sfdt init' in your project root to get started.`,
  );
}
