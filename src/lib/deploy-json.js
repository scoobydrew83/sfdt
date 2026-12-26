import path from 'path';
import { deployJobIdFromText } from './deploy-advisories.js';
import { resolveExitCode } from './exit-codes.js';
import { readDryRunEnv } from './dry-run-env.js';
import { writeRawLog } from './log-writer.js';
import { runPreflightChecks } from './preflight-run.js';
import { runScriptCaptured, failure } from './script-json.js';

const OPERATIONS = {
  deploy: 'Deployment',
  validate: 'Validation',
  'quick-deploy': 'Quick deploy',
};

/**
 * `sfdt deploy --json` without `--smart`: the manifest or source-directory flow
 * of core/deployment-assistant.sh, without a terminal, reported as one result.
 * SFDT_DRY_RUN makes it a validation, SFDT_VALIDATION_JOB_ID a quick deploy.
 *
 * @param {object} config
 * @param {object} options the options of `sfdt deploy`
 * @param {Record<string,string>} scriptEnv what the options set for the script
 * @returns {Promise<object>} `{ org, operation, validated, deployed, jobId, output }`
 * @throws an error with the same fields in `data` when it failed
 */
export async function runScriptDeployJson(config, options, scriptEnv) {
  if (options.dryRun) {
    throw new Error('--json without --smart does not support --dry-run. To validate, set SFDT_DRY_RUN=true or use --smart --dry-run.');
  }
  const validate = readDryRunEnv();
  // GUARD(test: test/lib/deploy-json.test.js::reports a full deploy, not a quick one, for a source directory with a): the script reads the validation job id only in the manifest flow
  const quick = !validate && !options.sourceDir && !process.env.SFDT_DEPLOY_SOURCE_DIR && !!process.env.SFDT_VALIDATION_JOB_ID;
  const operation = validate ? 'validate' : quick ? 'quick-deploy' : 'deploy';
  const org = options.org || process.env.SFDT_TARGET_ORG || config.defaultOrg || null;
  const base = { org, operation };

  if (!options.skipPreflight) {
    const pre = await runPreflightChecks(config, {
      strict: !!config.deployment?.preflight?.strict,
      // GUARD(test: test/lib/deploy-json.test.js::checks the org the script deploys to, and no org when the script gets none): preflight must check the org that the script deploys to
      org: scriptEnv.SFDT_TARGET_ORG,
    });
    if (!pre.passed) {
      throw failure('Preflight failed: nothing was deployed or validated.', {
        data: { ...base, validated: false, deployed: false, jobId: null, preflight: pre.checks, output: pre.output },
      });
    }
  }

  const started = Date.now();
  const run = await runScriptCaptured('core/deployment-assistant.sh', config, {
    env: {
      ...scriptEnv,
      // GUARD(test: test/lib/deploy-json.test.js::passes every accepted spelling of a dry run to the script as "true"): the script accepts only the exact text true
      ...(validate ? { SFDT_DRY_RUN: 'true' } : {}),
    },
  });
  const ok = run.exitCode === 0;
  const jobId = deployJobIdFromText(`${run.raw}\n`) ?? (quick ? process.env.SFDT_VALIDATION_JOB_ID : null);
  if (!validate) {
    await writeRawLog(config.logDir ?? path.join(config._projectRoot, 'logs'), 'deploy', run.output, {
      org: org ?? '',
      exitCode: run.exitCode,
      durationMs: Date.now() - started,
      retention: config.logRetention ?? 50,
    }).catch((e) => console.debug('Log write failed:', e.message));
  }
  const result = {
    ...base,
    validated: validate ? ok : null,
    // GUARD(test: test/lib/deploy-json.test.js::does not say "not deployed" when the script failed, since it can fail after the): a run can fail after the deployment itself succeeded
    deployed: validate ? false : ok ? true : null,
    jobId,
    output: run.output,
  };
  if (!ok) {
    throw failure(`${OPERATIONS[operation]} failed (exit code ${run.exitCode}). See data.output.`, {
      data: result,
      exitCode: resolveExitCode({ exitCode: run.exitCode, message: run.output }),
    });
  }
  return result;
}
