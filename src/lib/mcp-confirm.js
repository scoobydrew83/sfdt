import { isProductionOrg } from './org-facts.js';
import { findChange } from './ledger.js';
import { showControlChars } from './control-chars.js';
import { TOOL_POLICY } from './mcp-toolsets.js';

/**
 * The confirmation of a write to an org, on top of `confirmExecution`.
 *
 * `confirmExecution` is an argument, so the model sets it. For an org that sfdt
 * cannot confirm to be a sandbox a person has to agree:
 *
 * - The client can ask (it declared form elicitation): the server asks through
 *   it, and only the person's answer counts. No argument replaces it.
 * - It cannot: the call must repeat the org alias in `confirmOrg`. That stops a
 *   call aimed at the wrong org by mistake. It does NOT prove that a person
 *   agreed: the model can write that argument too (docs/MCP.md says so).
 *
 * Whether the org may be production is asked in one place, isProductionOrg()
 * in org-facts.js, which answers yes when it cannot tell.
 */

/** A person needs time to read; a client may still give up on the call earlier. */
const ASK_TIMEOUT_MS = 10 * 60 * 1000;
const SHOWN_ARGS_MAX = 1500;

/**
 * The org a call writes to, or null when it writes to none (a tool that only
 * reads, a write to the repository, a dry run).
 *
 * @returns {Promise<{ alias: string, args: object }|null>} `args` names the org
 *   explicitly, so the org that is confirmed is the org that is used
 * @throws when the call writes to an org and nobody can say which one
 */
export async function orgWriteTarget(name, args, { config, logDir }) {
  const meta = TOOL_POLICY[name];
  if (!meta?.orgArg) return null;
  if (meta.dryRun && args.dryRun) return null;
  if (meta.onlyWith && !args[meta.onlyWith]) return null;

  if (meta.orgArg === 'ledger') {
    const change = await findChange(logDir, args.id);
    if (!change) throw new Error(`No recorded change with id "${args.id}". Nothing was run.`);
    if (!change.org) throw new Error('This change does not record its org, so it cannot be confirmed. Undo it with `sfdt ledger undo` in a terminal. Nothing was run.');
    return { alias: change.org, args };
  }
  const alias = args[meta.orgArg] ?? config.defaultOrg;
  if (typeof alias !== 'string' || !alias.trim()) {
    throw new Error(`No org to write to: pass ${meta.orgArg}, or set defaultOrg in .sfdt/config.json. Nothing was run.`);
  }
  return { alias, args: { ...args, [meta.orgArg]: alias } };
}

/** Stop a call the client gave up on: nobody would see what it did. */
export function assertNotCancelled(signal) {
  if (signal?.aborted) throw new Error('The client cancelled this request or stopped waiting for it. Nothing was run.');
}

/** The arguments as the person sees them, each value on one line and not endless. */
function shownArguments(args) {
  const { confirmExecution: _ack, confirmOrg: _org, ...rest } = args;
  const text = showControlChars(JSON.stringify(rest));
  return text.length <= SHOWN_ARGS_MAX
    ? text
    : `${text.slice(0, SHOWN_ARGS_MAX)} … (${text.length - SHOWN_ARGS_MAX} more characters are not shown)`;
}

/** Why the call needs a person: the org said so, or it could not be asked (`unknown` says why). */
const reason = (org, unknown) =>
  unknown ? showControlChars(unknown) : `${org} says it is not a sandbox, so it is treated as production.`;

/**
 * Let a person agree to a write, when the org may be production.
 *
 * @param {object} server the MCP SDK server
 * @param {{ name: string, alias: string, args: object, projectRoot: string, signal?: AbortSignal }} call
 *   `signal`: aborted when the client no longer waits for the call; an answer
 *   that comes later does not count
 * @returns {Promise<boolean>} true when it was needed and given, false when the
 *   org is confirmed to be a sandbox
 * @throws when it was not given; nothing has run then
 */
export async function confirmOrgWrite(server, { name, alias, args, projectRoot, signal }) {
  assertNotCancelled(signal);
  // GUARD(test: test/lib/mcp-hardening.test.js::asks the person through the client, naming the org, and runs nothing before the): a remembered org kind could let a change reach production unasked
  let unknown = null;
  if (!(await isProductionOrg(alias, { fresh: true, onUnknown: (text) => { unknown = text; } }))) return false;
  const org = JSON.stringify(showControlChars(alias));
  const why = reason(org, unknown);

  if (!server.getClientCapabilities?.()?.elicitation?.form) {
    if (args.confirmOrg === alias) return true;
    throw new Error(
      `${why} This client cannot ask a person, so ask them yourself: name the org and what ${name} will do. ` +
        `When they agree, repeat the call with confirmOrg: ${org}. Nothing was run.`,
    );
  }

  assertNotCancelled(signal);
  let answer;
  try {
    answer = await server.elicitInput({
      mode: 'form',
      message:
        `The assistant wants to run ${name} on the org ${org}. This changes the org.\n${why}\n` +
        `Project: ${showControlChars(projectRoot)}\n` +
        `Arguments, as the assistant wrote them: ${shownArguments(args)}\n` +
        (typeof args.apexCode === 'string' ? `The inline Apex code is ${args.apexCode.length} characters long.\n` : '') +
        'Type the org alias to go ahead.',
      requestedSchema: {
        type: 'object',
        properties: { org: { type: 'string', title: 'Org alias', description: `Type ${org} without the quotes` } },
        required: ['org'],
      },
    }, { timeout: ASK_TIMEOUT_MS, signal });
  } catch (err) {
    assertNotCancelled(signal);
    throw new Error(`The person could not be asked about ${name} on the org ${org}: ${err.message}. Nothing was run.`, { cause: err });
  }
  assertNotCancelled(signal);
  if (answer?.action !== 'accept') {
    throw new Error(`The person did not agree to ${name} on the org ${org}. Do not retry without being asked to. Nothing was run.`);
  }
  if (String(answer.content?.org ?? '').trim() !== alias) {
    throw new Error(`The person's answer does not name the org ${org}. Nothing was run.`);
  }
  return true;
}
