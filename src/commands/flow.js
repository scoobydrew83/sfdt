import path from 'path';
import fs from 'fs-extra';
import chalk from 'chalk';
import ora from 'ora';
import { describeFlowOrder, describeGroupOrder } from '@sfdt/flow-core';
import { loadConfig } from '../lib/config.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { emitJson, emitJsonError } from '../lib/output.js';
import { runFlowScan, runFlowConflicts, runFlowMap } from '../lib/flow-analyzer.js';
import {
  FLOW_SCAN_SEVERITIES,
  evaluateFlowScanGate,
  flowScanGateWarnings,
  parseFlowScanGateOptions,
} from '../lib/flow-scan-gate.js';
import { assertOwnFile } from '../lib/safe-path.js';

function printGate(gate) {
  if (!gate) return;
  if (gate.passed) {
    console.log(
      gate.checked > 0
        ? chalk.green(`\n✓ Every flow passed the flow scan gate (${gate.checked} checked)`)
        : chalk.dim('\nNo active flows to gate'),
    );
    return;
  }
  if (gate.failures.length > 0) {
    console.error(chalk.red(`\n✖ ${gate.failures.length} flow(s) failed the flow scan gate:`));
    for (const f of gate.failures) {
      console.error(chalk.red(`  ${String(f.overallScore ?? '-').padStart(3)}  ${f.label}: ${f.reasons.join('; ')}`));
    }
  }
  if (gate.unchecked.length > 0) {
    const n = gate.unchecked.length;
    const head =
      gate.checked === 0
        ? `No flow could be read, so the flow scan gate fails (${n} unread)`
        : `${n} flow${n === 1 ? '' : 's'} could not be read, so the flow scan gate fails`;
    console.error(chalk.red(`\n✖ ${head}: ${gate.unchecked.join(', ')}`));
    console.error(chalk.dim('  See the report\'s errors list for why each read failed.'));
  }
}

function versionList(versions) {
  return `version${versions.length === 1 ? '' : 's'} ${versions.join(', ')}`;
}

/**
 * What the map knows about a flow's Flow tests, in words. `tests` is the
 * flow's `flows[].tests`; results and coverage from a version other than the
 * active one are named as such, never shown as the active version's.
 */
function testLabel(tests, hasTests) {
  if (!tests) return hasTests === false ? chalk.yellow('no Flow tests') : chalk.dim('tests unknown');
  if (tests.count === 0) return chalk.yellow('no Flow tests');
  const active = tests.activeVersion;
  const activeName = active === null || active === undefined ? 'the active version' : `the active version ${active}`;
  const unknown = tests.unknown ?? [];
  const parts = [];
  if (tests.coverage) parts.push(`${tests.coverage.percent}% of elements`);
  else if (tests.staleCoverageVersions?.length) parts.push(`coverage only on ${versionList(tests.staleCoverageVersions)}, not ${activeName}`);
  else if (!unknown.includes('coverage')) parts.push(`no coverage on ${activeName}`);
  for (const name of tests.staleResults ?? []) {
    parts.push(`newest result of ${name} ran on version ${tests.latestResultVersions?.[name]}, not ${activeName}`);
  }
  if (unknown.includes('results')) parts.push('results unknown');
  if (unknown.includes('resultVersions')) parts.push('version of the newest results unknown');
  if (unknown.includes('coverage')) parts.push('coverage unknown');
  const current = tests.coverage && !tests.staleResults?.length && unknown.length === 0;
  return (current ? chalk.green : chalk.yellow)(`tested, ${parts.join('; ')}`);
}

function printFlowMap(output) {
  const { summary } = output;
  const testsOf = new Map((output.flows ?? []).map((f) => [f.apiName, f.tests]));
  console.log(
    chalk.bold(
      `\n${summary.activeFlows} active flow(s) · ${summary.recordTriggeredGroups} record-triggered group(s) · ${summary.scheduledFlows} scheduled`,
    ),
  );
  for (const group of output.recordTriggered) {
    console.log('');
    console.log(chalk.bold(`${group.objectApiName} · ${group.timing}`));
    for (const f of group.flows) {
      const order = f.triggerOrder === null ? '   -' : String(f.triggerOrder).padStart(4);
      let issue = '';
      if (f.orderIssue === 'unset') issue = chalk.red(' no trigger order');
      if (f.orderIssue === 'duplicate') issue = chalk.red(' same trigger order as another flow');
      console.log(`  ${order}  ${f.apiName} (${f.event ?? 'unknown event'})${issue}  ${testLabel(testsOf.get(f.apiName), f.hasTests)}`);
    }
  }
  if (output.scheduled.length > 0) {
    console.log(chalk.bold("\nScheduled (next run on the wall clock of the org's time zone)"));
    for (const f of output.scheduled) {
      let next = f.nextRun ? `${f.nextRun}${f.timeZone ? ` (${f.timeZone})` : ''}` : chalk.dim('no further run');
      if (f.nextRunStatus === 'unknown') next = chalk.yellow('next run unknown');
      console.log(`  ${f.label} · ${f.frequency ?? 'unknown'} · ${next}  ${testLabel(testsOf.get(f.apiName), f.hasTests)}`);
    }
  }
  if (summary.testDataAvailable) {
    console.log(chalk.dim(`\n${summary.flowsWithTests} flow(s) with Flow tests, ${summary.flowsWithoutTests} without`));
  }
  if (output.errors.length > 0) {
    console.log(chalk.yellow(`\n${output.errors.length} read error(s); see the report's errors list`));
  }
}

function entryCriteriaLabel(flow) {
  if (flow.entryCriteriaSummary) return chalk.dim(flow.entryCriteriaSummary);
  if (flow.entryCriteriaRead === false) return chalk.yellow('entry criteria not read');
  return chalk.red('no entry criteria');
}

function printFlowConflicts(output) {
  const unplaced = output.unplacedFlows ?? [];
  if (output.totalGroups === 0) {
    const scope = unplaced.length > 0 ? ' among the flows that could be read' : '';
    console.log(chalk.dim(`No record-triggered conflicts detected${scope}.`));
  }
  for (const group of output.groups) {
    console.log('');
    console.log(chalk.bold(`${group.objectApiName} · ${group.triggerTiming} · ${group.triggerEvent}`));
    for (const f of group.flows) {
      const order = describeFlowOrder(f);
      const shown = f.orderIssue ? chalk.yellow(order) : order;
      const name = f.label === f.apiName ? f.label : `${f.label} (${f.apiName})`;
      console.log(`  ${name.padEnd(40)} ${shown}  ${entryCriteriaLabel(f)}`);
    }
    console.log(`  ${(group.flagged ? chalk.yellow : chalk.dim)(describeGroupOrder(group))}`);
  }
  if (unplaced.length > 0) {
    console.log(
      chalk.yellow(
        `\n${unplaced.length} flow(s) could not be compared, so a group may be missing one: ${unplaced.join(', ')}`,
      ),
    );
  }
}

export function registerFlowCommand(program) {
  const flow = program
    .command('flow')
    .description('Flow-specific analyses (CLI uses @sfdt/flow-core, matching the Chrome extension)');

  flow
    .command('scan')
    .description('Run flow-core health analysis on every Flow with an active version')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--output <file>', 'Write report to this path (default: logs/flow-scan-latest.json)')
    .option('--json', 'Emit the report to stdout instead of writing a file')
    .option(
      '--fail-on <severity>',
      `Exit 1 when a flow has an issue of this severity or higher (${FLOW_SCAN_SEVERITIES.join(', ')})`,
    )
    .option('--min-score <score>', 'Exit 1 when a flow scores below this (0-100)')
    .action(async (options) => {
      const jsonMode = !!options.json;
      try {
        const gateOptions = parseFlowScanGateOptions(options);
        const config = await loadConfig();
        const orgAlias = options.org ?? config.defaultOrg;
        if (!orgAlias) {
          throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
        }
        const logDir = config.logDir ?? path.join(config._projectRoot, 'logs');
        const outPath = options.output
          ? path.resolve(options.output)
          : path.join(logDir, 'flow-scan-latest.json');

        const spinner = jsonMode
          ? null
          : ora(`Listing FlowDefinitions in ${orgAlias}…`).start();
          
        const currentApiVersion = config.sourceApiVersion;
        const scan = await runFlowScan(orgAlias, currentApiVersion);
        const gate = evaluateFlowScanGate(scan, gateOptions);
        const output = gate ? { ...scan, gate } : scan;

        spinner?.succeed(`Analysed ${output.totalFlows} Flow${output.totalFlows === 1 ? '' : 's'}`);

        const gateWarnings = flowScanGateWarnings(gate);
        if (gate && !gate.passed) process.exitCode = 1;

        if (jsonMode) {
          emitJson(output, { warnings: gateWarnings });
          return;
        }
        if (!options.output) assertOwnFile(outPath);
        await fs.ensureDir(path.dirname(outPath));
        await fs.writeJson(outPath, output, { spaces: 2 });
        console.log(chalk.green(`\nReport written to ${outPath}`));
        console.log(
          chalk.bold(
            `${output.totalFlows} flow${output.totalFlows === 1 ? '' : 's'} analysed · avg score ${output.averageScore ?? 'n/a'} · ${output.totalErrors} error${output.totalErrors === 1 ? '' : 's'}`,
          ),
        );
        if (output.reports.length > 0) {
          console.log(chalk.dim('\nWorst offenders:'));
          for (const r of output.reports.slice(0, 5)) {
            console.log(`  ${r.overallScore.toString().padStart(3)}  ${r.rating.padEnd(10)} ${r.label}`);
          }
        }
        printGate(gate);
      } catch (err) {
        if (jsonMode) {
          emitJsonError(err);
        } else {
          console.error(chalk.red(`flow scan failed: ${err.message}`));
          process.exitCode = resolveExitCode(err);
        }
      }
    });

  flow
    .command('map')
    .description(
      'Map record-triggered flows per object and timing with their trigger order, scheduled flows with their next run, and Flow tests per flow',
    )
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--output <file>', 'Write report to this path (default: logs/flow-map-latest.json)')
    .option('--json', 'Emit the report to stdout instead of writing a file')
    .action(async (options) => {
      const jsonMode = !!options.json;
      try {
        const config = await loadConfig();
        const orgAlias = options.org ?? config.defaultOrg;
        if (!orgAlias) {
          throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
        }
        const logDir = config.logDir ?? path.join(config._projectRoot, 'logs');
        const outPath = options.output
          ? path.resolve(options.output)
          : path.join(logDir, 'flow-map-latest.json');

        const spinner = jsonMode ? null : ora(`Mapping flows in ${orgAlias}…`).start();
        const output = await runFlowMap(orgAlias);
        spinner?.succeed(`Mapped ${output.summary.activeFlows} active Flow${output.summary.activeFlows === 1 ? '' : 's'}`);

        if (jsonMode) {
          emitJson(output);
          return;
        }
        if (!options.output) assertOwnFile(outPath);
        await fs.ensureDir(path.dirname(outPath));
        await fs.writeJson(outPath, output, { spaces: 2 });
        console.log(chalk.green(`\nReport written to ${outPath}`));
        printFlowMap(output);
      } catch (err) {
        if (jsonMode) {
          emitJsonError(err);
        } else {
          console.error(chalk.red(`flow map failed: ${err.message}`));
          process.exitCode = resolveExitCode(err);
        }
      }
    });

  flow
    .command('conflicts')
    .description('List record-triggered Flows that fire on the same object + timing + event, in trigger order')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--output <file>', 'Write report to this path (default: logs/flow-conflicts-latest.json)')
    .option('--json', 'Emit the report to stdout instead of writing a file')
    .action(async (options) => {
      const jsonMode = !!options.json;
      try {
        const config = await loadConfig();
        const orgAlias = options.org ?? config.defaultOrg;
        if (!orgAlias) {
          throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
        }
        const logDir = config.logDir ?? path.join(config._projectRoot, 'logs');
        const outPath = options.output
          ? path.resolve(options.output)
          : path.join(logDir, 'flow-conflicts-latest.json');

        const spinner = jsonMode ? null : ora(`Listing FlowDefinitions in ${orgAlias}…`).start();
        const output = await runFlowConflicts(orgAlias);
        
        spinner?.succeed(
          `Found ${output.totalGroups} group${output.totalGroups === 1 ? '' : 's'} of overlapping flows, ${output.flaggedGroups} with trigger order not fully set or known`,
        );

        if (jsonMode) {
          emitJson(output);
          return;
        }
        if (!options.output) assertOwnFile(outPath);
        await fs.ensureDir(path.dirname(outPath));
        await fs.writeJson(outPath, output, { spaces: 2 });
        console.log(chalk.green(`\nReport written to ${outPath}`));
        printFlowConflicts(output);
      } catch (err) {
        if (jsonMode) {
          emitJsonError(err);
        } else {
          console.error(chalk.red(`flow conflicts failed: ${err.message}`));
          process.exitCode = resolveExitCode(err);
        }
      }
    });
}
