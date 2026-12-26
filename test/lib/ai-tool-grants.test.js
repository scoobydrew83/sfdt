import { describe, it, expect } from 'vitest';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs-extra';
import { glob } from 'glob';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const GRANT_FORMS = [
  /allowedTools\s*:\s*\[[^\]]*\]/g,
  /--allowedTools['"]?\s*,?\s*['"][^'"]*['"]/g, // shell or argv: --allowedTools "Bash(git*)"
];
const FORBIDDEN = /Bash\(\s*(git|gh)\b/;

describe('AI tool grants', () => {
  it('never grants git or gh to a model, in JS or in the shipped shell scripts', async () => {
    const files = await glob(['src/**/*.js', 'bin/**/*.js', 'scripts/**/*.sh', 'host/src/**/*.js'], { cwd: ROOT });
    expect(files.length).toBeGreaterThan(50);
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
