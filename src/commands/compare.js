import path from 'path';
import fs from 'fs-extra';
import { loadConfig } from '../lib/config.js';
import { print } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { runCompare, compareCounts } from '../lib/compare-run.js';
import { renderPackageXml } from '../lib/metadata-mapper.js';
import { safeResolvePath } from '../lib/project-detect.js';
import { compareOrgReleases, releaseMismatchWarning } from '../lib/org-release.js';
import { defaultApiVersion } from '../lib/api-version-default.js';
import { assertOwnFile } from '../lib/safe-path.js';

const MAX_TYPES_SHOWN = 10;

export function registerCompareCommand(program) {
  program
    .command('compare')
    .description('Compare metadata between two orgs or an org and local source')
    .option('--source <alias|local>', 'Source org alias or "local"', 'local')
    .option('--target <alias>', 'Target org alias (default: config.defaultOrg)')
    .option('--output <file>', 'Write a package.xml of source-only items to this file')
    .action(async (options) => {
      try {
        const config = await loadConfig();
        const source = options.source ?? 'local';
        const target = options.target ?? config.defaultOrg;
        const logDir = config.logDir ?? path.join(config._projectRoot, 'logs');

        print.header(`Comparing ${source} → ${target}`);
        print.info('Fetching source inventory…');

        const releaseCmp = await compareOrgReleases(source, target);
        const releaseWarning = releaseMismatchWarning(releaseCmp, source, target);
        if (releaseWarning) print.warning(releaseWarning);

        const result = await runCompare(config, { source, target });
        const { items, notCompared } = result;

        const resultPath = path.join(logDir, 'compare-latest.json');
        assertOwnFile(resultPath);
        await fs.ensureDir(logDir);
        await fs.outputJson(resultPath, result, { spaces: 2 });

        const sourceOnly = items.filter((i) => i.status === 'source-only');
        const counts = compareCounts(items);

        print.success(
          `Comparison complete. ${counts.sourceOnly} only in source · ${counts.targetOnly} only in target · ${counts.both} in both`,
        );
        if (counts.fromTheOrgItself > 0) {
          print.info(`${counts.fromTheOrgItself} of the one-sided components are standard or belong to a managed package (their "origin" in the results).`);
        }
        if (notCompared.length > 0) {
          print.warning(`${notCompared.length} metadata type(s) were not compared:`);
          notCompared.slice(0, MAX_TYPES_SHOWN).forEach(({ type, reason }) => print.warning(`  ${type}: ${reason}`));
          if (notCompared.length > MAX_TYPES_SHOWN) print.warning(`  … +${notCompared.length - MAX_TYPES_SHOWN} more (all of them in the results)`);
        }
        print.info(`Results written to ${resultPath}`);

        if (options.output) {
          const manifestMeta = {};
          for (const item of sourceOnly) {
            if (!manifestMeta[item.type]) manifestMeta[item.type] = [];
            manifestMeta[item.type].push(item.member);
          }
          const xml = renderPackageXml(manifestMeta, config.sourceApiVersion || defaultApiVersion());
          const safeOutput = safeResolvePath(config._projectRoot, options.output);
          await fs.outputFile(safeOutput, xml);
          print.success(`Package.xml written to ${options.output}`);
        }
      } catch (err) {
        print.error(`Comparison failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}
