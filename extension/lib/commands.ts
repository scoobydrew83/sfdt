import { salesforceHostFromUrl } from './sf-tab.js';

/** The three declared commands. Mirrors the `commands` block in wxt.config.ts. */
export const COMMAND_IDS = ['open-workspace', 'open-palette', 'toggle-inspector'] as const;
export type CommandId = (typeof COMMAND_IDS)[number];

/** Minimal shape of the active tab the router needs. */
export interface CommandTab {
  id?: number;
  url?: string;
}

export type CommandPlan =
  | { kind: 'open-workspace'; org: string }
  | { kind: 'message-tab'; tabId: number; message: { action: string } }
  | { kind: 'noop' };

/**
 * Decide what a command should do given the active tab. Pure and total —
 * every command id maps to a plan, and anything unroutable degrades to noop.
 */
export function planCommand(command: string, tab: CommandTab | undefined): CommandPlan {
  switch (command) {
    case 'open-workspace': {
      // GUARD(test: extension/test/commands.test.ts::open-workspace on a non-Salesforce tab): a tab that is no Salesforce page has no org
      const org = salesforceHostFromUrl(tab?.url) ?? '';
      return { kind: 'open-workspace', org };
    }
    case 'open-palette': {
      if (typeof tab?.id !== 'number') return { kind: 'noop' };
      return { kind: 'message-tab', tabId: tab.id, message: { action: 'openPalette' } };
    }
    case 'toggle-inspector': {
      if (typeof tab?.id !== 'number') return { kind: 'noop' };
      return { kind: 'message-tab', tabId: tab.id, message: { action: 'toggleInspector' } };
    }
    default:
      return { kind: 'noop' };
  }
}
