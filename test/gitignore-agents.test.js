import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Is `file` ignored by the repository's .gitignore (whether or not it exists or is tracked)? */
function ignored(file) {
  const r = spawnSync('git', ['check-ignore', '--no-index', '-q', file], { cwd: ROOT, encoding: 'utf-8' });
  if (r.status !== 0 && r.status !== 1) throw new Error(`git check-ignore failed: ${r.stderr}`);
  return r.status === 0;
}

describe('.agents/ in .gitignore', () => {
  it.each(['gui/.agents/skills/a.md', 'vscode/.agents/x', 'sub/dir/.agents/skills/y', '.agents/skills/x', '.agents/other.json'])(
    'G04: %s stays ignored, as on develop',
    (file) => {
      expect(ignored(file)).toBe(true);
    },
  );

  it.each(['.agents/plugins/marketplace.json', '.agents/plugins/other.json'])(
    'G04: %s is tracked: the Codex plugin marketplace is the one exception',
    (file) => {
      expect(ignored(file)).toBe(false);
    },
  );
});
