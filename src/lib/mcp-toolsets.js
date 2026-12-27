import { COMMAND_POLICY, MCP_INTERNAL_TOOLS } from './command-policy.js';

/**
 * What command-policy.js says about each MCP tool, by tool name: `mutating`,
 * `destructive`, `orgArg`, …, and `toolset`, the docs category of its command.
 * The tools of the server itself (MCP_INTERNAL_TOOLS) are not in it: they only
 * read and belong to every toolset.
 */
export const TOOL_POLICY = Object.freeze(Object.fromEntries(
  Object.values(COMMAND_POLICY).flatMap((p) =>
    Object.entries(p.mcpTools ?? {}).map(([name, meta]) => [name, { ...meta, toolset: p.docsCategory }])),
));

/** The toolsets, the same groups as the `sfdt-toolset-*` agent skills. */
export const TOOLSETS = Object.freeze([...new Set(Object.values(TOOL_POLICY).map((m) => m.toolset))].sort());

/**
 * What a call that writes project files is refused for on a read-only server:
 * the tool itself, or the arguments that make it write (`writesFiles` in
 * command-policy.js). Null for a call that writes none.
 */
function fileWrite(name, args) {
  const { writesFiles } = TOOL_POLICY[name] ?? {};
  if (writesFiles === true) return `"${name}" writes files into the project`;
  const arg = Object.keys(writesFiles ?? {}).find((key) => args[key] === writesFiles[key]);
  return arg ? `"${name}" with ${arg}: ${JSON.stringify(writesFiles[arg])} writes files into the project` : null;
}

/**
 * The MCP annotations of a tool. "Read-only" means that it changes no org, no
 * commit and no file of the project; the logs and caches of sfdt itself do not
 * count. A tool that writes with some arguments only is not read-only, unless the
 * server does not offer those (`readOnly`). A tool that writes counts as
 * destructive unless the policy says it only adds.
 */
export function toolAnnotations(name, { readOnly = false } = {}) {
  const { mutating = false, destructive = true, writesFiles } = TOOL_POLICY[name] ?? {};
  const writes = mutating || writesFiles === true || (!!writesFiles && !readOnly);
  return { readOnlyHint: !writes, destructiveHint: writes && destructive };
}

/** A tool as a read-only server offers it: without the arguments that write files. */
function withoutFileWrites(tool) {
  const { writesFiles } = TOOL_POLICY[tool.name] ?? {};
  if (!writesFiles || writesFiles === true) return tool;
  const properties = {};
  for (const [key, schema] of Object.entries(tool.inputSchema.properties)) {
    if (!(key in writesFiles)) properties[key] = schema;
    else if (schema.enum) properties[key] = { ...schema, enum: schema.enum.filter((v) => v !== writesFiles[key]) };
  }
  return {
    ...tool,
    inputSchema: { ...tool.inputSchema, properties },
    annotations: toolAnnotations(tool.name, { readOnly: true }),
    ...(tool.examples && { examples: tool.examples.filter((e) => !fileWrite(tool.name, e.input)) }),
  };
}

function readBoolean(name, raw) {
  if (raw === undefined) return false;
  const value = raw.trim().toLowerCase();
  if (['true', '1', 'yes'].includes(value)) return true;
  if (['false', '0', 'no'].includes(value)) return false;
  // GUARD(test: test/lib/mcp-hardening.test.js::U154: an unknown toolset or read-only value stops the start and names the): a mistyped read-only value must not start a server that can write
  throw new Error(`${name}="${raw}" is not recognised. Use true or false.`);
}

/**
 * The tools a server offers.
 *
 * @param {{ toolsets?: string, readOnly?: boolean }} [options] from the command
 *   line; SFDT_MCP_TOOLSETS applies when `toolsets` is not given, and
 *   SFDT_MCP_READ_ONLY turns read-only on whatever the option says
 * @returns {{ toolsets: string[]|null, readOnly: boolean, refusal: (name: string, args?: object) => string|null, offered: (tools: object[]) => object[] }}
 *   `refusal` gives the reason a tool, or a call with `args`, is not offered, or
 *   null when it is; `offered` the tools as this server lists them
 * @throws for a toolset or a value nobody knows, and for one that is given but empty
 */
export function resolveToolSelection({ toolsets, readOnly } = {}, env = process.env) {
  const wanted = toolsets ?? env.SFDT_MCP_TOOLSETS;
  const asked = String(wanted ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (wanted !== undefined && !asked.length) {
    // GUARD(test: test/lib/mcp-hardening.test.js::U154: a toolset list that is given but empty stops the start, on the command): an empty shell variable must not start a server with every tool
    const from = toolsets === undefined ? 'SFDT_MCP_TOOLSETS is set' : '--toolsets is given';
    throw new Error(`${from} but names no toolset. Choose from: all, ${TOOLSETS.join(', ')}.`);
  }
  const unknown = asked.filter((t) => t !== 'all' && !TOOLSETS.includes(t));
  if (unknown.length) {
    throw new Error(`Unknown MCP toolset: ${unknown.join(', ')}. Choose from: all, ${TOOLSETS.join(', ')}.`);
  }
  const chosen = !asked.length || asked.includes('all') ? null : asked;
  const noWrites = readBoolean('SFDT_MCP_READ_ONLY', env.SFDT_MCP_READ_ONLY) || readOnly === true;

  return {
    toolsets: chosen,
    readOnly: noWrites,
    offered(tools) {
      const offered = tools.filter((t) => !this.refusal(t.name));
      return noWrites ? offered.map(withoutFileWrites) : offered;
    },
    refusal(name, args = {}) {
      if (MCP_INTERNAL_TOOLS.includes(name)) return null;
      const meta = TOOL_POLICY[name];
      if (!meta) return null;
      const write = meta.mutating ? `"${name}" changes an org or the project` : fileWrite(name, args);
      if (noWrites && write) return `${write}, and this server was started read-only. Nothing was run.`;
      if (chosen && !chosen.includes(meta.toolset)) {
        return `"${name}" belongs to the toolset "${meta.toolset}", and this server was started with the toolsets ${chosen.join(', ')}. Nothing was run.`;
      }
      return null;
    },
  };
}
