import { runReview, DEFAULT_MAX_DIFF_KB, REVIEW_SEVERITIES } from '../lib/review-runner.js';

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
    .option('--json', 'Emit the review as a JSON envelope (findings, counts, Code Analyzer result, review text)')
    .option(
      '--fail-on <severity>',
      `Exit 1 when a finding is at or above this severity (${REVIEW_SEVERITIES.join(' | ')}); a review without a clear verdict also fails`,
    )
    .option('--comment', 'Post the review as a comment on the pull request (same sink as `sfdt pr comment`, needs gh)')
    .option('--pr <number>', 'Pull request number for --comment (defaults to the PR of the current branch)')
    .action((options) => runReview(options));
}
