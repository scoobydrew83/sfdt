import path from 'path';
import fs from 'fs-extra';
import { loadConfig } from '../lib/config.js';
import { print, emitJson, emitJsonError } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { dispatch, dispatchSnapshot, notificationsConfigured, summarizeDispatch } from '../lib/notifier.js';

const LIFECYCLE_EVENTS = [
  'deploy-success',
  'deploy-failure',
  'test-failure',
  'release-created',
  // Fired by the weekly harness-improver when a recurring failure category needs
  // human judgment rather than an encoded fix. Routed by whatever the generic
  // webhook channel points at — sfdt does not care what happens downstream.
  'harness-escalation',
];
const VALID_EVENTS = [...LIFECYCLE_EVENTS, 'snapshot'];

function printNotConfiguredHelp() {
  print.warning('Notifications are not configured.');
  console.log('');
  print.info('Enable a channel in .sfdt/config.json:');
  print.step('   {');
  print.step('     "features": { "notifications": true },');
  print.step('     "notifications": {');
  print.step('       "enabled": true,');
  print.step('       "channels": [');
  print.step('         { "type": "slack", "webhookUrlEnv": "SLACK_WEBHOOK_URL", "severityThreshold": "warn", "events": ["deploy-failure", "snapshot"] }');
  print.step('       ]');
  print.step('     }');
  print.step('   }');
  console.log('');
  print.info('Channel types: slack | teams | googlechat | email | webhook. Secrets are referenced by env-var name.');
}

const NOT_CONFIGURED = 'Notifications are not configured. Enable a channel under "notifications" in .sfdt/config.json.';

/** The `--json` result of any dispatch: success envelope, or error envelope with the summary as `data`. */
function emitDispatchJson(results, meta) {
  const summary = summarizeDispatch(results, meta);
  if (summary.failed.length) {
    emitJsonError(new Error(`Failed to send to: ${summary.failed.map((f) => f.channel).join(', ')}`), { data: summary });
  } else {
    emitJson(summary);
  }
}

async function sendSnapshot(options) {
  const json = !!options.json;
  const config = await loadConfig();
  if (!notificationsConfigured(config)) {
    if (json) {
      emitJsonError(new Error(NOT_CONFIGURED));
      return;
    }
    printNotConfiguredHelp();
    process.exitCode = 1;
    return;
  }
  const type = options.type === 'audit' ? 'audit' : 'monitor';
  const logDir = config.logDir ?? path.join(config._projectRoot, 'logs');
  const snapPath = path.join(logDir, `${type}-latest.json`);
  if (!(await fs.pathExists(snapPath))) {
    if (json) {
      emitJsonError(new Error(`No ${type} snapshot found at ${snapPath} — run "sfdt ${type} all" first.`));
      return;
    }
    print.error(`No ${type} snapshot found at ${snapPath} — run "sfdt ${type} all" first.`);
    process.exitCode = 1;
    return;
  }
  const snapshot = await fs.readJson(snapPath);
  if (!json) print.info(`Dispatching ${type} snapshot (${snapshot.org ?? 'org'})…`);
  const { severity, results } = await dispatchSnapshot(snapshot, config, { type });
  if (json) {
    emitDispatchJson(results, { type, org: snapshot.org, severity });
    return;
  }
  if (results.length === 0) {
    print.info(`No channel subscribed to snapshots at severity "${severity}".`);
    return;
  }
  reportResults(results);
}

async function sendEvent(event, options) {
  const json = !!options.json;
  const config = await loadConfig();
  if (!notificationsConfigured(config)) {
    if (json) {
      emitJsonError(new Error(NOT_CONFIGURED));
      return;
    }
    printNotConfiguredHelp();
    process.exitCode = 1;
    return;
  }
  const ctx = {
    version: options.version,
    org: options.org || config.defaultOrg,
    message: options.message,
    projectName: config.projectName,
  };
  if (!json) print.info(`Sending ${event} notification…`);
  const results = await dispatch(event, ctx, config);
  if (json) {
    emitDispatchJson(results, { type: event, org: ctx.org, severity: null });
    return;
  }
  if (results.length === 0) {
    print.info(`No channel subscribed to "${event}".`);
    return;
  }
  reportResults(results);
}

function reportResults(results) {
  const failures = results.filter((r) => !r.ok);
  const sent = results.filter((r) => r.ok).map((r) => r.channel);
  if (sent.length) print.success(`Sent to: ${sent.join(', ')}`);
  if (failures.length) {
    const detail = failures.map((f) => `${f.channel} (${f.error})`).join('; ');
    print.error(`Failed: ${detail}`);
    process.exitCode = 1;
  }
}

export function registerNotifyCommand(program) {
  program
    .command('notify <event>')
    .description(`Send a notification (events: ${VALID_EVENTS.join(', ')})`)
    .option('--version <ver>', 'Version label')
    .option('--org <alias>', 'Org alias')
    .option('--message <msg>', 'Custom message')
    .option('--type <type>', 'For the "snapshot" event: audit | monitor', 'monitor')
    .option('--json', 'Emit the result as a JSON envelope (channels attempted, sent, failed)')
    .action(async (event, options) => {
      try {
        if (!VALID_EVENTS.includes(event)) {
          const msg = `Unknown event: "${event}"\n  Valid events: ${VALID_EVENTS.join(', ')}`;
          if (options.json) {
            emitJsonError(new Error(msg));
            return;
          }
          print.error(msg);
          process.exitCode = 1;
          return;
        }
        if (event === 'snapshot') {
          await sendSnapshot(options);
        } else {
          await sendEvent(event, options);
        }
      } catch (err) {
        if (options.json) {
          emitJsonError(err);
          return;
        }
        print.error(`Notification failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}
