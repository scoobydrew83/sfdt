/**
 * How this copy of sfdt was installed, so `sfdt update` can give the update
 * step that route needs instead of always running a global npm install.
 *
 *   - 'sf-plugin'  — installed with `sf plugins install @sfdt/plugin`; the CLI
 *                    is a dependency inside the Salesforce CLI's data directory.
 *                    That directory's package.json is the one the sf CLI's
 *                    plugin manager writes (@oclif/plugin-plugins, plugins.js:
 *                    `{ private: true, dependencies, oclif: { schema: 1, plugins } }`).
 *   - 'docker'     — running inside a container (the published image installs
 *                    the CLI globally; updating it in place is lost on exit).
 *   - 'npm-global' — everything else: the route `sfdt update` has always taken.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DOCKER_IMAGE } from './ci-templates.js';

const PLUGIN = '@sfdt/plugin';

/** The @sfdt/cli package root this module belongs to. */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Docker writes /.dockerenv; Podman writes /run/.containerenv. */
export function inContainer() {
  return fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function listsPlugin(pkg) {
  if (!pkg?.oclif || pkg.oclif.schema === undefined) return false;
  const plugins = Array.isArray(pkg.oclif.plugins) ? pkg.oclif.plugins : [];
  if (plugins.some((p) => (typeof p === 'string' ? p : p?.name) === PLUGIN)) return true;
  return Boolean(pkg.dependencies?.[PLUGIN]);
}

/**
 * @param {object} [options]
 * @param {string} [options.packageRoot] - the @sfdt/cli package root (injectable for tests)
 * @param {() => boolean} [options.inContainer]
 * @returns {'sf-plugin'|'docker'|'npm-global'}
 */
export function detectInstallRoute({ packageRoot = PACKAGE_ROOT, inContainer: isContainer = inContainer } = {}) {
  const parts = path.resolve(packageRoot).split(path.sep);
  // .../node_modules/@sfdt/plugin/node_modules/@sfdt/cli
  for (let i = 0; i + 2 < parts.length; i++) {
    if (parts[i] === 'node_modules' && parts[i + 1] === '@sfdt' && parts[i + 2] === 'plugin') return 'sf-plugin';
  }
  // .../<sf data dir>/node_modules/@sfdt/cli, where <sf data dir>/package.json lists the plugin
  for (let i = parts.length - 1; i > 0; i--) {
    if (parts[i] !== 'node_modules') continue;
    const owner = parts.slice(0, i).join(path.sep) || path.sep;
    if (listsPlugin(readJson(path.join(owner, 'package.json')))) return 'sf-plugin';
  }
  if (isContainer()) return 'docker';
  return 'npm-global';
}

/** The image name without its tag, e.g. `ghcr.io/<owner>/sfdt`. */
export const DOCKER_IMAGE_NAME = DOCKER_IMAGE.replace(/:[^/:]+$/, '');

/**
 * The update step for a route that sfdt cannot (or should not) perform itself.
 * Returns null for 'npm-global', which `sfdt update` runs.
 *
 * @param {'sf-plugin'|'docker'|'npm-global'} route
 * @param {string} latestVersion
 * @returns {{ route: string, lines: string[] } | null}
 */
export function updateInstructions(route, latestVersion) {
  if (route === 'sf-plugin') {
    return {
      route,
      lines: [
        `sfdt is installed as the Salesforce CLI plugin ${PLUGIN}. Update it through the Salesforce CLI:`,
        '  sf plugins update',
        `If it stays on the old version, reinstall it: sf plugins install ${PLUGIN}@latest`,
      ],
    };
  }
  if (route === 'docker') {
    return {
      route,
      lines: [
        'sfdt is running from the container image; an update inside the container is lost when it exits.',
        `Pull the new image tag instead: docker pull ${DOCKER_IMAGE_NAME}:${latestVersion}`,
        `and use ${DOCKER_IMAGE_NAME}:${latestVersion} (or :latest) in your CI job image.`,
      ],
    };
  }
  return null;
}
