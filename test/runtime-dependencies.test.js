import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { builtinModules } from 'module';
import { fileURLToPath } from 'url';
import { globSync } from 'glob';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const installed = Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies });

const importedPackages = globSync(['src/**/*.js', 'bin/*.js'], { cwd: ROOT }).flatMap((file) => {
  const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const specifiers = [...source.matchAll(/(?:^import\s|^export\s[^'";]*from\s|^\}\s*from\s|\bimport\()[^'";]*['"]([^'"./][^'"]*)['"]/gm)];
  return specifiers
    .map(([, name]) => name)
    .filter((name) => !name.startsWith('node:') && !builtinModules.includes(name))
    .map((name) => ({ file, name: name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/') }));
});

describe('packages the installed CLI imports', () => {
  it('finds the imports', () => {
    const names = new Set(importedPackages.map(({ name }) => name));
    for (const name of ['commander', 'execa', 'inquirer', '@sfdt/flow-core']) expect(names).toContain(name);
  });

  it('are all installed with the package, not only for development', () => {
    expect(importedPackages.filter(({ name }) => !installed.includes(name))).toEqual([]);
  });
});
