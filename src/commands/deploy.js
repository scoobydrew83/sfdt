import path from 'path';
import fs from 'fs-extra';
import { execa } from '../lib/exec.js';
import { loadConfig } from '../lib/config.js';
import { runScript } from '../lib/script-runner.js';
import { readDryRunEnv } from '../lib/dry-run-env.js';
import { print, emitJson, emitJsonError, withConsoleOnStderr } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { showControlCharsInOutput } from '../lib/control-chars.js';
import { runTerminalDeploy } from '../lib/deploy-terminal.js';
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
import { isAiAvailable } from '../lib/ai.js';
import { askAi, printAiAnswer } from '../lib/ai-answer.js';
import { getPrompt } from '../lib/prompts.js';
import { runFixLoop } from '../lib/agent-loop.js';
import { postHostComment } from '../lib/pr-comment.js';
import { renderDeploySummary, saveSummarySnapshot } from '../lib/pr-summary.js';
import { dispatch, notificationsConfigured } from '../lib/notifier.js';
import { isProductionOrg } from '../lib/org-facts.js';
import { resolveOverwriteGuardMode, runOverwriteGuard, recordDeploySync } from '../lib/overwrite-guard.js';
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
import { agentFlagsUsageError } from '../lib/agent-release-actions.js';
import { prepareAgentRelease, finishAgentRelease, agentReleaseSummary, AGENT_CHECKS_BLOCKED } from '../lib/agent-release.js';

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
  // GUARD(test: test/commands/deploy.test.js::--json captures the preflight output instead of letting it reach stdout): script output on stdout corrupts --json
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
  // GUARD(test: test/commands/deploy-smart-org-kind.test.js::I130: an org that cannot be asked: the run says on stderr that it could not): unknown org kind must count as production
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
  resolveOverwriteGuardMode(config, options);

  if (!options.skipPreflight) {
    try {
      await runPreflight(config, { dryRun: options.dryRun, json: options.json, org });
    } catch (prefErr) {
      // GUARD(test: test/commands/deploy.test.js::U006: an error message from a child process on the smart path): control characters in a preflight error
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

  for (const warning of prep.warnings ?? []) {
    print.warning(warning);
    warnings.push(warning);
  }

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

    const release = await prepareAgentRelease({ config, org, prep, options });
    if (release?.blocked) {
      process.exitCode = 1;
      return outcome({ ok: false, failure: AGENT_CHECKS_BLOCKED, agents: await finishAgentRelease(release, { config, org, options }) });
    }

    if (options.aiDeps && config.features?.ai && (await isAiAvailable(config))) {
      print.header('AI Dependency Cleanup');
      const manifestXml = await fs.readFile(prep.manifestPath, 'utf-8');
      const manifestPrompt = await getPrompt('manifest-dependency', config._configDir);
      const run = await askAi(manifestPrompt + manifestXml, {
        config,
        allowedTools: ['Read', 'Grep', 'Glob'],
        cwd: projectRoot,
        aiEnabled: true,
        interactive: !options.agent,
      });
      showAiAdvice(run, warnings);
    }

    const guard = await runOverwriteGuard({ config, org, prep, options });
    if (guard.blocked) {
      process.exitCode = 1;
      return outcome({ ok: false, failure: 'Overwrite guard (block): deploy stopped, nothing was deployed.' });
    }

    const buildCmd = (checkOnly) => buildSmartDeployArgs(prep, org, { checkOnly });

    // GUARD(test: test/commands/deploy-advisories.test.js::G03: smart deploy does not read the report when nothing uses advisories): most recent job may belong to another org
    const failOn = config.deployment?.advisories?.failOn ?? [];
    const readAdvisories = !!(options.prComment || options.notify || failOn.length);
    const capture = !!options.aiFix;

    const run = await runDeploy(buildCmd(!!options.dryRun), { needJobId: readAdvisories, capture, json: !!options.json });
    const { ok: deployOk, sf } = run;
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
      if (!options.dryRun && guard.mode !== 'off') await recordDeploySync({ config, org, prep });
    } else {
      print.error('Smart deploy failed.');
      const lines = [...sfMessageLines(sf), ...sfLines(false)];
      printLines(lines);
      if (options.aiFix) {
        // GUARD(test: test/commands/deploy.test.js::U006: --ai-fix hands the AI a failed validation's text with every control): NUL in an argument fails the AI CLI call
        const sfReport = lines.map((l) => l.text).join('\n');
        const failureOutput = run.json
          ? showControlCharsInOutput([sfReport, run.stderr].filter(Boolean).join('\n') || run.stdout || run.error?.message)
          : deployFailureText(run);
        // GUARD(test: test/lib/agent-loop.test.js::does not run without the environment grant, however the config file is written): write grant must come only from the operator's environment
        const validate = async () => {
          try {
            const r = await execa('sf', buildCmd(true), { all: true });
            return { ok: true, output: showControlCharsInOutput(r.all) };
          } catch (e) {
            return { ok: false, output: deployFailureText({ all: e.all, stdout: e.stdout, stderr: e.stderr, error: e }) };
          }
        };
        // GUARD(test: test/commands/deploy.test.js::U006: an error from the AI step of --ai-fix): AI step error must not change the deploy's exit code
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
            await explainDeployFailure(config, run.error, { projectRoot, org, agent: options.agent, output: failureOutput, warnings });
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

    // GUARD(test: test/commands/deploy-advisories.test.js::G03: smart deploy fails a configured gate when the deploy report cannot be read): a gate that cannot read its report must fail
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
    // GUARD(test: test/commands/deploy-advisories.test.js::G03: with --json the envelope agrees with the gate): reported outcome must agree with exit status
    const gated = deployOutcome(deployOk, gate);

    const agents = await finishAgentRelease(release, { config, org, options, deployed: gated.ok, gated });
    if (agents?.failure) process.exitCode = process.exitCode || 1;
    const runOk = gated.ok && !agents?.failure;

    const result = outcome({
      ok: deployOk,
      sfArgs: run.args,
      sf,
      failure: deployOk ? null : sfDeployFailureReason(sf) || 'Smart deploy failed.',
      advisories: gate,
      gated,
      agents,
    });
    if (result.jobId) print.info(`${options.dryRun ? 'Validation' : 'Deploy'} job: ${result.jobId}`);
    if (result.quickDeploy.eligible) {
      print.info(`To deploy this validated job without running its tests again: ${result.quickDeploy.command}`);
    }

    if (options.notify) {
      if (!notificationsConfigured(config)) {
        print.warning('--notify requested but no notification channels are configured — see `sfdt notify --help`.');
      } else {
        const event = runOk ? 'deploy-success' : 'deploy-failure';
        const verb = options.dryRun ? 'Validation (check-only)' : 'Smart deploy';
        const ctx = {
          org,
          projectName: config.projectName,
          message: [
            `${verb} of delta ${base}...${head}: ${prep.addCount} additive, ${prep.delCount} destructive component(s), test level ${prep.testLevel}.`,
            formatGateFailureText(gated, { validation: !!options.dryRun }),
            formatAdvisoriesText(advisories, { unread }),
            agents?.failure,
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

    const summary = {
      validation: !!options.dryRun,
      ok: runOk,
      salesforceOk: gated.salesforceOk,
      advisoryGate: gated.advisoryGate,
      ...agentReleaseSummary(agents),
      org,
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
      const advisoryMd = advisories.length || unread ? `\n\n${formatAdvisoriesMarkdown(advisories, { blocking: gate.blocking, unread })}` : '';
      const res = await postHostComment(`${renderDeploySummary(summary)}${advisoryMd}`, { cwd: projectRoot, stickyKey: 'deploy' });
      if (res.ok) print.info(`${res.action === 'updated' ? 'Updated' : 'Posted'} the deploy result on the PR.`);
      else print.warning(`Could not post PR comment: ${showControlCharsInOutput(res.error)}`);
    }
    return result;
  } finally {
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
async function explainDeployFailure(config, deployErr, { projectRoot, org, agent, output: given, warnings = [] } = {}) {
  if (!config.features?.ai || !(await isAiAvailable(config))) {
    print.info('AI features unavailable — skipping deploy-error explanation.');
    return;
  }
  // GUARD(test: test/commands/deploy.test.js::explainDeployFailure sends the AI no NUL): control characters and unbounded output in an AI prompt
  const output = clipDeployOutputForAi(
    showControlCharsInOutput(
      given || [deployErr.stdout, deployErr.stderr, deployErr.shortMessage, deployErr.message].filter(Boolean).join('\n'),
    ),
  );
  const prompt = await getPrompt('deploy-error', config._configDir);
  print.header('AI Deploy-Error Analysis');
  const run = await askAi(`${prompt}\n\nTARGET ORG: ${org}\n\nDEPLOYMENT OUTPUT:\n${output}`, {
    config,
    allowedTools: ['Read', 'Grep', 'Glob'],
    cwd: projectRoot,
    aiEnabled: true,
    interactive: !agent,
  });
  if (run.error) throw run.error;
  showAiAdvice(run, warnings);
}

function showAiAdvice(run, warnings) {
  printAiAnswer(run);
  if (!run.problem) return;
  print.warning(run.problem);
  warnings.push(run.problem);
}

/** What the options of the standard deploy (not --smart) set for its script. */
function standardDeployEnv(options) {
  const extraEnv = {};
  // GUARD(test: test/commands/deploy.test.js::leaves SFDT_TARGET_ORG alone without --org, so an exported value): exported SFDT_TARGET_ORG must survive without --org
  if (options.org) extraEnv.SFDT_TARGET_ORG = options.org;
  if (options.sourceDir) {
    if (path.isAbsolute(options.sourceDir) || options.sourceDir.includes('..')) {
      throw new Error('--source-dir must be a relative path within the project');
    }
    extraEnv.SFDT_DEPLOY_SOURCE_DIR = options.sourceDir;
  }
  // GUARD(test: test/commands/deploy.test.js::warns and leaves env unset when --tag/--create-pr/--notify are combined with): flags silently dropped with --source-dir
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
    .option('--publish-agents', 'Smart mode: after a successful deploy, publish each changed draft AiAuthoringBundle (sf agent publish authoring-bundle --skip-retrieve)')
    .option('--activate-agents', 'Smart mode: after a successful deploy, activate the highest version deployed or published for each agent (sf agent activate)')
    .option('--json', 'Print the outcome as one JSON envelope on stdout: with --smart the delta, test level, production flag, validation job id and quick-deploy command; without it the operation, org, job id and output of a run without prompts (not with --dry-run)')
    .action(async (options) => {
      if (options.json) {
        // GUARD(test: test/commands/deploy-ai-fix-stub-cli.test.js::U006: with --json the run is one document): progress on stdout corrupts --json
        await withConsoleOnStderr(() => (options.smart ? runSmartDeployJson(options) : runStandardDeployJson(options)));
        return;
      }
      let validateOnly = false;
      try {
        const usage = agentFlagsUsageError(options);
        if (usage) throw usage;
        // GUARD(test: test/commands/deploy.test.js::U002: an unrecognised SFDT_DRY_RUN value stops sfdt deploy before preflight, a): bad SFDT_DRY_RUN must stop before anything runs
        const envDryRunOn = readDryRunEnv();

        const config = await loadConfig();
        const orgAlias = options.org || config.defaultOrg;

        // GUARD(test: test/commands/deploy.test.js::U002: reports a validation, not a deployment, and writes no deploy log): SFDT_DRY_RUN must never deploy
        const envDryRun = envDryRunOn && !options.dryRun;

        if (options.smart) {
          const inertWarning = smartInertFlagsWarning(options);
          if (inertWarning) print.warning(inertWarning);
          await runSmartDeploy(config, envDryRun ? { ...options, dryRun: true } : options);
          return;
        }

        print.header(`Deploying${options.sourceDir ? ` [${options.sourceDir}]` : ''}${options.dryRun ? ' [dry-run]' : ''}`);

        const extraEnv = standardDeployEnv(options);

        // GUARD(test: test/commands/deploy.test.js::U002: reports a validation, not a deployment, and writes no deploy log): a validation must not be reported as a deployment
        validateOnly = envDryRun && (!!options.sourceDir || !process.stdin.isTTY);

        // GUARD(test: test/commands/deploy.test.js::preflight and the deploy script receive the same --org): preflight must test the org being deployed to
        if (!options.skipPreflight) {
          try {
            await runPreflight(config, { dryRun: options.dryRun, org: extraEnv.SFDT_TARGET_ORG });
          } catch (prefErr) {
            print.error(`Preflight failed — aborting deploy: ${prefErr.message}`);
            process.exitCode = resolveExitCode(prefErr);
            return;
          }
        }

        await runTerminalDeploy(config, { org: orgAlias, env: extraEnv, dryRun: options.dryRun, validateOnly });

        if (validateOnly) {
          print.success('Validation completed — no changes applied.');
          return;
        }

        print.success(options.dryRun ? 'Dry-run complete — no changes made.' : 'Deployment completed successfully.');
      } catch (err) {
        // GUARD(test: test/commands/deploy.test.js::U006: an error message from a child process on the smart path): control characters from child processes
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
    const usage = agentFlagsUsageError(options);
    if (usage) throw usage;
    const config = await loadConfig();
    emitJson(await runScriptDeployJson(config, options, standardDeployEnv(options)));
  } catch (err) {
    emitJsonError(err, { data: err.data, exitCode: err.data ? err.exitCode : undefined });
  }
}

/** `sfdt deploy --smart --json`: the same run as `--smart`, reported as one envelope. */
async function runSmartDeployJson(options) {
  const inertWarning = smartInertFlagsWarning(options);
  const warnings = inertWarning ? [inertWarning] : [];
  try {
    // GUARD(test: test/commands/deploy.test.js::U176: --json with --ai-fix or --ai-deps and no --agent is refused before): interactive AI would write beside the envelope
    if ((options.aiFix || options.aiDeps) && !options.agent) {
      throw new Error('--json with --ai-fix or --ai-deps needs --agent, so the AI runs non-interactively and stdout keeps only the envelope.');
    }
    const envDryRun = readDryRunEnv() && !options.dryRun;
    const config = await loadConfig();
    if (inertWarning) print.warning(inertWarning);
    const opts = envDryRun ? { ...options, dryRun: true } : options;
    const result = await runSmartDeploy(config, opts, { warnings });
    emitSmartDeployJson(result, process.exitCode, warnings);
  } catch (err) {
    if (warnings.length) emitJsonError(err, { warnings });
    else emitJsonError(err);
  }
}

export { runSmartDeploy, explainDeployFailure };
