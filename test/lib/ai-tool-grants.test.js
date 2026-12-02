import { describe, it, expect } from 'vitest';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs-extra';
import { glob } from 'glob';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// `git log` and `git diff` accept `--output=<file>`, and `--format=<string>` chooses the
// bytes written, so granting either to a model is granting it a file write. The text the
// model reads in these flows is commit history, which in a cloned repo is authored by
// whoever wrote the commits. Callers pre-gather the history with gatherGitLog() instead.
describe('AI tool grants', () => {
  it('never grants a git subcommand through allowedTools', async () => {
    const offenders = [];
    for (const rel of await glob('src/**/*.js', { cwd: ROOT })) {
      const text = await fs.readFile(path.join(ROOT, rel), 'utf-8');
      for (const match of text.matchAll(/allowedTools\s*:\s*\[[^\]]*\]/g)) {
        if (/Bash\(\s*git\b/.test(match[0])) {
          const line = text.slice(0, match.index).split('\n').length;
          offenders.push(`${rel}:${line} ${match[0]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
