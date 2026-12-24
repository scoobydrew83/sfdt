import path from 'path';
import fs from 'fs-extra';
import { execa } from 'execa';
import { loadConfig } from '../lib/config.js';
import { runScript } from '../lib/script-runner.js';
import { readDryRunEnv } from '../lib/dry-run-env.js';
import { print, emitJson, emitJsonError, withConsoleOnStderr } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { showControlCharsInOutput } from '../lib/control-chars.js';
import { writeRawLog } from '../lib/log-writer.js';
import { runDeploy, deployExitCode, deployFailureText } from '../lib/deploy-run.js';
import { prepareSmartDeploy, buildSmartDeployArgs } from '../lib/smart-deploy.js';
import { notDeletedReport } from '../lib/deletion-safeguard.js';
import {
  smartDeployOutcome,
  sfDeployFailureReason,
  sfMessageLines,
  smartDeployDetailLines,
  smartInertFlagsWarning,
  clipDeployOutputForAi,
  aiStepFailureWarning,
} from '../lib/smart-deploy-result.js';
import { isAiAvailable, runAiPrompt } from '../lib/ai.js';
import { getPrompt } from '../lib/prompts.js';
import { runFixLoop } from '../lib/agent-loop.js';
import { postHostComment } from '../lib/pr-comment.js';
import { renderDeploySummary, saveSummarySnapshot } from '../lib/pr-summary.js';
import { dispatch, notificationsConfigured } from '../lib/notifier.js';
import { isProductionOrg } from '../lib/org-facts.js';
import {
  fetchDeployResult,
  deployJobRecord,
  evaluateAdvisoryGate,
  followJobAdvice,
  deployOutcome,
  formatAdvisoriesMarkdown,
  formatAdvisoriesText,
  formatGateFailureText,
} from '../lib/deploy-advisories.js';
import { runScriptDeployJson } from '../lib/deploy-json.js';

/**
 * Run the preflight checks. `org` is the org of this run: the script reads it as
 * SFDT_TARGET_ORG, ahead of defaultOrg, and runs its Apex tests there. Without
 * `org` nothing is set, so an SFDT_TARGET_ORG the caller exported still counts.
 */
async function runPreflight(config, { dryRun, json, org } = {}) {
  print.info('Running preflight checks...');
  const preflightEnv = {};
  if (org) preflightEnv.SFDT_TARGET_ORG = org;
  if (config.deployment?.preflight?.strict) preflightEnv.SFDT_PREFLIGHT_STRICT = 'true';
  // With --json the script's output goes to stderr: stdout holds only the envelope.
  const replay = (out) => json && out && process.stderr.write(String(out).replace(/\n?$/, '\n'));
  try {
    const res = await runScript('ops/preflight.sh', config, {
      cwd: config._projectRoot,
      env: preflightEnv,
      dryRun,
      captureStdout: !!json,
    });
    replay(res?.stdout);
  } catch (err) {
    replay(err.stdout);
    throw err;
  }
  if (!dryRun) print.success('Preflight passed.');
}

/**
 * Whether the target org counts as production: `--prod`, `deployment.smart.assumeProd`,
 * or an org that does not say it is a sandbox. Fails safe to production (so tests are
 * never skipped) when the org cannot be asked.
 */
async function detectIsProd(org, config, options) {
  if (options.prod) return true;
  if (config.deployment?.smart?.assumeProd) return true;
  // The org is asked (Organization.IsSandbox): anything but a literal `true`, and
  // a failed lookup, is production — see isProductionOrg in org-facts.js. When it
  // could not tell, it says so and why, on stderr: stdout of a --json run holds
  // the one envelope and nothing else.
  return isProductionOrg(org, { onUnknown: (why) => withConsoleOnStderr(() => print.warning(why)) });
}

/**
 * Run a smart deploy (or its validation) and return its outcome.
 *
 * @param {object} config
 * @param {object} options the command's options
 * @param {{ warnings?: string[] }} [collect] `warnings` takes each warning that is
 *   about the run and not about the deploy (a failed AI step of `--ai-fix`): a
 *   `--json` run carries them in its envelope.
 */
async function runSmartDeploy(config, options, { warnings = [] } = {}) {
  const projectRoot = config._projectRoot;
  const org = options.org || config.defaultOrg;
  if (!org) {
    throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
  }

  if (!options.skipPreflight) {
    try {
      await runPreflight(config, { dryRun: options.dryRun, json: options.json, org });
    } catch (prefErr) {
      // Cleaned (showControlCharsInOutput). The message holds none of the script's
      // output: runScript captures no stderr here (the script writes to the terminal),
      // so a script that exits non-zero gives `Script "<path>" exited with code N`.
      const why = showControlCharsInOutput(prefErr.message);
      print.error(`Preflight failed — aborting deploy: ${why}`);
      process.exitCode = resolveExitCode(prefErr);
      return { ok: false, org, failure: `Preflight failed: ${why}` };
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

  const outcome = (fields) => smartDeployOutcome({ options, org, isProd, base, head, prep, ...fields });
  try {
    if (prep.addCount === 0 && prep.delCount === 0) {
      print.warning('No metadata changes detected between refs — nothing to deploy.');
      notDeletedReport(prep.notDeleted).forEach((line) => print.warning(line));
      return outcome({ ok: true });
    }

    print.info(`Delta: ${prep.addCount} additive, ${prep.delCount} destructive component(s).`);
    notDeletedReport(prep.notDeleted).forEach((line) => print.warning(line));
    if (prep.removed.length) print.info(`Overwrite-protected (skipped): ${prep.removed.length} component(s).`);
    print.info(`Test level: ${prep.testLevel}${prep.tests.length ? ` (${prep.tests.join(', ')})` : ''} — ${prep.testReason}`);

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

    // Deploy advisories are read only when something uses them, and from the
    // job this run starts (the machine-wide "most recent" job may be another
    // project's or org's), so only then is the job id needed.
    const failOn = config.deployment?.advisories?.failOn ?? [];
    const readAdvisories = !!(options.prComment || options.notify || failOn.length);
    // --ai-fix: keep the failure text for the analysis/auto-fix path.
    const capture = !!options.aiFix;

    // A validation (and any --json run) asks sf for JSON, so the job id comes from
    // its result, not from its printed lines (see deploy-run.js).
    const run = await runDeploy(buildCmd(!!options.dryRun), { needJobId: readAdvisories, capture, json: !!options.json });
    const { ok: deployOk, sf } = run;
    // What sf reported (the files, failures, test results, warnings, the deploy URL), as lines.
    const sfLines = (ok) =>
      smartDeployDetailLines({
        details: sf?.details ?? null,
        validation: !!options.dryRun,
        ok,
        sfStatus: sf?.sfStatus ?? null,
        jobId: sf?.jobId ?? null,
        org,
      });
    if (deployOk) {
      print.success(options.dryRun ? 'Validation succeeded — no changes applied.' : 'Smart deploy completed successfully.');
      printLines(sfLines(true));
    } else {
      print.error('Smart deploy failed.');
      // sf's message first, then what else it reported: cleaned lines, both.
      const lines = [...sfMessageLines(sf), ...sfLines(false)];
      printLines(lines);
      if (options.aiFix) {
        // What the AI reads is cleaned text (showControlCharsInOutput: the lines kept,
        // colour codes dropped, every other control character in a visible form). When sf
        // was asked for JSON, the first of these that is not empty: the lines printed above
        // followed by sf's stderr, sf's stdout, the error message. When sf printed for
        // people, its output with the failures first. The text becomes an argument of the
        // AI CLI's command line, and a NUL in an argument fails the call.
        const sfReport = lines.map((l) => l.text).join('\n');
        const failureOutput = run.json
          ? showControlCharsInOutput([sfReport, run.stderr].filter(Boolean).join('\n') || run.stdout || run.error?.message)
          : deployFailureText(run);
        // Try the bounded write-capable auto-fix loop first (off unless
        // SFDT_ALLOW_AI_WRITE=1 in the operator's environment, plus an agentic
        // provider — the grant cannot come from the committed config file). It
        // re-validates via dry-run each turn and never deploys.
        const validate = async () => {
          try {
            const r = await execa('sf', buildCmd(true), { all: true });
            return { ok: true, output: showControlCharsInOutput(r.all) };
          } catch (e) {
            return { ok: false, output: deployFailureText({ all: e.all, stdout: e.stdout, stderr: e.stderr, error: e }) };
          }
        };
        // The AI step explains or repairs; it does not decide how the deploy went.
        // An error in it is one line, and the outcome and the exit code stay the deploy's.
        try {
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
            await explainDeployFailure(config, run.error, { projectRoot, org, agent: options.agent, output: failureOutput });
          } else if (loop.fixed) {
            print.success(`AI agent resolved the errors in ${loop.turns.length} turn(s); validation now passes. Review the changes, then re-run the deploy.`);
          } else {
            print.warning(`AI agent could not fix the errors within ${loop.turns.length} turn(s) — review the changes it made.`);
          }
        } catch (aiErr) {
          const warning = aiStepFailureWarning(aiErr);
          print.warning(warning);
          warnings.push(warning);
        }
      }
      process.exitCode = deployExitCode(run, { capture });
    }

    // Deploy advisories (DeployNotification, e.g. ApexApiVersionRetirement):
    // read from this run's own job (`sf project deploy report --job-id`) only
    // when something uses them. A configured gate (deployment.advisories.failOn)
    // fails on a report it cannot read, and when sf gave no job id.
    let read = null;
    let gate = null;
    if (readAdvisories) {
      read = await fetchDeployResult(run.jobId, org);
      const follow = followJobAdvice({
        jobId: run.jobId, unfinished: read.unfinished, message: sf?.message, validation: !!options.dryRun, deletions: !!prep.destructivePath,
      });
      if (follow) {
        print.warning(follow);
        warnings.push(follow);
      }
      gate = evaluateAdvisoryGate(read, failOn);
      if (gate.message) gate.message = showControlCharsInOutput(gate.message);
      if (gate.failed) {
        print.error(gate.message);
        process.exitCode = process.exitCode || 1;
      } else if (gate.message) {
        print.warning(gate.message);
        warnings.push(gate.message);
      }
    }
    const advisories = gate?.advisories ?? [];
    const unread = !!gate && !gate.readable;
    // The reported outcome agrees with the exit status: a failed gate makes it
    // a failure, while `salesforceOk` keeps "Salesforce completed it" apart.
    const gated = deployOutcome(deployOk, gate);

    const result = outcome({
      ok: deployOk,
      sfArgs: run.args,
      sf,
      failure: deployOk ? null : sfDeployFailureReason(sf) || 'Smart deploy failed.',
      advisories: gate,
      gated,
    });
    if (result.jobId) print.info(`${options.dryRun ? 'Validation' : 'Deploy'} job: ${result.jobId}`);
    if (result.quickDeploy.eligible) {
      print.info(`To deploy this validated job without running its tests again: ${result.quickDeploy.command}`);
    }

    // Optional lifecycle notification: push the outcome through the same
    // channels as `sfdt notify deploy-success|deploy-failure`.
    if (options.notify) {
      if (!notificationsConfigured(config)) {
        print.warning('--notify requested but no notification channels are configured — see `sfdt notify --help`.');
      } else {
        const event = gated.ok ? 'deploy-success' : 'deploy-failure';
        const verb = options.dryRun ? 'Validation (check-only)' : 'Smart deploy';
        const ctx = {
          org,
          projectName: config.projectName,
          message: [
            `${verb} of delta ${base}...${head}: ${prep.addCount} additive, ${prep.delCount} destructive component(s), test level ${prep.testLevel}.`,
            formatGateFailureText(gated, { validation: !!options.dryRun }),
            formatAdvisoriesText(advisories, { unread }),
          ].filter(Boolean).join(' '),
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
      ok: gated.ok,
      salesforceOk: gated.salesforceOk,
      advisoryGate: gated.advisoryGate,
      org,
      // The job `sfdt preflight` gates on, its org, and the advisories read here.
      ...(await deployJobRecord(config, { read, jobId: run.jobId, org })),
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
      // Deploy advisories ride in the same sticky comment, after the summary.
      const advisoryMd = advisories.length || unread ? `\n\n${formatAdvisoriesMarkdown(advisories, { blocking: gate.blocking, unread })}` : '';
      const res = await postHostComment(`${renderDeploySummary(summary)}${advisoryMd}`, { cwd: projectRoot, stickyKey: 'deploy' });
      if (res.ok) print.info(`${res.action === 'updated' ? 'Updated' : 'Posted'} the deploy result on the PR.`);
      else print.warning(`Could not post PR comment: ${showControlCharsInOutput(res.error)}`);
    }
    return result;
  } finally {
    // Clean up the temp manifest dir.
    if (prep.tmpDir) await fs.remove(prep.tmpDir).catch(() => {});
  }
}

/** Print the lines sfMessageLines and smartDeployDetailLines built, each at its own level. */
function printLines(lines) {
  for (const { level, text } of lines) print[level](text);
}

/**
 * Emit the `sfdt deploy --smart --json` envelope: the outcome as `result`, or, when
 * it did not pass, an error envelope that keeps the outcome in `data`. The exit
 * code is the one the run already resolved (process.exitCode), not one guessed
 * again from the message. (A validation resolves the same code without --json. A
 * real deploy without --json and --ai-fix captures no sf output, so deployExitCode
 * has less to read there: when sf started no job it can give 1 where this run gives 3.)
 */
function emitSmartDeployJson(outcome, exitCode, warnings = []) {
  if (outcome?.ok) {
    emitJson(outcome, { warnings });
    return;
  }
  const err = new Error(outcome?.failure || 'Smart deploy failed.');
  emitJsonError(err, { data: outcome, exitCode: exitCode || undefined, warnings });
}

/**
 * Run the editable deploy-error prompt over a failed deploy's output to explain
 * the failure and suggest fixes. Read-only tools; pre-gathers nothing extra
 * beyond the captured output (the agentic CLI providers can read the repo).
 * Placeholder-safe when AI is unavailable.
 */
async function explainDeployFailure(config, deployErr, { projectRoot, org, agent, output: given } = {}) {
  if (!config.features?.ai || !(await isAiAvailable(config))) {
    print.info('AI features unavailable — skipping deploy-error explanation.');
    return;
  }
  // The prompt takes the output with its control characters shown (it is an argument
  // of the AI CLI's command line), and of a long one the first part: it says how much it left out.
  const output = clipDeployOutputForAi(
    showControlCharsInOutput(
      given || [deployErr.stdout, deployErr.stderr, deployErr.shortMessage, deployErr.message].filter(Boolean).join('\n'),
    ),
  );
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

/** What the options of the standard deploy (not --smart) set for its script. */
function standardDeployEnv(options) {
  const extraEnv = {};
  // --org names the org for this run. The deploy script reads it as
  // SFDT_TARGET_ORG, ahead of defaultOrg (SFDT_DEFAULT_ORG) and, when
  // interactive, instead of asking. Without --org nothing is set here, so
  // an SFDT_TARGET_ORG the caller exported (the MCP deploy tools do) still
  // reaches the script.
  if (options.org) extraEnv.SFDT_TARGET_ORG = options.org;
  if (options.sourceDir) {
    if (path.isAbsolute(options.sourceDir) || options.sourceDir.includes('..')) {
      throw new Error('--source-dir must be a relative path within the project');
    }
    extraEnv.SFDT_DEPLOY_SOURCE_DIR = options.sourceDir;
  }
  // --tag/--create-pr/--notify are only wired into deployment-assistant.sh's
  // manifest flow; the source-dir flow never reads them — warn instead of
  // silently dropping the request.
  const postDeployFlags = [
    options.tag && '--tag',
    options.createPr && '--create-pr',
    options.notify && '--notify',
  ].filter(Boolean);
  if (postDeployFlags.length && options.sourceDir) {
    print.warning(`${postDeployFlags.join(', ')} ignored with --source-dir — only the standard manifest deploy supports post-deploy tag/PR/notify.`);
  } else {
    if (options.tag) extraEnv.SFDT_TAG_RELEASE = 'true';
    if (options.createPr) extraEnv.SFDT_CREATE_PR = 'true';
    if (options.notify) extraEnv.SFDT_NOTIFY_SLACK = 'true';
  }
  return extraEnv;
}

export function registerDeployCommand(program) {
  program
    .command('deploy')
    .description('Deploy to a Salesforce org (interactive manifest flow, or --smart delta deploy)')
    .option('--skip-preflight', 'Skip pre-deployment preflight checks')
    .option('--dry-run', 'Show what would be executed (smart mode: validate-only)')
    .option('--org <alias>', 'Target org alias for deployment')
    .option('--source-dir <path>', 'Deploy a source directory instead of a manifest (relative to project root)')
    .option('--smart', 'Smart delta deploy: only changed metadata, with smart test selection')
    .option('--delta-base <ref>', 'Base git ref for the smart delta (default: config or "main")')
    .option('--delta-head <ref>', 'Head git ref for the smart delta', 'HEAD')
    .option('--overwrite-manifest <path>', 'Path to package-no-overwrite.xml (overrides config)')
    .option('--prod', 'Treat the target org as production (never downgrade tests)')
    .option('--ai-deps', 'Run AI dependency cleanup on the computed delta before deploying')
    .option('--ai-fix', 'On failure, run AI deploy-error analysis, or the bounded write-capable auto-fix loop when SFDT_ALLOW_AI_WRITE=1 (CLI providers only)')
    .option('--max-turns <n>', 'Max auto-fix iterations (overrides ai.agent.maxTurns)')
    .option('--pr-comment', 'Post the smart-deploy delta + outcome to the current PR (GitHub, GitLab, Azure DevOps or Bitbucket; one comment, updated per run)')
    .option('--agent', 'Non-interactive agent mode (no AI prompts block on input)')
    .option('--tag', 'Tag the release in git (v<version>) after a successful deploy (standard manifest deploy only)')
    .option('--create-pr', 'Create a PR from the current branch to the default branch (via gh) after a successful deploy (standard manifest deploy only)')
    .option('--notify', 'Send the deploy success/failure notification through the configured channels (smart and standard manifest deploys)')
    .option('--json', 'Print the outcome as one JSON envelope on stdout: with --smart the delta, test level, production flag, validation job id and quick-deploy command; without it the operation, org, job id and output of a run without prompts (not with --dry-run)')
    .action(async (options) => {
      if (options.json) {
        // Progress lines go to stderr; stdout carries the one envelope.
        await withConsoleOnStderr(() => (options.smart ? runSmartDeployJson(options) : runStandardDeployJson(options)));
        return;
      }
      let validateOnly = false;
      try {
        // Read SFDT_DRY_RUN first, by the one rule (true/1/yes, false/0/no): a value
        // it does not know throws here, before preflight, a script or sf runs.
        const envDryRunOn = readDryRunEnv();

        const config = await loadConfig();
        const projectRoot = config._projectRoot;
        const orgAlias = options.org || config.defaultOrg;

        // SFDT_DRY_RUN on (MCP, the dashboard, or the caller's environment) means
        // nothing is deployed: smart mode validates.
        const envDryRun = envDryRunOn && !options.dryRun;

        if (options.smart) {
          const inertWarning = smartInertFlagsWarning(options);
          if (inertWarning) print.warning(inertWarning);
          await runSmartDeploy(config, envDryRun ? { ...options, dryRun: true } : options);
          return;
        }

        print.header(`Deploying${options.sourceDir ? ` [${options.sourceDir}]` : ''}${options.dryRun ? ' [dry-run]' : ''}`);

        const extraEnv = standardDeployEnv(options);

        // SFDT_DRY_RUN=true (set by the MCP sfdt_validate tool or the caller's
        // environment) makes deployment-assistant.sh validate instead of deploy: a
        // --source-dir run always, the manifest flow when it is non-interactive (no
        // TTY on stdin, see runScript; the interactive menu refuses to run). Say so
        // rather than reporting a deployment that did or did not happen.
        validateOnly = envDryRun && (!!options.sourceDir || !process.stdin.isTTY);

        // The preflight runs here, after everything the deploy script will be given
        // is known, so that it tests the org the deploy goes to: its org is the
        // SFDT_TARGET_ORG of `extraEnv`, the very value the script below receives.
        // When `extraEnv` names none, both scripts read the same two for themselves:
        // an exported SFDT_TARGET_ORG, or else defaultOrg.
        if (!options.skipPreflight) {
          try {
            await runPreflight(config, { dryRun: options.dryRun, org: extraEnv.SFDT_TARGET_ORG });
          } catch (prefErr) {
            print.error(`Preflight failed — aborting deploy: ${prefErr.message}`);
            process.exitCode = resolveExitCode(prefErr);
            return;
          }
        }

        const deployStart = Date.now();
        const deployResult = await runScript('core/deployment-assistant.sh', config, {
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
        // On the smart path the message can be what a child process wrote (git, the AI CLI).
        const message = options.smart ? showControlCharsInOutput(err?.message) : err.message;
        print.error(
          err?.code === 'SFDT_DRY_RUN_INVALID' ? err.message : `${validateOnly ? 'Validation' : 'Deployment'} failed: ${message}`,
        );
        process.exitCode = resolveExitCode(err);
      }
    });
}

/** `sfdt deploy --json` without --smart. */
async function runStandardDeployJson(options) {
  try {
    const config = await loadConfig();
    emitJson(await runScriptDeployJson(config, options, standardDeployEnv(options)));
  } catch (err) {
    emitJsonError(err, { data: err.data, exitCode: err.data ? err.exitCode : undefined });
  }
}

/** `sfdt deploy --smart --json`: the same run as `--smart`, reported as one envelope. */
async function runSmartDeployJson(options) {
  // The warning a run without --json prints goes into the envelope's `warnings`.
  const inertWarning = smartInertFlagsWarning(options);
  const warnings = inertWarning ? [inertWarning] : [];
  try {
    // Without --agent the AI CLI runs interactively on this terminal, and would
    // write beside the one envelope on stdout.
    if ((options.aiFix || options.aiDeps) && !options.agent) {
      throw new Error('--json with --ai-fix or --ai-deps needs --agent, so the AI runs non-interactively and stdout keeps only the envelope.');
    }
    const envDryRun = readDryRunEnv() && !options.dryRun;
    const config = await loadConfig();
    // Printed too, for the person watching: with --json that is stderr.
    if (inertWarning) print.warning(inertWarning);
    const opts = envDryRun ? { ...options, dryRun: true } : options;
    // A warning about the run itself (a failed AI step) joins them.
    const result = await runSmartDeploy(config, opts, { warnings });
    emitSmartDeployJson(result, process.exitCode, warnings);
  } catch (err) {
    if (warnings.length) emitJsonError(err, { warnings });
    else emitJsonError(err);
  }
}

// Exported for reuse/testing.
export { runSmartDeploy, explainDeployFailure };
