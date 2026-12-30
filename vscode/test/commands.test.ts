import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  COMMAND_GROUPS,
  COMMAND_CATALOG,
  flattenCommands,
  findCommand,
  docsUrlFor,
  type CommandEntry,
} from '../src/lib/commands.js';

function allEntries(): CommandEntry[] {
  const out: CommandEntry[] = [];
  const walk = (e: CommandEntry) => {
    out.push(e);
    (e.children ?? []).forEach(walk);
  };
  COMMAND_GROUPS.forEach((g) => g.entries.forEach(walk));
  return out;
}

describe('COMMAND_GROUPS', () => {
  it('exposes the six top-level groups', () => {
    expect(COMMAND_GROUPS.map((g) => g.id)).toEqual([
      'deploy-release',
      'org-health',
      'quality',
      'documentation',
      'data-scratch',
      'project-tools',
    ]);
  });

  it('V21: offers no plugin command', () => {
    expect(allEntries().filter((e) => e.args?.[0] === 'plugin')).toEqual([]);
  });

  it('every group has a docsUrl on sfdt.dev and an icon', () => {
    for (const g of COMMAND_GROUPS) {
      expect(g.docsUrl).toMatch(/^https:\/\/sfdt\.dev\//);
      expect(g.icon).toBeTruthy();
    }
  });

  it('has unique ids across all entries and children', () => {
    const ids = allEntries().map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every runnable leaf has either args or a non-terminal action', () => {
    for (const leaf of flattenCommands()) {
      const runnable = (leaf.args && leaf.args.length > 0) || Boolean(leaf.action);
      expect(runnable, `${leaf.id} must be runnable`).toBe(true);
    }
  });

  it('surfaces the full CLI breadth (>= 80 runnable leaves)', () => {
    expect(flattenCommands().length).toBeGreaterThanOrEqual(80);
  });

  it('covers the ci init provider/type matrix', () => {
    for (const provider of ['github', 'gitlab', 'azure', 'bitbucket']) {
      for (const type of ['monitor', 'deploy', 'release', 'scratch', 'archive', 'backup']) {
        expect(findCommand(`ci-init-${provider}-${type}`)?.args).toEqual([
          'ci', 'init', '--provider', provider, '--type', type,
        ]);
      }
    }
  });

  it('G11: offers the agent test gate pipeline for every provider, asking for the agent and test', () => {
    for (const provider of ['github', 'gitlab', 'azure', 'bitbucket']) {
      const entry = findCommand(`ci-init-${provider}-agent-test`);
      expect(entry?.args).toEqual(['ci', 'init', '--provider', provider, '--type', 'agent-test']);
      expect(entry?.argsIncomplete).toBe(true);
    }
  });

  it('surfaces the LWC test runner without an org flag', () => {
    const lwc = findCommand('test-lwc');
    expect(lwc?.args).toEqual(['test', '--lwc']);
    expect(lwc?.noOrg).toBe(true);
  });

  it('covers the feature-flags family', () => {
    expect(findCommand('feature-flags-list')?.args).toEqual(['feature-flags', 'list']);
    expect(findCommand('feature-flags-clear')?.args).toEqual(['feature-flags', 'clear']);
    expect(findCommand('feature-flags-disable')?.argsIncomplete).toBe(true);
    expect(findCommand('feature-flags-enable')?.argsIncomplete).toBe(true);
  });

  it('covers config get/set as incomplete-args terminal commands', () => {
    expect(findCommand('config-get')?.args).toEqual(['config', 'get']);
    expect(findCommand('config-get')?.argsIncomplete).toBe(true);
    expect(findCommand('config-set')?.args).toEqual(['config', 'set']);
    expect(findCommand('config-set')?.argsIncomplete).toBe(true);
  });

  it('covers the generic notify, pr-description, and ai prompt entries', () => {
    expect(findCommand('notify')?.args).toEqual(['notify']);
    expect(findCommand('notify')?.argsIncomplete).toBe(true);
    expect(findCommand('pr-description')?.args).toEqual(['pr-description']);
    expect(findCommand('ai-prompt')?.args).toEqual(['ai', 'prompt']);
    expect(findCommand('ai-prompt')?.argsIncomplete).toBe(true);
  });

  it('every incomplete-args entry still carries a runnable prefix', () => {
    for (const leaf of flattenCommands()) {
      if (leaf.argsIncomplete) {
        expect(leaf.args && leaf.args.length > 0, `${leaf.id} needs an args prefix`).toBe(true);
      }
    }
  });

  it('marks commands whose CLI takes no --org flag as noOrg', () => {
    for (const id of ['doctor', 'init', 'feature-flags-list', 'feature-flags-clear']) {
      expect(findCommand(id)?.noOrg, `${id} should be noOrg`).toBe(true);
    }
    for (const id of ['audit', 'monitor-limits', 'deploy', 'notify-monitor', 'ci-init-github-monitor']) {
      expect(findCommand(id)?.noOrg, `${id} should keep --org injection`).toBeUndefined();
    }
  });

  it('marks org/repo-mutating commands destructive', () => {
    for (const id of ['deploy', 'rollback', 'backup', 'data-delete', 'scratch-delete']) {
      expect(findCommand(id)?.destructive, `${id} should be destructive`).toBe(true);
    }
  });

  it('flags snapshot-backed commands so the views refresh', () => {
    expect(findCommand('audit')?.refreshes).toBe('audit');
    expect(findCommand('monitor-limits')?.refreshes).toBe('monitor');
    expect(findCommand('scan')?.refreshes).toBe('scan');
    expect(findCommand('drift')?.refreshes).toBe('drift');
  });

  it('V18: offers removal of a native messaging host left by an older sfdt, not its installation', () => {
    expect(findCommand('extension-install-host')).toBeUndefined();
    expect(findCommand('extension-uninstall-host')?.noOrg).toBe(true);
    expect(findCommand('extension-status')?.args).toEqual(['extension', 'status']);
    expect(findCommand('doctor-extension')?.detail).not.toMatch(/native/i);
    for (const id of ['extension-status', 'extension-uninstall-host']) {
      expect(findCommand(id)?.detail).toMatch(/native messaging host of an older sfdt/);
    }
    const group = COMMAND_GROUPS.flatMap((g) => g.entries).find((c) => c.id === 'extension');
    expect(JSON.stringify(group)).not.toMatch(/deprecated|future release/);
  });

  it('exposes the newly-added CLI commands', () => {
    expect(findCommand('agent-test')?.args).toEqual(['agent-test', '--spec']);
    expect(findCommand('agent-test')?.argsIncomplete).toBe(true);
    expect(findCommand('monitor-schedule')?.args).toEqual(['monitor', 'schedule']);
    expect(findCommand('extension-uninstall-host')?.args).toEqual(['extension', 'uninstall-host']);
    expect(findCommand('skills-pack')?.args).toEqual(['skills', 'export', '--target', 'pack']);
    expect(findCommand('skills-pack')?.noOrg).toBe(true);
  });
});

describe('findCommand', () => {
  it('finds top-level and nested entries', () => {
    expect(findCommand('deploy')?.args).toEqual(['deploy']);
    expect(findCommand('audit-mfa')?.args).toEqual(['audit', 'mfa']);
    expect(findCommand('scratch-pool-fill')?.args).toEqual(['scratch', 'pool', 'fill']);
  });
  it('returns undefined for unknown ids', () => {
    expect(findCommand('nope')).toBeUndefined();
  });
});

describe('docsUrlFor', () => {
  it('inherits the group docs url when the entry has none', () => {
    expect(docsUrlFor('audit')).toBe('https://sfdt.dev/cli/commands/org-health');
  });
  it('uses an entry-specific docs url when present', () => {
    expect(docsUrlFor('dashboard')).toBe('https://sfdt.dev/cli/dashboard');
  });
});

describe('COMMAND_CATALOG (flattened)', () => {
  it('equals flattenCommands output', () => {
    expect(COMMAND_CATALOG).toEqual(flattenCommands());
  });
});

describe('doctor entries', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    contributes: { commands: Array<{ command: string; title: string }> };
  };
  const title = (command: string) => pkg.contributes.commands.find((c) => c.command === command)?.title;

  it('U186: the Doctor entry runs the environment checks (doctor --core) and is not labelled bridge-only', () => {
    const doctor = findCommand('doctor');
    expect(doctor?.args).toEqual(['doctor', '--core']);
    expect(doctor?.detail).not.toMatch(/bridge|sfdt ui/i);
    expect(title('sfdt.doctor')).toBe('SFDT: Run Doctor');
  });

  it('U186: the extension-stack checks are a separate entry that says it expects sfdt ui', () => {
    const ext = findCommand('doctor-extension');
    expect(ext?.args).toEqual(['doctor', '--extension']);
    expect(ext?.noOrg).toBe(true);
    expect(ext?.detail).toMatch(/sfdt ui/);
    expect(title('sfdt.doctor-extension')).toMatch(/bridge/i);
  });
});

describe('backup entry', () => {
  it('U115: the backup entry does not promise a full backup: it names what the org lists', () => {
    const backup = findCommand('backup');
    expect(backup?.args).toEqual(['monitor', 'backup']);
    expect(backup?.detail).not.toMatch(/\b(full|complete|entire|whole|all)\b/i);
    expect(backup?.detail).toMatch(/metadata the org lists/);
  });
});
