import path from 'path';
import fs from 'fs-extra';
import { readDeployFiles, deployReplacements } from './metadata-registry.js';
import { AGENT_TYPES } from './agent-release-checks.js';

const READ_ENDINGS = ['-meta.xml', '.agent'];

const firstLine = (err) => String(err?.message ?? err).split('\n')[0];

function packageDirs(config) {
  const dirs = config?.packageDirectories?.length ? config.packageDirectories.map((d) => d.path) : [config?.defaultSourcePath || 'force-app'];
  return [...new Set(dirs.filter(Boolean))].map((d) => path.resolve(config._projectRoot, d));
}

async function projectReplacements(projectRoot, { envFilter }) {
  let project;
  try {
    project = await fs.readJson(path.join(projectRoot, 'sfdx-project.json'));
  } catch {
    return [];
  }
  const configured = Array.isArray(project?.replacements) ? project.replacements : [];
  return configured
    .map((r) => (r.replaceWithFile && !path.isAbsolute(r.replaceWithFile) ? { ...r, replaceWithFile: path.join(projectRoot, r.replaceWithFile) } : r))
    .filter(envFilter);
}

async function readFile(file, projectRoot, replacements, lib) {
  const shown = path.relative(projectRoot, file);
  const raw = await fs.readFile(file, 'utf8');
  if (!replacements.length) return { path: shown, raw, text: raw, error: null };
  try {
    const marked = await lib.getReplacements({ xml: file, walkContent: () => [] }, replacements);
    const forFile = marked?.[file] ?? [];
    const text = forFile.length ? (await lib.replacementIterations(raw, forFile)).output : raw;
    return { path: shown, raw, text, error: null };
  } catch (err) {
    return { path: shown, raw, text: null, error: firstLine(err) };
  }
}

export async function readAgentSource({ additive, config }) {
  const members = AGENT_TYPES.flatMap((type) => Array.from(additive?.[type] ?? []).map((name) => ({ type, name })));
  if (!members.length) return { components: [] };
  const projectRoot = config._projectRoot;
  const found = readDeployFiles(projectRoot, packageDirs(config), members);
  const lib = deployReplacements();
  const replacements = await projectReplacements(projectRoot, lib);
  const components = [];
  for (const component of found) {
    const files = [];
    for (const file of component.files.filter((f) => READ_ENDINGS.some((ending) => f.endsWith(ending)))) {
      files.push(await readFile(file, projectRoot, replacements, lib));
    }
    components.push({ type: component.type, name: component.name, files });
  }
  return { components };
}
