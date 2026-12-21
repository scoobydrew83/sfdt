import path from 'path';
import fs from 'fs-extra';
import { execa } from 'execa';
import { loadConfig } from '../lib/config.js';
import { runScript } from '../lib/script-runner.js';
import { readDryRunEnv } from '../lib/dry-run-env.js';
import { print } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { writeRawLog } from '../lib/log-writer.js';
import { prepareSmartDeploy, buildSmartDeployArgs } from '../lib/smart-deploy.js';
import { isAiAvailable, runAiPrompt } from '../lib/ai.js';
import { getPrompt } from '../lib/prompts.js';
import { runFixLoop } from '../lib/agent-loop.js';
import { postHostComment } from '../lib/pr-comment.js';
import { renderDeploySummary, saveSummarySnapshot } from '../lib/pr-summary.js';
import { dispatch, notificationsConfigured } from '../lib/notifier.js';
import { isProductionOrg } from '../lib/org-facts.js';
import { resolveOverwriteGuardMode, runOverwriteGuard, recordDeploySync } from '../lib/overwrite-guard.js';
import { DEPRECATION_NOTICES } from '../lib/deprecations.js';

async function runPreflight(config, { dryRun } = {}) {
  print.info('Running preflight checks...');
  const preflightEnv = {};
  if (config.deployment?.preflight?.strict) preflightEnv.SFDT_PREFLIGHT_STRICT = 'true';
  await runScript('ops/preflight.sh', config, {
    cwd: config._projectRoot,
    env: preflightEnv,
    dryRun,
  });
  if (!dryRun) print.success('Preflight passed.');
}

/**
 * Detect whether the target org is production (sandbox === false). Fails safe to
 * production (so tests are never skipped) when detection is not possible.
 */
async function detectIsProd(org, config, options) {
  if (options.prod) return true;
  if (config.deployment?.smart?.assumeProd) return true;
  // Fails safe to production for any non-`true` isSandbox (and for a failed
  // lookup) — see isProductionOrg in org-facts.js.
  return isProductionOrg(org);
}

async function runSmartDeploy(config, options) {
  const projectRoot = config._projectRoot;
  const org = options.org || config.defaultOrg;
  if (!org) {
    throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
  }
  // Validate the overwrite-guard mode before anything runs.
  resolveOverwriteGuardMode(config, options);

  if (!options.skipPreflight) {
    try {
      await runPreflight(config, { dryRun: options.dryRun });
    } catch (prefErr) {
      print.error(`Preflight failed — aborting deploy: ${prefErr.message}`);
      process.exitCode = resolveExitCode(prefErr);
      return;
    }
  }

  const isProd = await detectIsProd(org, config, options);
  const base = options.deltaBase || config.deployment?.smart?.deltaBase || 'main';
  const head = options.deltaHead || 'HEAD';

  print.header(`Smart deploy (${base}...${head}) → ${org}${isProd ? ' [PRODUCTION]' : ''}${options.dryRun ? ' [validate]' : ''}`);

  const prep = await prepareSmartDeploy({
    base,
    head,
    projectRoot,
    config,
    isProd,
    noOverwriteManifest: options.overwriteManifest,
  });

  try {
    if (prep.addCount === 0 && prep.delCount === 0) {
      print.warning('No metadata changes detected between refs — nothing to deploy.');
      return;
    }

    print.info(`Delta: ${prep.addCount} additive, ${prep.delCount} destructive component(s).`);
    if (prep.removed.length) print.info(`Overwrite-protected (skipped): ${prep.removed.length} component(s).`);
    print.info(`Test level: ${prep.testLevel}${prep.tests.length ? ` (${prep.tests.join(', ')})` : ''} — ${prep.testReason}`);
    if (prep.unknown.length) print.warning(`${prep.unknown.length} changed file(s) could not be mapped to a metadata type (skipped).`);

    const guard = await runOverwriteGuard({ config, org, prep, options });
    if (guard.blocked) {
      process.exitCode = 1;
      return;
    }

    // Optional AI dependency cleanup (reuses the manifest-dependency prompt).
    if (options.aiDeps && config.features?.ai && (await isAiAvailable(config))) {
      print.header('AI Dependency Cleanup');
      const manifestXml = await fs.readFile(prep.manifestPath, 'utf-8');
      const manifestPrompt = await getPrompt('manifest-dependency', config._configDir);
      await runAiPrompt(manifestPrompt + manifestXml, {
        config,
        allowedTools: ['Read', 'Grep', 'Glob'],
        cwd: projectRoot,
        aiEnabled: true,
        interactive: !options.agent,
      });
    }

    const buildCmd = (checkOnly) => buildSmartDeployArgs(prep, org, { checkOnly });

    const cmd = buildCmd(!!options.dryRun);
    // Capture output (instead of inheriting stdio) when --ai-fix is set, so the
    // failure text can be fed to the analysis/auto-fix path; still echo it.
    const useCapture = !!options.aiFix;

    print.info(`Running: sf ${cmd.join(' ')}`);
    let deployOk = false;
    try {
      const res = await execa('sf', cmd, useCapture ? { all: true } : { stdio: 'inherit' });
      if (useCapture && res.all) console.log(res.all);
      deployOk = true;
      print.success(options.dryRun ? 'Validation succeeded — no changes applied.' : 'Smart deploy completed successfully.');
      if (!options.dryRun && guard.mode !== 'off') await recordDeploySync({ config, org, prep });
    } catch (deployErr) {
      if (useCapture && deployErr.all) console.log(deployErr.all);
      print.error('Smart deploy failed.');
      if (options.aiFix) {
        const failureOutput = deployErr.all || deployErr.stderr || deployErr.stdout || deployErr.message;
        // Try the bounded write-capable auto-fix loop first (off unless
        // SFDT_ALLOW_AI_WRITE=1 in the operator's environment, plus an agentic
        // provider — the grant cannot come from the committed config file). It
        // re-validates via dry-run each turn and never deploys.
        const validate = async () => {
          try {
            const r = await execa('sf', buildCmd(true), { all: true });
            return { ok: true, output: r.all };
          } catch (e) {
            return { ok: false, output: e.all || e.stderr || e.message };
          }
        };
        const loop = await runFixLoop({
          failureOutput,
          config,
          projectRoot,
          org,
          validate,
          maxTurns: options.maxTurns ? Number(options.maxTurns) : undefined,
        });
        if (!loop.ran) {
          // Auto-fix not eligible — fall back to a read-only explanation.
          await explainDeployFailure(config, deployErr, { projectRoot, org, agent: options.agent });
        } else if (loop.fixed) {
          print.success(`AI agent resolved the errors in ${loop.turns.length} turn(s); validation now passes. Review the changes, then re-run the deploy.`);
        } else {
          print.warning(`AI agent could not fix the errors within ${loop.turns.length} turn(s) — review the changes it made.`);
        }
      }
      process.exitCode = resolveExitCode(deployErr);
    }

    // Optional lifecycle notification: push the outcome through the same
    // channels as `sfdt notify deploy-success|deploy-failure`.
    if (options.notify) {
      if (!notificationsConfigured(config)) {
        print.warning('--notify requested but no notification channels are configured — see `sfdt notify --help`.');
      } else {
        const event = deployOk ? 'deploy-success' : 'deploy-failure';
        const verb = options.dryRun ? 'Validation (check-only)' : 'Smart deploy';
        const ctx = {
          org,
          projectName: config.projectName,
          message: `${verb} of delta ${base}...${head}: ${prep.addCount} additive, ${prep.delCount} destructive component(s), test level ${prep.testLevel}.`,
        };
        const results = await dispatch(event, ctx, config).catch((e) => {
          print.warning(`Notification dispatch failed: ${e.message}`);
          return [];
        });
        const sent = results.filter((r) => r.ok).map((r) => r.channel);
        if (sent.length) print.info(`Sent ${event} notification to: ${sent.join(', ')}`);
      }
    }

    // Keep the outcome for `sfdt pr comment --type deploy` (best-effort), and
    // optionally decorate the PR with it: one sticky comment, updated per run.
    const summary = {
      validation: !!options.dryRun,
      ok: deployOk,
      org,
      base,
      head,
      addCount: prep.addCount,
      delCount: prep.delCount,
      testLevel: prep.testLevel,
      tests: prep.tests,
      skipped: prep.removed.length,
    };
    await saveSummarySnapshot(config, 'deploy', summary);
    if (options.prComment) {
      const res = await postHostComment(renderDeploySummary(summary), { cwd: projectRoot, stickyKey: 'deploy' });
      if (res.ok) print.info(`${res.action === 'updated' ? 'Updated' : 'Posted'} the deploy result on the PR.`);
      else print.warning(`Could not post PR comment: ${res.error}`);
    }
  } finally {
    // Clean up the temp manifest dir.
    if (prep.tmpDir) await fs.remove(prep.tmpDir).catch(() => {});
  }
}

/**
 * Run the editable deploy-error prompt over a failed deploy's output to explain
 * the failure and suggest fixes. Read-only tools; pre-gathers nothing extra
 * beyond the captured output (the agentic CLI providers can read the repo).
 * Placeholder-safe when AI is unavailable.
 */
async function explainDeployFailure(config, deployErr, { projectRoot, org, agent } = {}) {
  if (!config.features?.ai || !(await isAiAvailable(config))) {
    print.info('AI features unavailable — skipping deploy-error explanation.');
    return;
  }
  const output = [deployErr.stdout, deployErr.stderr, deployErr.shortMessage, deployErr.message]
    .filter(Boolean)
    .join('\n')
    .slice(0, 12000);
  const prompt = await getPrompt('deploy-error', config._configDir);
  print.header('AI Deploy-Error Analysis');
  await runAiPrompt(`${prompt}\n\nTARGET ORG: ${org}\n\nDEPLOYMENT OUTPUT:\n${output}`, {
    config,
    allowedTools: ['Read', 'Grep', 'Glob'],
    cwd: projectRoot,
    aiEnabled: true,
    interactive: !agent,
  });
}

export function registerDeployCommand(program) {
  program
    .command('deploy')
    .description('Deploy to a Salesforce org (interactive manifest flow, or --smart delta deploy)')
    .option('--managed', 'Deprecated: use deploy-manager.sh instead of deployment-assistant.sh (use `sfdt deploy` or `sfdt deploy --smart`)')
    .option('--skip-preflight', 'Skip pre-deployment preflight checks')
    .option('--dry-run', 'Show what would be executed (smart mode: validate-only)')
    .option('--org <alias>', 'Target org alias for deployment')
    .option('--source-dir <path>', 'Deploy a source directory instead of a manifest (relative to project root)')
    .option('--smart', 'Smart delta deploy: only changed metadata, with smart test selection')
    .option('--delta-base <ref>', 'Base git ref for the smart delta (default: config or "main")')
    .option('--delta-head <ref>', 'Head git ref for the smart delta', 'HEAD')
    .option('--overwrite-manifest <path>', 'Path to package-no-overwrite.xml (overrides config)')
    .option('--overwrite-guard <mode>', 'Smart mode: off, warn or block when the org copy of a delta member changed since the last recorded sync (overrides config; default warn)')
    .option('--prod', 'Treat the target org as production (never downgrade tests)')
    .option('--ai-deps', 'Run AI dependency cleanup on the computed delta before deploying')
    .option('--ai-fix', 'On failure, run AI deploy-error analysis, or the bounded write-capable auto-fix loop when SFDT_ALLOW_AI_WRITE=1 (CLI providers only)')
    .option('--max-turns <n>', 'Max auto-fix iterations (overrides ai.agent.maxTurns)')
    .option('--pr-comment', 'Post the smart-deploy delta + outcome to the current PR (GitHub, GitLab, Azure DevOps or Bitbucket; one comment, updated per run)')
    .option('--agent', 'Non-interactive agent mode (no AI prompts block on input)')
    .option('--tag', 'Tag the release in git (v<version>) after a successful deploy (standard manifest deploy only)')
    .option('--create-pr', 'Create a PR from the current branch to the default branch (via gh) after a successful deploy (standard manifest deploy only)')
    .option('--notify', 'Send the deploy success/failure notification through the configured channels (smart and standard manifest deploys)')
    .action(async (options) => {
      let validateOnly = false;
      try {
        // Read SFDT_DRY_RUN first, by the one rule (true/1/yes, false/0/no): a value
        // it does not know throws here, before preflight, a script or sf runs.
        const envDryRunOn = readDryRunEnv();

        const config = await loadConfig();
        const projectRoot = config._projectRoot;
        const orgAlias = options.org || config.defaultOrg;

        // SFDT_DRY_RUN on (MCP, the dashboard, or the caller's environment) means
        // nothing is deployed: smart mode validates, and deploy-manager.sh, which
        // cannot validate, does not run.
        const envDryRun = envDryRunOn && !options.dryRun;
        if (envDryRun && options.managed && !options.smart) {
          throw new Error('SFDT_DRY_RUN=true is set and --managed cannot validate; unset SFDT_DRY_RUN to deploy.');
        }

        if (options.smart) {
          const inertFlags = [
            options.tag && '--tag',
            options.createPr && '--create-pr',
          ].filter(Boolean);
          if (inertFlags.length) {
            print.warning(`${inertFlags.join(', ')} only appl${inertFlags.length === 1 ? 'ies' : 'y'} to the standard manifest deploy — ignored with --smart.`);
          }
          await runSmartDeploy(config, envDryRun ? { ...options, dryRun: true } : options);
          return;
        }

        if (options.managed) print.warning(DEPRECATION_NOTICES.deployManaged);

        if (!options.skipPreflight) {
          try {
            await runPreflight(config, { dryRun: options.dryRun });
          } catch (prefErr) {
            print.error(`Preflight failed — aborting deploy: ${prefErr.message}`);
            process.exitCode = resolveExitCode(prefErr);
            return;
          }
        }

        const scriptPath = options.managed ? 'core/deploy-manager.sh' : 'core/deployment-assistant.sh';

        print.header(`Deploying${options.managed ? ' (managed)' : ''}${options.sourceDir ? ` [${options.sourceDir}]` : ''}${options.dryRun ? ' [dry-run]' : ''}`);

        const extraEnv = {};
        if (options.sourceDir) {
          if (path.isAbsolute(options.sourceDir) || options.sourceDir.includes('..')) {
            throw new Error('--source-dir must be a relative path within the project');
          }
          extraEnv.SFDT_DEPLOY_SOURCE_DIR = options.sourceDir;
        }
        // --tag/--create-pr/--notify are only wired into deployment-assistant.sh's
        // manifest flow; deploy-manager.sh (--managed) and the source-dir flow
        // never read them — warn instead of silently dropping the request.
        const postDeployFlags = [
          options.tag && '--tag',
          options.createPr && '--create-pr',
          options.notify && '--notify',
        ].filter(Boolean);
        if (postDeployFlags.length && (options.managed || options.sourceDir)) {
          print.warning(`${postDeployFlags.join(', ')} ignored with ${options.managed ? '--managed' : '--source-dir'} — only the standard manifest deploy supports post-deploy tag/PR/notify.`);
        } else {
          if (options.tag) extraEnv.SFDT_TAG_RELEASE = 'true';
          if (options.createPr) extraEnv.SFDT_CREATE_PR = 'true';
          if (options.notify) extraEnv.SFDT_NOTIFY_SLACK = 'true';
        }

        // SFDT_DRY_RUN=true (set by the MCP sfdt_validate tool or the caller's
        // environment) makes deployment-assistant.sh validate instead of deploy: a
        // --source-dir run always, the manifest flow when it is non-interactive (no
        // TTY on stdin, see runScript; the interactive menu refuses to run). Say so
        // rather than reporting a deployment that did or did not happen.
        validateOnly =
          envDryRun && !options.managed && (!!options.sourceDir || !process.stdin.isTTY);

        const deployStart = Date.now();
        const deployResult = await runScript(scriptPath, config, {
          cwd: projectRoot,
          dryRun: options.dryRun,
          env: extraEnv,
        });

        if (validateOnly) {
          print.success('Validation completed — no changes applied.');
          return;
        }

        if (!options.dryRun) {
          const logDir = config.logDir ?? path.join(projectRoot, 'logs');
          await writeRawLog(logDir, 'deploy', deployResult.stdout ?? '', {
            org: orgAlias,
            exitCode: 0,
            durationMs: Date.now() - deployStart,
            retention: config.logRetention ?? 50,
          }).catch((e) => console.debug('Log write failed:', e.message));
        }

        print.success(options.dryRun ? 'Dry-run complete — no changes made.' : 'Deployment completed successfully.');
      } catch (err) {
        print.error(
          err?.code === 'SFDT_DRY_RUN_INVALID'
            ? err.message
            : `${validateOnly ? 'Validation' : 'Deployment'} failed: ${err.message}`,
        );
        process.exitCode = resolveExitCode(err);
      }
    });
}

// Exported for reuse/testing.
export { runSmartDeploy, explainDeployFailure };
