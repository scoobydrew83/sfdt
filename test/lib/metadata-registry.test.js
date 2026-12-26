import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSourceResolver, resolveSourcePath } from '../../src/lib/metadata-registry.js';

const SRC = 'force-app/main/default';

describe('a bot version whose bot has no file in the list', () => {
  const version = `${SRC}/bots/Astro/v1.botVersion-meta.xml`;

  it('U011: is named after the folder of its bot, not after the whole path', () => {
    expect(createSourceResolver([version]).resolve(version).member).toBe('Astro.v1');
    expect(resolveSourcePath(version).member).toBe('Astro.v1');
  });

  it('U011: is named after its own folder when that folder is nested deeper', () => {
    expect(resolveSourcePath(`${SRC}/bots/sub/Astro/v1.botVersion-meta.xml`).member).toBe('Astro.v1');
  });
});

describe('the end of a path that names a component', () => {
  it('U011: keeps the folder of a report', () => {
    const file = `${SRC}/reports/Sales/Pipeline.report-meta.xml`;
    expect(createSourceResolver([file]).resolve(file).tail).toBe('Sales/Pipeline.report-meta.xml');
  });
});

describe('a resolver that is given the content of a file', () => {
  it('still resolves a file deep inside a folder component', () => {
    const labels = `${SRC}/labels/CustomLabels.labels-meta.xml`;
    const script = `${SRC}/staticresources/charts/js/a/chart.js`;
    const files = [labels, `${SRC}/staticresources/charts.resource-meta.xml`, script];
    const contents = { [labels]: '<CustomLabels><labels><fullName>A</fullName></labels></CustomLabels>' };
    expect(createSourceResolver(files, { contents }).resolve(script)).toMatchObject({ type: 'StaticResource', member: 'charts' });
  });
});

describe('a resolver over a list of paths', () => {
  const cwd = process.cwd();
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-registry-'));
    fs.writeFileSync(path.join(dir, '.forceignore'), '**/classes/**\n');
    process.chdir(dir);
  });
  afterEach(() => {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('leaves the .forceignore of the current folder to its caller', () => {
    const files = [`${SRC}/classes/A.cls`, `${SRC}/classes/A.cls-meta.xml`];
    expect(createSourceResolver(files).resolve(files[0])).toMatchObject({ type: 'ApexClass', member: 'A' });
  });
});
