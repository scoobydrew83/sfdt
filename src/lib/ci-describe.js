/**
 * `sfdt ci describe` (G14): the pipeline rules of an sfdt project in one
 * read-only JSON document, so an agent or a pipeline step can read the target
 * orgs, gates and release settings instead of parsing .sfdt/ files itself.
 *
 * Reads only: the project config (via loadConfig) and which sfdt pipeline files
 * exist. Secret values are never read; only the names the auth method needs.
 */
import fs from 'fs-extra';
import path from 'path';
import { loadConfig } from './config.js';
import { CI_PROVIDERS, CI_TYPES } from './ci-capabilities.js';
import { authSecretNames } from './ci-templates.js';
import { DEFAULT_BASELINE } from './quality-gate.js';

const pick = (obj, keys) =>
  Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, obj[k]]));

const TARGET_KEYS = ['orgAlias', 'timeout', 'parallelTests', 'coverageThreshold'];

// GUARD(test: test/lib/ci-describe.test.js::G14: reads an older environments.json that holds the map at the top level): older projects hold the environment map at the top level
function describeTargets(environmentsFile) {
  const map = environmentsFile?.environments ?? environmentsFile ?? {};
  if (typeof map !== 'object' || Array.isArray(map)) return [];
  return Object.entries(map)
    .filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v))
    .map(([name, v]) => ({ name, ...pick(v, TARGET_KEYS) }));
}

// GUARD(test: test/lib/ci-describe.test.js::G14: lists the sfdt pipelines on disk and the secret names): must match defaultOutPath in src/commands/ci.js
function pipelineFile(provider, type) {
  return provider === 'github'
    ? `.github/workflows/sfdt-${type}.yml`
    : `.sfdt/ci/${provider}-${type}.yml`;
}

async function findPipelines(root) {
  const found = [];
  for (const provider of CI_PROVIDERS) {
    for (const type of CI_TYPES) {
      const file = pipelineFile(provider, type);
      if (await fs.pathExists(path.join(root, file))) found.push({ provider, type, file });
    }
  }
  return found;
}

/**
 * @param {string} [startDir] - Directory to start the project search from (default: cwd).
 * @returns {Promise<object>} the description; throws ConfigError outside an sfdt project.
 */
export async function describeCi(startDir) {
  const config = await loadConfig(startDir);
  const root = config._projectRoot;
  const deployment = config.deployment ?? {};
  const ci = config.ci ?? {};
  const authMethod = ci.authMethod ?? 'jwt';

  return {
    project: {
      name: config.projectName || path.basename(root),
      defaultOrg: config.defaultOrg || null,
      defaultBranch: config.defaultBranch || 'main',
      sourceApiVersion: config.sourceApiVersion ?? null,
      packageDirectories: (config.packageDirectories ?? []).map((d) => ({
        path: d.path,
        default: !!d.default,
      })),
    },
    targets: describeTargets(config.environments),
    gates: {
      coverageThreshold: deployment.coverageThreshold ?? null,
      keyClasses: deployment.keyClasses ?? [],
      preflight: deployment.preflight ?? {},
      smartDeploy: deployment.smart ?? {},
      qualityBaseline: {
        path: DEFAULT_BASELINE,
        present: await fs.pathExists(path.join(root, DEFAULT_BASELINE)),
      },
    },
    ci: {
      authMethod,
      environment: ci.environment ?? 'production',
      runner: ci.runner ?? 'npx',
      secretNames: String(authSecretNames(authMethod) ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    },
    release: {
      manifestDir: config.manifestDir ?? null,
      manifestLayout: config.manifestLayout,
      changelogDir: config.changelogDir,
      releaseNotesDir: config.releaseNotesDir ?? null,
    },
    pipelines: await findPipelines(root),
  };
}

/** Plain-text rendering for the terminal. */
export function formatCiDescription(d) {
  const lines = [];
  lines.push(`Project: ${d.project.name} (branch ${d.project.defaultBranch}, default org ${d.project.defaultOrg ?? 'not set'})`);
  lines.push('Target orgs:');
  if (d.targets.length === 0) lines.push('  (none in .sfdt/environments.json)');
  for (const t of d.targets) {
    const cov = t.coverageThreshold !== undefined ? `, coverage ${t.coverageThreshold}%` : '';
    lines.push(`  ${t.name}: ${t.orgAlias || '(no alias)'}${cov}`);
  }
  lines.push(`Coverage gate: ${d.gates.coverageThreshold ?? 'not set'}%`);
  const enforced = Object.entries(d.gates.preflight)
    .filter(([, v]) => v === true)
    .map(([k]) => k);
  lines.push(`Preflight enforces: ${enforced.length ? enforced.join(', ') : 'nothing'}`);
  lines.push(`Smart deploy: ${d.gates.smartDeploy.enabled ? `on (base ${d.gates.smartDeploy.deltaBase ?? 'main'})` : 'off'}`);
  lines.push(`Quality baseline: ${d.gates.qualityBaseline.path} ${d.gates.qualityBaseline.present ? '(present)' : '(missing)'}`);
  lines.push(`CI: auth ${d.ci.authMethod} (secrets ${d.ci.secretNames.join(', ')}), environment ${d.ci.environment}, runner ${d.ci.runner}`);
  lines.push(`Release: manifests in ${d.release.manifestDir ?? 'not set'} (${d.release.manifestLayout}), changelogs in ${d.release.changelogDir}`);
  lines.push('Pipelines:');
  if (d.pipelines.length === 0) lines.push('  (none generated by sfdt ci init)');
  for (const p of d.pipelines) lines.push(`  ${p.provider} ${p.type}: ${p.file}`);
  return lines.join('\n');
}
