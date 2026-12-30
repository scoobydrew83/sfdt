import path from 'path';
import fs from 'fs-extra';
import { glob } from 'glob';
import { readFileContained } from './safe-path.js';

export const DEPLOY_LOG_PATTERNS = ['deploy*.log', 'deploy*.txt', 'deploy*.json', 'deploy-results/*.json'];

const NOT_A_LOG = new Set(['deploy-history.json', 'deploy-summary-latest.json']);

export async function findLatestDeployLog(logDir) {
  const found = await glob(DEPLOY_LOG_PATTERNS, { cwd: logDir, absolute: true, nodir: true });
  const candidates = found.filter((p) => {
    const rel = path.relative(logDir, p).split(path.sep);
    const name = rel.at(-1);
    if (NOT_A_LOG.has(name)) return false;
    if (rel.length === 2) return rel[0] === 'deploy-results' && name.endsWith('.json');
    return rel.length === 1 && name.startsWith('deploy');
  });
  if (!candidates.length) return null;
  const statted = await Promise.all(candidates.map(async (p) => ({ path: p, mtime: (await fs.stat(p)).mtimeMs })));
  statted.sort((a, b) => b.mtime - a.mtime);
  for (const { path: file } of statted) {
    const kind = path.basename(path.dirname(file)) === 'deploy-results' ? 'deploy-history' : 'deploy-log';
    if (kind === 'deploy-history' && (await hasNoOutput(logDir, file))) continue;
    return { path: file, kind };
  }
  return null;
}

async function hasNoOutput(logDir, file) {
  try {
    return !(await readLogFile(logDir, file)).trim();
  } catch {
    return false;
  }
}

export async function readLogFile(root, file) {
  const content = await readFileContained(root, file, { label: 'log' });
  if (!content.trimStart().startsWith('{')) return content;
  try {
    const parsed = JSON.parse(content);
    if (parsed?.schemaVersion === 'raw-1' && typeof parsed.rawOutput === 'string') return parsed.rawOutput;
  } catch {
  }
  return content;
}
