/**
 * The check of the arguments of an MCP tool call against the declared schema.
 *
 * The MCP SDK hands `arguments` over as the client sent them: it does not look
 * at a tool's `inputSchema`. The handlers put them on a command line, where a
 * "check" named `--notify` is an option and the string "false" is a yes. So every
 * call passes here first, for every tool, and gets as far as its handler only
 * with values the schema allows.
 *
 * On top of the schema, no string may begin with a dash: every one of them ends
 * up where the CLI expects a name. The exceptions are listed below.
 */

/** Text that no command line parses as an option: free text and inline code. */
const FREE_TEXT = new Set(['sfdt_packages_note.notes', 'sfdt_apex_run.apexCode']);

/** Values with a dash that are codes of the command itself: Salesforce's "new only" and "all". */
const CODES = { 'sfdt_events_tail.replay': ['-1', '-2'] };

/** Texts that hold a number, and may come as one. */
const NUMBER_AS_TEXT = new Set(['sfdt_pr_comment.pr']);

/**
 * Arguments a tool that writes still takes although its schema does not name
 * them. `production` was one once and has no effect; the handler of sfdt_deploy
 * refuses dryRun and names the tool to use.
 */
const TOLERATED = new Set(['projectRoot', 'confirmExecution', 'confirmOrg', 'production', 'sfdt_deploy.dryRun']);

/** Where the other half of a tool went that was split in two. */
const MOVED = {
  'sfdt_apex_trace.action': ' Use sfdt_apex_trace_list to list trace flags.',
  'sfdt_scratch_pool.action': ' Use sfdt_scratch_pool_status to look at the pool.',
};

const STARTS_WITH_DASH = /^\s*-/;
const KEY = /^[A-Za-z][\w.:]*$/;
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => ['string', 'boolean'].includes(typeof v) || Number.isFinite(v);

/** What is wrong with a value, or null. Never quotes the value: messages are logged. */
function problem(value, schema, freeText) {
  switch (schema.type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false, not a text or a number';
    case 'number':
    case 'integer': {
      if (!Number.isFinite(value)) return 'must be a number';
      if (schema.type === 'integer' && !Number.isInteger(value)) return 'must be a whole number';
      const minimum = schema.minimum ?? 0;
      return value < minimum ? `must be ${minimum} or more` : null;
    }
    case 'array': {
      if (!Array.isArray(value)) return 'must be a list';
      const bad = value.map((item) => problem(item, schema.items ?? { type: 'string' }, freeText)).find(Boolean);
      return bad ? `holds a value that ${bad}` : null;
    }
    case 'object':
      if (!isPlainObject(value)) return 'must be an object of names and values';
      if (!Object.keys(value).every((k) => KEY.test(k))) return 'has a name that is not an API name';
      return Object.values(value).every(isScalar)
        ? null
        : 'may only hold texts, numbers and booleans (an empty text clears a field)';
    default:
      if (typeof value !== 'string') return 'must be a text';
      if (schema.enum && !schema.enum.includes(value)) return `must be one of: ${schema.enum.join(', ')}`;
      if (!freeText && STARTS_WITH_DASH.test(value)) return 'must not begin with "-"';
      return schema.pattern && !new RegExp(schema.pattern).test(value) ? `does not match ${schema.pattern}` : null;
  }
}

/**
 * @param {{ name: string, inputSchema: object }} tool as declared
 * @param {object} [args] as the client sent them
 * @param {{ writes?: boolean }} [options] `writes`: also refuse an argument the
 *   tool does not have. It may be the one that was to hold the call back
 *   (`dryRun`), so it is not dropped in silence. A tool that reads ignores it.
 * @returns {object} the arguments that were given; null counts as not given
 * @throws naming the argument, never its value. Nothing has run then
 */
export function checkToolArguments({ name, inputSchema }, args, { writes = false } = {}) {
  if (args !== undefined && args !== null && !isPlainObject(args)) {
    throw new Error('The arguments must be an object. Nothing was run.');
  }
  const { properties = {}, required = [] } = inputSchema;
  const given = Object.fromEntries(Object.entries(args ?? {}).filter(([, v]) => v !== null && v !== undefined));

  for (const [key, value] of Object.entries(given)) {
    const id = `${name}.${key}`;
    if (!Object.hasOwn(properties, key)) {
      if (!writes || value === false || TOLERATED.has(key) || TOLERATED.has(id)) continue;
      throw new Error(`${name} has no argument "${key.replace(/[^\w.-]/g, '_').slice(0, 60)}". Nothing was run.`);
    }
    if (key === 'projectRoot') continue;
    if (CODES[id]?.includes(value)) continue;
    if (NUMBER_AS_TEXT.has(id) && Number.isSafeInteger(value) && value > 0) continue;
    const wrong = problem(value, properties[key], FREE_TEXT.has(id));
    if (wrong) throw new Error(`Argument "${key}" of ${name} ${wrong}.${MOVED[id] ?? ''} Nothing was run.`);
  }

  // GUARD(test: test/lib/mcp-hardening.test.js::U156: sfdt_deploy with dryRun: true runs nothing and names sfdt_validate): the missing confirmation must be explained before missing arguments are
  if (!required.includes('confirmExecution') || given.confirmExecution === true) {
    const missing = required.filter((key) => given[key] === undefined || given[key] === '');
    if (missing.length) throw new Error(`${name} needs ${missing.map((m) => `"${m}"`).join(' and ')}. Nothing was run.`);
  }
  return given;
}
