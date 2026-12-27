import { loadConfig } from '../lib/config.js';
import { generateManifest } from '../lib/manifest-generator.js';
import { print, emitJson, emitJsonError, withConsoleOnStderr } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';

export function registerManifestCommand(program) {
  program
    .command('manifest')
    .description('Smart package.xml generator from git diffs (with optional AI dependency cleanup)')
    .option('--base <ref>', 'Base git ref to diff from', 'main')
    .option('--head <ref>', 'Head git ref to diff to', 'HEAD')
    .option('--output <path>', 'Output path for package.xml (defaults to <manifestDir>/preview-package.xml)')
    .option('--destructive <path>', 'Write destructive changes to this path (otherwise skipped)')
    .option('--ai-cleanup', 'Run AI dependency analysis on the generated manifest (without a terminal it runs only with this flag)')
    .option('--no-ai-cleanup', 'Skip AI dependency analysis even when AI is enabled')
    .option('--print', 'Print the generated package.xml to stdout instead of writing a file')
    .option('--package <name|all>', 'Package directory to diff: a short name matching packageDirectories or "all"', 'all')
    .option('--name <label>', 'Release label for output filename (semver, free-form, or "today")')
    .option('--version <label>', 'Alias for --name (backward compat)')
    .option('--json', 'Emit the file written and its components as one JSON envelope on stdout')
    .action(async (options) => {
      if (options.json) {
        try {
          const { warnings, ...result } = await withConsoleOnStderr(async () =>
            generateManifest(await loadConfig(), options, { json: true }));
          emitJson(result, { warnings });
        } catch (err) {
          emitJsonError(err);
        }
        return;
      }
      try {
        await generateManifest(await loadConfig(), options);
      } catch (err) {
        print.error(`Manifest generation failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}
