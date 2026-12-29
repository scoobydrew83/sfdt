import path from 'path';
import { execa } from '../lib/exec.js';
import { loadConfig } from '../lib/config.js';
import { isAiAvailable, aiUnavailableMessage, runAiPrompt } from '../lib/ai.js';
import { getPrompt } from '../lib/prompts.js';
import { print } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { safeResolvePath } from '../lib/project-detect.js';
import { isSafeGitRef, resolveBaseRef } from '../lib/git-utils.js';
import { computeMetadataDelta } from '../lib/metadata-delta.js';
import { formatNotDeleted } from '../lib/deletion-safeguard.js';
import { packageDiffScope } from '../lib/source-dirs.js';
import { ensureDirContained, writeFileContained } from '../lib/safe-path.js';

const VALID_FORMATS = ['github', 'slack', 'markdown'];


export function registerPrDescriptionCommand(program) {
  program
    .command('pr-description')
    .alias('pr-desc')
    .description('Generate a PR description or Slack message from deployment changes')
    .option('--base <ref>', 'Base branch to diff against', 'main')
    .option('--head <ref>', 'Head ref', 'HEAD')
    .option('--format <fmt>', `Output format: ${VALID_FORMATS.join('|')}`, 'github')
    .option('--output <path>', 'Write result to this file instead of stdout')
    .option('--commit-limit <n>', 'Max commits to include in the context sent to AI', '30')
    .action(async (options) => {
      try {
        if (!VALID_FORMATS.includes(options.format)) {
          print.error(
            `Unknown format "${options.format}". Valid: ${VALID_FORMATS.join(', ')}`,
          );
          process.exitCode = 1;
          return;
        }

        if (!isSafeGitRef(options.base) || !isSafeGitRef(options.head)) {
          print.error('Invalid git ref — refs must not start with "-" or contain shell metacharacters');
          process.exitCode = 1;
          return;
        }

        const config = await loadConfig();
        const projectRoot = config._projectRoot;
        const aiEnabled = config.features?.ai;

        if (!aiEnabled) {
          print.error(
            'AI features are disabled. Enable them in .sfdt/config.json (features.ai: true).',
          );
          process.exitCode = 1;
          return;
        }

        if (!(await isAiAvailable(config))) {
          print.error(aiUnavailableMessage(config));
          process.exitCode = 1;
          return;
        }

        print.header(`PR Description (${options.base}...${options.head}, ${options.format})`);

        const scope = packageDiffScope(config);
        scope.warnings.forEach((warning) => print.warning(warning));
        const context = await collectDiffContext(projectRoot, scope, options);

        if (!context.hasChanges) {
          print.warning(`No commits or metadata changes between ${options.base} and ${options.head}.`);
          return;
        }

        const promptKey = options.format === 'slack' ? 'pr-slack' : 'pr-github';
        const basePrompt = await getPrompt(promptKey, config._configDir);
        const prompt = buildPrompt(basePrompt, context);

        const response = await runAiPrompt(prompt, {
          config,
          allowedTools: ['Read', 'Grep'],
          cwd: projectRoot,
          aiEnabled: true,
          interactive: false,
        });

        if (!response || response.exitCode !== 0) {
          print.error('AI call failed or returned no output.');
          process.exitCode = 1;
          return;
        }

        const output = (response.stdout || '').trim();
        if (!output) {
          print.error('AI returned empty output.');
          process.exitCode = 1;
          return;
        }

        if (options.output) {
          const absolute = safeResolvePath(projectRoot, options.output);
          await ensureDirContained(projectRoot, path.dirname(absolute), { label: 'output' });
          await writeFileContained(projectRoot, absolute, output + '\n', { label: 'output' });
          print.success(`Wrote ${options.format} description → ${path.relative(projectRoot, absolute)}`);
        } else {
          console.log('');
          console.log(output);
          console.log('');
        }
      } catch (err) {
        print.error(`PR description generation failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}

/**
 * Gather the raw inputs the AI will summarize: commit messages, file list,
 * and a structured metadata component breakdown.
 */
async function collectDiffContext(cwd, scope, options) {
  const execOpts = { cwd, reject: false };

  // GUARD(test: test/commands/prDescription.test.js::U011: a removed component that is not deleted is named in the prompt with its): diverged branch would list older changes
  const baseRef = await resolveBaseRef(options.base, options.head, cwd);

  const commitLimit = Math.max(1, parseInt(options.commitLimit, 10) || 30);
  const log = await execa(
    'git',
    ['log', '--pretty=format:%h %s', `-n`, String(commitLimit), `${baseRef}..${options.head}`],
    execOpts,
  );

  // GUARD(test: test/commands/prDescription.test.js::still describes the commits when git cannot produce the diff): git diff failure must not lose the commit log
  let metadata;
  try {
    metadata = await computeMetadataDelta({
      baseRef,
      head: options.head,
      paths: scope.paths,
      cwd,
      protect: scope.leftOut,
    });
  } catch {
    metadata = { additive: {}, destructive: {}, unknown: [], unlistable: [], ignored: [], notDeleted: [], addCount: 0, delCount: 0 };
  }

  const commits = (log.stdout || '').split('\n').filter(Boolean);
  const { addCount, delCount } = metadata;
  // GUARD(test: test/commands/prDescription.test.js::U055: the component breakdown comes from the registry and unmapped changed): unmapped files must be named
  const unmapped = metadata.unknown;
  // GUARD(test: test/commands/prDescription.test.js::U009: a changed Data Cloud file is named in the prompt as a file no manifest): unlistable files must be named
  const unlistable = metadata.unlistable ?? [];
  // GUARD(test: test/commands/prDescription.test.js::U011: a removed component that is not deleted is named in the prompt with its): undeleted removals must be named
  const notDeleted = metadata.notDeleted ?? [];
  const hasChanges =
    commits.length > 0 || addCount > 0 || delCount > 0 || unmapped.length > 0 || unlistable.length > 0 || notDeleted.length > 0;

  return { commits, metadata, addCount, delCount, unmapped, unlistable, notDeleted, hasChanges };
}

function buildPrompt(basePrompt, context) {
  const componentSection = formatMetadataForPrompt(context.metadata);
  const commitSection = context.commits.length
    ? context.commits.map((c) => `- ${c}`).join('\n')
    : '(no commits — working tree diff only)';

  return `${basePrompt}
--- COMMIT LOG (most recent first) ---
${commitSection}

--- METADATA CHANGES (${context.addCount} additive, ${context.delCount} destructive) ---
${componentSection}
${formatUnmappedForPrompt(context.unmapped)}${formatUnlistableForPrompt(context.unlistable)}${formatNotDeletedForPrompt(context.notDeleted)}`;
}

/**
 * Components whose files were removed and that are still not listed as
 * deleted, each with the reason. The description must not call them deleted.
 */
function formatNotDeletedForPrompt(notDeleted = []) {
  if (notDeleted.length === 0) return '';
  const shown = notDeleted.slice(0, 25).map((d) => `- ${formatNotDeleted(d)}`);
  if (notDeleted.length > 25) shown.push(`- ...${notDeleted.length - 25} more`);
  return `
--- REMOVED COMPONENTS NOT DELETED (${notDeleted.length}) ---
Files of these components were removed, but the source may still hold the components, so no manifest deletes them. Do not describe them as deleted; mention them as moved or as needing a look, with the reason given.
${shown.join('\n')}
`;
}

/**
 * Changed files the Salesforce metadata registry has no type for. They are in
 * the diff but in no manifest, so the description has to name them.
 */
function formatUnmappedForPrompt(unmapped = []) {
  if (unmapped.length === 0) return '';
  const shown = unmapped.slice(0, 25).map((f) => `- ${f}`);
  if (unmapped.length > 25) shown.push(`- ...${unmapped.length - 25} more`);
  return `
--- UNMAPPED CHANGED FILES (${unmapped.length}) ---
These files changed but map to no Salesforce metadata type, so no deployment manifest includes them. Mention them in the description as changes that need a manual look.
${shown.join('\n')}
`;
}

/**
 * Changed files of a metadata type the registry keeps out of every manifest.
 * They deploy from source only, so the description has to name them too.
 */
function formatUnlistableForPrompt(unlistable = []) {
  if (unlistable.length === 0) return '';
  const shown = unlistable.slice(0, 25).map((u) => `- ${u.file} (${u.type})`);
  if (unlistable.length > 25) shown.push(`- ...${unlistable.length - 25} more`);
  return `
--- CHANGED FILES NO MANIFEST CAN LIST (${unlistable.length}) ---
These files changed and belong to a metadata type that a package.xml cannot name, so no deployment manifest includes them: they deploy from source only. Mention them in the description as changes that are deployed separately.
${shown.join('\n')}
`;
}

function formatMetadataForPrompt(metadata) {
  const lines = [];

  if (Object.keys(metadata.additive).length > 0) {
    lines.push('Additive:');
    for (const [type, members] of Object.entries(metadata.additive)) {
      const preview = members.slice(0, 10).join(', ');
      const suffix = members.length > 10 ? `, ...${members.length - 10} more` : '';
      lines.push(`  - ${type} (${members.length}): ${preview}${suffix}`);
    }
  }

  if (Object.keys(metadata.destructive).length > 0) {
    lines.push('Destructive:');
    for (const [type, members] of Object.entries(metadata.destructive)) {
      const preview = members.slice(0, 10).join(', ');
      const suffix = members.length > 10 ? `, ...${members.length - 10} more` : '';
      lines.push(`  - ${type} (${members.length}): ${preview}${suffix}`);
    }
  }

  if (lines.length === 0) {
    return '(no metadata changes detected in source directory)';
  }
  return lines.join('\n');
}
