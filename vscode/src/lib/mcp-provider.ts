/**
 * The sfdt MCP server as VS Code's MCP server definition provider offers it
 * (`contributes.mcpServerDefinitionProviders` + `vscode.lm.registerMcpServerDefinitionProvider`).
 *
 * The server is `sfdt mcp start` over stdio. It is offered only for a project:
 * the Salesforce DX project the extension's commands work in (the first
 * workspace folder, or the project that folder is inside, found the way the CLI
 * finds it). It starts in that project and is pinned to it with
 * `SFDT_MCP_PROJECT_ROOTS`, so a tool call's `projectRoot` cannot name another
 * checkout (see docs/MCP.md, "Pinning which projects a server will serve").
 * No `vscode` import here, so it can be unit-tested.
 */

import * as path from 'node:path';
import { existsSync } from 'node:fs';
import { planSpawn, type SpawnDeps } from './spawn-command.js';

/** Must equal the id under `contributes.mcpServerDefinitionProviders` in package.json. */
export const MCP_PROVIDER_ID = 'sfdt.mcpServer';

export interface McpServerSpec {
  label: string;
  command: string;
  args: string[];
  /** The project the server serves; it starts there. */
  cwd: string;
  /** Pins the server to that project (read by `sfdt mcp start`, src/lib/mcp-server.js). */
  env: { SFDT_MCP_PROJECT_ROOTS: string };
}

/**
 * The Salesforce DX project a folder belongs to: the folder itself or the
 * nearest folder above it that holds `sfdx-project.json`, as the CLI walks up
 * from its working directory (`findProjectRoot` in src/lib/config.js). Null
 * when there is none: a project in a subfolder of `start` is not found, since
 * the extension's commands, run in `start`, would not find it either.
 */
export function findProjectRoot(start: string | undefined, deps: Pick<SpawnDeps, 'platform' | 'exists'>): string | null {
  if (!start) return null;
  const p = deps.platform === 'win32' ? path.win32 : path.posix;
  let current = p.resolve(start);
  const { root } = p.parse(current);
  while (current !== root) {
    if (deps.exists(p.join(current, 'sfdx-project.json'))) return current;
    current = p.dirname(current);
  }
  return null;
}

/**
 * The command VS Code runs for the sfdt MCP server, or null when there is no
 * project to serve (no folder open, or the project is not the workspace folder
 * nor above it) or its path cannot be one `SFDT_MCP_PROJECT_ROOTS` entry. On
 * Windows an npm `.cmd` shim becomes node plus the CLI entry point (planSpawn),
 * so no shell is involved; a batch file planSpawn could only run through
 * cmd.exe is handed to VS Code as is.
 */
export function mcpServerSpec(
  options: { cliPath?: string; workspaceRoot?: string },
  deps: Partial<SpawnDeps> = {},
): McpServerSpec | null {
  const platform = deps.platform ?? process.platform;
  const exists = deps.exists ?? ((f: string) => existsSync(f));
  const projectRoot = findProjectRoot(options.workspaceRoot, { platform, exists });
  if (!projectRoot) return null;
  // GUARD(test: vscode/test/mcp-provider.test.ts::G13: a project path that SFDT_MCP_PROJECT_ROOTS cannot hold as one entry gets): the server splits this variable at the path delimiter
  if (projectRoot.includes(platform === 'win32' ? path.win32.delimiter : path.posix.delimiter)) return null;
  const cli = options.cliPath || 'sfdt';
  const args = ['mcp', 'start'];
  const plan = planSpawn(cli, args, deps);
  const direct = !plan.windowsVerbatimArguments;
  return {
    label: 'sfdt',
    command: direct ? plan.command : cli,
    args: direct ? plan.args : args,
    cwd: projectRoot,
    env: { SFDT_MCP_PROJECT_ROOTS: projectRoot },
  };
}
