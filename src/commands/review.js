import { runReview, DEFAULT_MAX_DIFF_KB } from '../lib/review-runner.js';

export function registerReviewCommand(program) {
  program
    .command('review')
    .description('AI-powered Salesforce code review of current branch changes')
    .option('--base <branch>', 'Base branch to diff against', 'main')
    .option('--agent', 'Non-interactive agent mode (do not block waiting on the AI session)')
    .option(
      '--max-diff-kb <n>',
      `Cap on the diff sent to the AI, in KB; files past it are named but left out (default ${DEFAULT_MAX_DIFF_KB})`,
    )
    .option('--no-code-analyzer', 'Do not run Salesforce Code Analyzer v5 on the changed files before the review')
    .action((options) => runReview(options));
}
