import { describe, it, expect } from 'vitest';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs-extra';
import { glob } from 'glob';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// `git log` and `git diff` accept `--output=<file>`, and `--format=<string>` chooses the
// bytes written, so granting either to a model is granting it a file write; `git -c alias…`
// is command execution and `gh gist create <file>` publishes a local file. The text the
// model reads in these flows is commit history, which in a cloned repo is authored by
// whoever wrote the commits. Callers gather the history themselves (gatherGitLog, or the
// shell script's own `git log`) and run git and gh themselves.
//
// ponytail: matches literal grants only — an `allowedTools: [...]` array literal and a
// quoted `--allowedTools "..."` string. A list built from a variable, spread or concat is
// not seen; if one appears, resolve it here rather than widening the regexes.
const GRANT_FORMS = [
  /allowedTools\s*:\s*\[[^\]]*\]/g, // JS: allowedTools: ['Bash(git log:*)', 'Read']
  /--allowedTools['"]?\s*,?\s*['"][^'"]*['"]/g, // shell or argv: --allowedTools "Bash(git*)"
];
const FORBIDDEN = /Bash\(\s*(git|gh)\b/;

describe('AI tool grants', () => {
  it('never grants git or gh to a model, in JS or in the shipped shell scripts', async () => {
    const files = await glob(['src/**/*.js', 'bin/**/*.js', 'scripts/**/*.sh', 'host/src/**/*.js'], { cwd: ROOT });
    expect(files.length).toBeGreaterThan(50); // the scan must not silently match nothing
    const offenders = [];
    for (const rel of files) {
      const text = await fs.readFile(path.join(ROOT, rel), 'utf-8');
      for (const form of GRANT_FORMS) {
        for (const match of text.matchAll(form)) {
          if (FORBIDDEN.test(match[0])) {
            const line = text.slice(0, match.index).split('\n').length;
            offenders.push(`${rel}:${line} ${match[0]}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
