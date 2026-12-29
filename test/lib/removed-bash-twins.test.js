import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const THIS_FILE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(THIS_FILE), '..', '..');
const HISTORY = ['CHANGELOG.md', 'docs/adr/', 'docs/analysis/', '.harness/', 'FEATURES.json'];

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  .split('\0')
  .filter((file) => file && fs.statSync(path.join(ROOT, file), { throwIfNoEntry: false })?.isFile());
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const searched = tracked.filter((file) => path.join(ROOT, file) !== THIS_FILE && !HISTORY.some((start) => file.startsWith(start)));
const filesThatName = (pattern) => searched.filter((file) => pattern.test(read(file)));

describe('the bash scripts that the JavaScript engine replaced', () => {
  it('V02: the bash mapper and git helpers are gone and nothing names them', () => {
    for (const file of ['scripts/lib/metadata-parser.sh', 'scripts/lib/git-utils.sh']) {
      expect(fs.existsSync(path.join(ROOT, file)), file).toBe(false);
    }
    expect(filesThatName(/metadata-parser|git-utils\.sh/)).toEqual([]);
  });

  it('V06: the bash release manifest writer is gone and nothing names it', () => {
    expect(fs.existsSync(path.join(ROOT, 'scripts/core/generate-release-manifest.sh'))).toBe(false);
    expect(filesThatName(/generate-release-manifest/)).toEqual([]);
  });

  it('V06: nothing sets or documents the variables that only the release manifest writer read', () => {
    expect(filesThatName(/SFDT_(PACKAGE_TARGET|PACKAGE_DIRS|RELEASE_NAME)\b/)).toEqual([]);
  });

  it('every shipped shell script parses, and every file it sources is there', () => {
    const scripts = tracked.filter((file) => file === 'install.sh' || (file.startsWith('scripts/') && file.endsWith('.sh')));
    expect(scripts).toContain('scripts/ops/preflight.sh');
    const sourced = [];
    for (const file of scripts) {
      const parsed = spawnSync('bash', ['-n', path.join(ROOT, file)], { encoding: 'utf8' });
      expect(parsed.status, `${file}: ${parsed.stderr}`).toBe(0);
      for (const [, target] of read(file).matchAll(/^\s*(?:source|\.)\s+"?([^"\s]+)"?/gm)) {
        const resolved = path.join(ROOT, path.dirname(file), target.replace(/^\$\{?SCRIPT_DIR\}?/, '.'));
        expect(fs.existsSync(resolved), `${file} sources ${target}`).toBe(true);
        sourced.push(path.relative(ROOT, resolved).split(path.sep).join('/'));
      }
    }
    expect(sourced).toContain('scripts/lib/changelog-utils.sh');
    expect(sourced).toContain('scripts/utils/shared.sh');
  });
});
