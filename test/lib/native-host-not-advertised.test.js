import { describe, it, expect } from 'vitest';
import path from 'path';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { execa } from 'execa';
import { Command } from 'commander';
import { registerExtensionCommand } from '../../src/commands/extension.js';
import { registerDoctorCommand } from '../../src/commands/doctor.js';
import { DEPRECATION_NOTICES } from '../../src/lib/deprecations.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('the deprecated native messaging host is not advertised', () => {
  it('V18: the postinstall banner does not mention it', async () => {
    const { stdout } = await execa('node', [path.join(ROOT, 'scripts', 'postinstall.js')]);
    expect(stdout).toContain('installed successfully');
    expect(stdout).not.toMatch(/install-host|native/i);
  });

  it('V18: help calls install-host deprecated and does not offer the host as a feature', () => {
    const program = new Command();
    registerExtensionCommand(program);
    registerDoctorCommand(program);
    const extension = program.commands.find((c) => c.name() === 'extension');
    const install = extension.commands.find((c) => c.name() === 'install-host');
    expect(install.description()).toMatch(/^Deprecated:/);
    expect(program.commands.find((c) => c.name() === 'doctor').helpInformation()).not.toMatch(/native host/);
  });

  // Chrome gives an extension `connectNative` only with the `nativeMessaging`
  // permission, which the published build does not ask for.
  it('V18: every text about using an installed host says that only a custom build can', () => {
    const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
    expect(read('extension/wxt.config.ts')).not.toMatch(/['"]nativeMessaging['"]/);

    const unreleased = (rel) => read(rel).split(/^## \[/m)[1];
    const section = (rel, heading) => read(rel).split(heading)[1].split(/^#{2,3} /m)[0];
    const texts = {
      'CHANGELOG.md': unreleased('CHANGELOG.md'),
      'extension/CHANGELOG.md': unreleased('extension/CHANGELOG.md'),
      'extension/PRIVACY.md': read('extension/PRIVACY.md'),
      'extension/README.md': section('extension/README.md', '### Native messaging host (deprecated)'),
      'docs/USAGE.md': section('docs/USAGE.md', '**The native messaging host is deprecated**'),
      'docs/ARCHITECTURE.md': section('docs/ARCHITECTURE.md', '## 7. Bridge and native host'),
      'install-host notice': DEPRECATION_NOTICES.extensionInstallHost,
      'extension options page': read('extension/entrypoints/options/main.ts'),
    };
    for (const [name, text] of Object.entries(texts)) {
      const plain = text.replace(/\s+/g, ' ');
      expect(plain, name).toMatch(/custom build[^.]*`?nativeMessaging`?/);
      expect(plain, name).not.toMatch(/(installed host|installed earlier) keeps working/i);
    }
  });
});
