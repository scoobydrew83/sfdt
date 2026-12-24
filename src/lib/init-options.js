import { isNonInteractive } from './non-interactive.js';
import { listOrgs } from './org-list.js';

export const AI_PROVIDERS = ['claude', 'gemini', 'openai'];

const NAME_THE_FLAGS =
  'pass --org <alias> (the rest takes defaults), or --yes to take the target-org of the Salesforce CLI and defaults';

/**
 * Read the flags of `sfdt init`. `asks` is false when nobody can be asked (no
 * terminal) or nobody wants to be (--yes). Throws on a value the prompts would
 * refuse, and without a terminal when no flag says which org to use.
 */
export function resolveInitOptions(options) {
  const asks = !options.yes && !isNonInteractive();
  const given = {};
  if (options.org !== undefined) {
    if (!options.org.trim()) throw new Error('--org needs an org alias');
    given.defaultOrg = options.org.trim();
  }
  if (options.projectName !== undefined) given.projectName = options.projectName;
  if (options.coverageThreshold !== undefined) {
    const n = /^\d{1,3}$/.test(options.coverageThreshold) ? Number(options.coverageThreshold) : NaN;
    if (!(n >= 0 && n <= 100)) throw new Error('--coverage-threshold must be an integer between 0 and 100');
    given.coverageThreshold = n;
  }
  if (options.ai === false) given.aiEnabled = false;
  if (options.aiProvider !== undefined) {
    if (options.ai === false) throw new Error('--ai-provider and --no-ai cannot be used together');
    if (!AI_PROVIDERS.includes(options.aiProvider)) {
      throw new Error(`--ai-provider must be one of: ${AI_PROVIDERS.join(', ')} (set the http provider up at a terminal, or with sfdt config set)`);
    }
    given.aiEnabled = true;
    given.aiProvider = options.aiProvider;
  }
  if (options.releaseNotesDir !== undefined) given.releaseNotesDir = options.releaseNotesDir;
  if (!asks && !options.yes && given.defaultOrg === undefined) {
    throw new Error(`sfdt init has no terminal to ask at: ${NAME_THE_FLAGS}.`);
  }
  return { asks, given };
}

/** The answers when nothing is asked: the flags, then the prompts' own defaults. */
export async function defaultAnswers(given, project) {
  let defaultOrg = given.defaultOrg;
  if (!defaultOrg) {
    const orgs = await listOrgs();
    const target = orgs.find((o) => o.isDefault);
    if (!target) {
      const names = orgs.map((o) => o.alias ?? o.username);
      throw new Error(
        `The Salesforce CLI has no target-org here, so there is no default org to take. Pass --org <alias>` +
          (names.length ? `; signed in to: ${names.join(', ')}.` : '; no org is signed in.'),
      );
    }
    defaultOrg = target.alias ?? target.username;
  }
  return {
    projectName: project.name,
    coverageThreshold: 75,
    aiEnabled: true,
    aiProvider: 'claude',
    releaseNotesDir: 'release-notes',
    ...given,
    defaultOrg,
  };
}

/**
 * The org question: a list of the signed-in orgs with the target-org of sf
 * preselected, or a text field when sf lists none.
 */
export async function orgQuestions() {
  const typed = {
    type: 'input',
    message: 'Default org alias:',
    default: '',
    validate: (val) => val.trim().length > 0 || 'Org alias is required',
  };
  let orgs = [];
  try {
    orgs = await listOrgs();
  } catch {
    // No sf, or no org signed in yet: the alias can still be typed.
  }
  if (orgs.length === 0) return [{ ...typed, name: 'defaultOrg' }];
  const target = orgs.find((o) => o.isDefault);
  return [
    {
      type: 'select',
      name: 'defaultOrg',
      message: 'Default org:',
      choices: [
        ...orgs.map((o) => ({
          name: `${o.alias ? `${o.alias} (${o.username})` : o.username}${o.isDefault ? ' [target-org of sf]' : ''}`,
          value: o.alias ?? o.username,
        })),
        { name: 'Another org (type the alias)', value: null },
      ],
      ...(target ? { default: target.alias ?? target.username } : {}),
    },
    { ...typed, name: 'otherOrg', when: (ans) => ans.defaultOrg === null },
  ];
}
