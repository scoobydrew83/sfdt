import path from 'path';
import chalk from 'chalk';
import ora from 'ora';
import { loadConfig } from '../lib/config.js';
import {
  startTrace,
  stopTrace,
  listTraceFlags,
  listLogs,
  getLog,
  watchLogs,
  runAnonymous,
  DEFAULT_DEBUG_LEVEL,
} from '../lib/apex-runner.js';
import { captureApex } from '../lib/apex-capture.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { emitJson, emitJsonError } from '../lib/output.js';
import { outliveWriteErrors } from '../lib/terminal-shield.js';

function resolveOrg(config, options) {
  const org = options.org ?? config.defaultOrg;
  if (!org) throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
  return org;
}

/** Shared action wrapper: config + org resolution, spinner, envelope/errors. */
function makeAction(label, fn, { spin = true } = {}) {
  return async (...cliArgs) => {
    // GUARD(test: test/commands/apex.test.js::passes --user, --duration, --level and --org through): Commander appends (options, command) to handler args
    const options = cliArgs[cliArgs.length - 2];
    const positionals = cliArgs.slice(0, -2);
    const jsonMode = !!options.json;
    try {
      const config = await loadConfig();
      const org = resolveOrg(config, options);
      const spinner = jsonMode || !spin ? null : ora(`${label} (${org})…`).start();
      let result;
      try {
        result = await fn(org, options, ...positionals, config, cliArgs[cliArgs.length - 1]);
        spinner?.succeed(`${label} — done`);
      } catch (err) {
        spinner?.fail(`${label} failed`);
        throw err;
      }
      if (jsonMode) {
        emitJson(result.payload ?? result, result.envelope);
      } else if (result?.print) {
        result.print();
      } else {
        console.log(`\n${JSON.stringify(result.payload ?? result, null, 2)}`);
      }
      if (result?.exitCode) process.exitCode = result.exitCode;
    } catch (err) {
      if (jsonMode) {
        emitJsonError(err);
      } else {
        console.error(chalk.red(`${label} failed: ${err.message}`));
        process.exitCode = resolveExitCode(err);
      }
    }
  };
}

/** Read piped Apex code from stdin (apex run without --file). */
async function readStdin() {
  let code = '';
  for await (const chunk of process.stdin) code += chunk;
  return code;
}

export function registerApexCommand(program) {
  const apex = program
    .command('apex')
    .description('Apex observability — trace flags, debug log retrieve/watch, Anonymous Apex execution (complements `sfdt test`)');

  const trace = apex.command('trace').description('Manage Apex debug trace flags (sf apex trace; the Tooling API for a class or trigger, and for a CLI without that command)');

  const CODE_FLAG_NOTE =
    'A trace flag for a class or trigger sets the log levels of that code. It writes no log of its own: a user trace flag is still needed to get a log.';

  trace
    .command('start')
    .description(`Start a USER_DEBUG trace flag for a user, or a CLASS_TRACING flag for one Apex class or trigger (creates the sfdt debug level on demand). ${CODE_FLAG_NOTE}`)
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--user <username>', 'Username to trace (defaults to the authenticated user)')
    .option('--class <name>', 'Set the log levels of this Apex class, in place of tracing a user')
    .option('--trigger <name>', 'Set the log levels of this Apex trigger, in place of tracing a user')
    .option('--duration <minutes>', 'Trace window in minutes (max 1440 = 24 h)', '60')
    .option('--level <developerName>', `DebugLevel DeveloperName (default: ${DEFAULT_DEBUG_LEVEL}, created if missing)`)
    .option('--json', 'Emit structured JSON to stdout')
    .action(
      makeAction('Start trace flag', async (org, options) => {
        const payload = await startTrace(org, {
          user: options.user,
          className: options.class,
          triggerName: options.trigger,
          durationMinutes: Number(options.duration),
          debugLevel: options.level ?? DEFAULT_DEBUG_LEVEL,
        });
        return {
          payload,
          print: () => {
            const code = payload.class ? `class ${payload.class}` : payload.trigger ? `trigger ${payload.trigger}` : null;
            console.log(chalk.green(`\nTrace flag ${payload.traceFlagId} active for ${chalk.bold(code ?? payload.user)}`));
            console.log(chalk.dim(`  Debug level: ${payload.debugLevel}${payload.debugLevelCreated ? ' (created)' : ''}`));
            console.log(chalk.dim(`  Expires:     ${payload.expirationDate}`));
            if (code) console.log(chalk.dim(`  ${CODE_FLAG_NOTE}`));
          },
        };
      }),
    );

  trace
    .command('list')
    .description('List trace flags in the org (read-only)')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--json', 'Emit structured JSON to stdout')
    .action(
      makeAction('List trace flags', async (org) => {
        const payload = await listTraceFlags(org);
        return {
          payload,
          print: () => {
            if (payload.traceFlags.length === 0) {
              console.log(chalk.yellow('\nNo trace flags found.'));
              return;
            }
            console.log('');
            for (const t of payload.traceFlags) {
              const state = t.active ? chalk.green('ACTIVE ') : chalk.dim('expired');
              console.log(`${state} ${t.id}  ${t.logType.padEnd(11)} level=${t.debugLevel ?? '?'}  until ${t.expirationDate ?? '?'}`);
            }
          },
        };
      }),
    );

  trace
    .command('stop')
    .description('Delete USER_DEBUG trace flags for a user (or --all for every user), or the CLASS_TRACING flags of one Apex class or trigger')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--user <username>', 'Username whose flags to delete (defaults to the authenticated user)')
    .option('--all', 'Delete every USER_DEBUG trace flag in the org')
    .option('--class <name>', 'Delete the CLASS_TRACING flags of this Apex class only')
    .option('--trigger <name>', 'Delete the CLASS_TRACING flags of this Apex trigger only')
    .option('--json', 'Emit structured JSON to stdout')
    .action(
      makeAction('Stop trace flags', async (org, options) => {
        const payload = await stopTrace(org, {
          user: options.user,
          all: !!options.all,
          className: options.class,
          triggerName: options.trigger,
        });
        return {
          payload,
          print: () => {
            const target = payload.class ? `class ${payload.class}` : payload.trigger ? `trigger ${payload.trigger}` : payload.user;
            console.log(chalk.green(`\nDeleted ${payload.deleted} trace flag(s)${target ? ` for ${target}` : ''}.`));
          },
        };
      }),
    );

  const logs = apex.command('logs').description('Retrieve and watch Apex debug logs (read-only)');

  logs
    .command('list')
    .description('List recent debug logs (newest first)')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--limit <n>', 'Maximum logs to return', '20')
    .option('--user <name>', 'Only logs generated by this user (display name)')
    .option('--json', 'Emit structured JSON to stdout')
    .action(
      makeAction('List debug logs', async (org, options) => {
        const payload = await listLogs(org, { limit: Number(options.limit), user: options.user });
        return {
          payload,
          print: () => {
            if (payload.logs.length === 0) {
              console.log(chalk.yellow('\nNo debug logs found — start a trace flag first (`sfdt apex trace start`).'));
              return;
            }
            console.log('');
            for (const l of payload.logs) {
              console.log(`${l.id}  ${String(l.startTime ?? '').padEnd(24)} ${String(l.status ?? '').padEnd(10)} ${l.operation ?? ''} (${l.user ?? '?'}, ${l.lengthBytes ?? '?'} B)`);
            }
            console.log(chalk.dim(`\n${payload.logs.length} of ${payload.total} log(s)`));
          },
        };
      }),
    );

  logs
    .command('get <logId>')
    .description('Retrieve one debug log body (print, or save raw with --output)')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--output <file>', 'Write the raw log body to a file')
    .option('--json', 'Emit structured JSON to stdout')
    .action(
      makeAction('Get debug log', async (org, options, logId) => {
        const payload = await getLog(org, logId, { outputFile: options.output });
        return {
          payload,
          print: () => {
            if (payload.outputFile) {
              console.log(chalk.green(`\nLog ${payload.id} (${payload.lengthBytes} B) written to ${payload.outputFile}`));
            } else {
              console.log(payload.log);
            }
          },
        };
      }),
    );

  logs
    .command('watch')
    .description('Tail new debug logs — bounded by --duration/--max so it is CI-safe (0 = until interrupted)')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--interval <seconds>', 'Poll interval', '5')
    .option('--duration <seconds>', 'Total watch window; 0 = until interrupted', '300')
    .option('--max <n>', 'Stop after this many new logs')
    .option('--no-body', 'Report new log metadata without fetching bodies')
    .option('--json', 'Emit a structured JSON summary to stdout when the watch ends')
    .action(
      makeAction(
        'Watch debug logs',
        async (org, options) => {
          const jsonMode = !!options.json;
          if (!jsonMode) {
            console.log(chalk.dim(`Watching ${org} for new debug logs (interval ${options.interval}s, duration ${options.duration}s)…`));
          }
          const payload = await watchLogs(org, {
            intervalMs: Math.max(Number(options.interval) || 5, 1) * 1000,
            durationMs: Math.max(Number(options.duration) || 0, 0) * 1000,
            maxLogs: options.max ? Number(options.max) : Infinity,
            fetchBody: options.body !== false,
            onLog: ({ meta, body }) => {
              // GUARD(test: test/commands/apex.test.js::logs watch --json prints no log bodies): log bodies on stdout corrupt --json
              if (jsonMode) return;
              console.log(chalk.bold(`\n─── ${meta.id} · ${meta.operation ?? ''} · ${meta.startTime ?? ''} (${meta.user ?? '?'})`));
              if (body) console.log(body);
            },
          });
          return {
            payload,
            print: () => console.log(chalk.dim(`\nWatch ended — ${payload.newLogs} new log(s) in ${Math.round(payload.watchedMs / 1000)}s.`)),
          };
        },
        { spin: false },
      ),
    );

  apex
    .command('run')
    .description('Execute Anonymous Apex from --file or stdin (mutating — code runs in the org)')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--file <path>', 'Path to an Apex code file')
    .option('--debug-level <level>', 'Level of the returned debug log, passed to sf apex run (NONE, DEBUGONLY, DB, PROFILING, CALLOUT or DETAIL). An active trace flag of the user wins over it')
    .option('--category-level <Category=Level>', 'Log level of one category of the returned debug log, passed to sf apex run; repeat for more. Not with --debug-level. An active trace flag of the user wins over it', (value, all = []) => [...all, value])
    .option('--json', 'Emit structured JSON to stdout')
    .action(
      makeAction('Run Anonymous Apex', async (org, options) => {
        let code;
        if (!options.file) {
          if (process.stdin.isTTY) {
            throw new Error('Provide Apex code via --file <path> or pipe it on stdin.');
          }
          code = await readStdin();
          if (!code.trim()) throw new Error('No Apex code received on stdin.');
        }
        const payload = await runAnonymous(org, {
          file: options.file,
          code,
          debugLevel: options.debugLevel,
          categoryLevels: options.categoryLevel,
        });
        return {
          payload,
          exitCode: payload.success ? 0 : 1,
          print: () => {
            if (payload.success) {
              console.log(chalk.green('\nAnonymous Apex executed successfully.'));
            } else if (!payload.compiled) {
              console.error(chalk.red(`\nCompile error (line ${payload.line ?? '?'}, col ${payload.column ?? '?'}): ${payload.compileProblem}`));
            } else {
              console.error(chalk.red(`\nRuntime error: ${payload.exceptionMessage}`));
              if (payload.exceptionStackTrace) console.error(chalk.dim(payload.exceptionStackTrace));
            }
            if (payload.logs) console.log(chalk.dim(`\n${payload.logs}`));
          },
        };
      }),
    );

  apex
    .command('capture')
    .description('Run a command and save the Apex debug logs its user produced meanwhile, with a governor-limit summary. Creates a user trace flag for the run and deletes it when the command ends, also after Ctrl+C, SIGTERM, SIGHUP or SIGQUIT; when it cannot delete the flag, it says how to. An active flag of the user is used and left alone. The exit code is the command\'s')
    .usage('[options] -- <command> [arguments...]')
    .argument('<command...>', 'The command and its arguments, after "--". It is started without a shell and its arguments are passed as they are')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--user <username>', 'Username whose logs to capture (defaults to the authenticated user)')
    .option('--level <developerName>', `DebugLevel DeveloperName of the trace flag sfdt creates (default: ${DEFAULT_DEBUG_LEVEL}, created if missing)`)
    .option('--duration <minutes>', 'Longest life of the trace flag sfdt creates; it is deleted when the command ends', '60')
    .option('--wait <seconds>', 'How long to wait for logs that arrive after the command ended', '10')
    .option('--max <n>', 'Save at most this many logs', '20')
    .option('--json', 'Emit one JSON envelope on stdout; the output of the command goes to stderr')
    .hook('preAction', outliveWriteErrors)
    .action(
      makeAction(
        'Capture Apex logs',
        async (org, options, command, config, cli) => {
          let program = cli;
          while (program.parent) program = program.parent;
          if (!program.rawArgs.includes('--')) {
            throw new Error('Put "--" before the command: sfdt apex capture [options] -- <command> [arguments...]');
          }
          const note = (text) => console.error(chalk.dim(text));
          const { result, warnings } = await captureApex(org, {
            command,
            user: options.user,
            debugLevel: options.level ?? DEFAULT_DEBUG_LEVEL,
            durationMinutes: Number(options.duration),
            waitSeconds: Number(options.wait),
            maxLogs: Number(options.max),
            projectRoot: config._projectRoot,
            logDir: config.logDir ?? path.join(config._projectRoot, 'logs'),
            childStdout: options.json ? 2 : 'inherit',
            onNote: note,
          });
          return {
            payload: result,
            envelope: { warnings, exitCode: result.exitCode },
            exitCode: result.exitCode,
            print: () => {
              if (result.commandError) console.error(chalk.red(`The command could not be run: ${result.commandError}`));
              for (const warning of warnings) console.error(chalk.yellow(warning));
              if (result.logs.length > 0) {
                console.error(chalk.green(`${result.logs.length} debug log(s) of ${result.user} saved in ${path.relative(process.cwd(), result.logDir) || '.'}`));
                for (const l of result.logs) {
                  console.error(`  ${l.id}  ${String(l.operation ?? '').padEnd(24)} ${l.status ?? ''} (${l.lengthBytes ?? '?'} B)`);
                }
              }
              if (result.limitsNote) {
                console.error(chalk.yellow(result.limitsNote));
              } else {
                console.error(chalk.bold('Governor limits, highest use in one log:'));
                for (const row of result.limits.filter((r) => r.used > 0)) {
                  console.error(`  ${row.namespace}  ${row.name}: ${row.used} out of ${row.limit}  (${row.logId})`);
                }
                if (result.limits.every((r) => r.used === 0)) console.error(chalk.dim('  None of the limits in the logs was used.'));
              }
            },
          };
        },
        { spin: false },
      ),
    );
}
