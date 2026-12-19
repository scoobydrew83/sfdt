// Which log `sfdt explain` reads when it is given none.
import path from 'path';
import fs from 'fs-extra';
import { glob } from 'glob';

/**
 * Deploy logs and deploy-history entries in the log directory:
 *   - `deploy*.log|txt|json` at its top: `deploy-latest.log` (written by the dashboard's deploy)
 *     and deploy output saved by hand, such as `sf project deploy report --json > logs/deploy.json`;
 *   - `deploy-results/*.json`: the deploy-history archive `sfdt deploy` writes for each deploy.
 * `deploy-history.json` is an index without any output, so it is never picked.
 */
export const DEPLOY_LOG_PATTERNS = ['deploy*.log', 'deploy*.txt', 'deploy*.json', 'deploy-results/*.json'];

const NOT_A_LOG = new Set(['deploy-history.json']);

/**
 * The newest deploy log or deploy-history entry in `logDir`, or null when there is none.
 * Logs of other kinds (tests, quality, notes) are never picked, however new.
 *
 * @param {string} logDir - absolute path
 * @returns {Promise<{path: string, kind: 'deploy-log'|'deploy-history'}|null>}
 */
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
  const latest = statted[0].path;
  const kind = path.basename(path.dirname(latest)) === 'deploy-results' ? 'deploy-history' : 'deploy-log';
  return { path: latest, kind };
}

/**
 * Read a log file. An sfdt archive (`{ schemaVersion: 'raw-1', rawOutput }`) is read as the
 * output it holds.
 */
export async function readLogFile(file) {
  const content = await fs.readFile(file, 'utf8');
  if (!content.trimStart().startsWith('{')) return content;
  try {
    const parsed = JSON.parse(content);
    if (parsed?.schemaVersion === 'raw-1' && typeof parsed.rawOutput === 'string') return parsed.rawOutput;
  } catch {
    // not JSON, or JSON of another kind: read as is
  }
  return content;
}
