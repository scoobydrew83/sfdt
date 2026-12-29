#!/usr/bin/env node
/**
 * @sfdt/host — Chrome Native Messaging host for SFDT for Salesforce
 * extension.
 *
 * Protocol (https://developer.chrome.com/docs/apps/nativeMessaging):
 *
 *   Each message is a UTF-8 JSON document preceded by a 4-byte little-endian
 *   unsigned int containing the document's byte length. Chrome sends up to
 *   64 MB per message; the host may reply with up to 1 MB.
 *
 * Why this exists: the extension's primary transport is HTTP to the running
 * `sfdt ui` server on http://127.0.0.1:7654. When that server is not running,
 * this host is the fallback for a custom build with the `nativeMessaging`
 * permission (the published extension does not have it): it launches the host via
 * `chrome.runtime.connectNative('com.sfdt.host')`, sends a framed SfdtRequest,
 * and waits for the framed SfdtResponse.
 *
 * Handlers for individual request kinds live in handleRequest below. The
 * routing mirrors the HTTP /api/bridge/exchange dispatcher in
 * sfdt/src/lib/bridge/routes.js so the extension can be written against a
 * single SfdtRequest/SfdtResponse contract regardless of transport.
 */

import { execa, hardenChildEnvironment } from '../../src/lib/exec.js';
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
import fs from 'fs-extra';
import { readHostConfig } from './host-config.js';

const require = createRequire(import.meta.url);

// GUARD(test: host/src/index.test.js::quality refuses a flow over the size limit of the HTTP bridge): same limit as the HTTP bridge
const MAX_FLOW_XML_BYTES = 5 * 1024 * 1024;

let _contract = null;
async function loadContract() {
  if (_contract) return _contract;
  try {
    _contract = await import('@sfdt/flow-core/bridge-contract');
  } catch (err) {
    throw new Error(
      'Could not load @sfdt/flow-core. Did you run `npm run build:flow-core` ' +
        `from the sfdt root? Underlying error: ${err.message}`,
    );
  }
  return _contract;
}

async function loadCliLib(relFile) {
  try {
    return await import(new URL(`../../src/lib/${relFile}`, import.meta.url).href);
  } catch (err) {
    throw new Error(
      `Could not load the sfdt CLI's ${relFile} next to the native host. ` +
        `Is the @sfdt/cli installation intact? Underlying error: ${err.message}`,
    );
  }
}

const HOST_VERSION = (() => {
  try {
    return require('../package.json').version;
  } catch {
    return '0.0.0';
  }
})();

const MAX_RESPONSE_BYTES = 1024 * 1024;
// GUARD(test: test/host-stdio.test.js::refuses a length no request has, before it reserves the memory): the length header alone could reserve 4 GB
const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

function writeFrame(payload) {
  const json = JSON.stringify(payload);
  const body = Buffer.from(json, 'utf8');
  if (body.length > MAX_RESPONSE_BYTES) {
    // GUARD(test: test/host-stdio.test.js::answers with an error that names the request when the result is too large for): the extension matches the answer by requestId
    const trimmed = {
      ok: false,
      requestId: payload?.requestId ?? 'unknown',
      error: `Response too large (${body.length} bytes; native messaging limit is ${MAX_RESPONSE_BYTES}).`,
      code: 'INTERNAL_ERROR',
    };
    return writeFrame(trimmed);
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(header);
  process.stdout.write(body);
}

function setupStdinReader(onMessage) {
  let buffer = Buffer.alloc(0);
  // GUARD(test: test/host-stdio.test.js::answers requests one at a time, in the order they came): input arrives while a request is still being answered
  let draining = false;
  let pending = false;

  const drain = async () => {
    if (draining) {
      pending = true;
      return;
    }
    draining = true;
    try {
      do {
        pending = false;
        while (buffer.length >= 4) {
          const length = buffer.readUInt32LE(0);
          if (length > MAX_REQUEST_BYTES) {
            writeFrame({
              ok: false,
              requestId: 'oversized',
              error: `Frame length ${length} exceeds the ${MAX_REQUEST_BYTES}-byte limit`,
              code: 'REQUEST_INVALID',
            });
            process.exit(1);
          }
          if (buffer.length < 4 + length) break;
          const body = buffer.subarray(4, 4 + length);
          buffer = buffer.subarray(4 + length);
          let parsed;
          try {
            parsed = JSON.parse(body.toString('utf8'));
          } catch (err) {
            writeFrame({
              ok: false,
              requestId: 'parse-error',
              error: `Invalid JSON frame: ${err.message}`,
              code: 'REQUEST_INVALID',
            });
            continue;
          }
          // eslint-disable-next-line no-await-in-loop
          await onMessage(parsed);
        }
      } while (pending);
    } finally {
      draining = false;
    }
  };

  process.stdin.on('data', (chunk) => {
    // GUARD(test: test/host-stdio.test.js::refuses input that piles up behind a request being answered): partial frames could hold memory without limit
    const projectedSize = buffer.length + chunk.length;
    if (projectedSize > MAX_REQUEST_BYTES + 1024) {
      writeFrame({
        ok: false,
        requestId: 'overflow',
        error: `Accumulated stdin buffer ${projectedSize} exceeds the ${MAX_REQUEST_BYTES}-byte limit`,
        code: 'REQUEST_INVALID',
      });
      process.exit(1);
    }
    buffer = Buffer.concat([buffer, chunk]);
    drain().catch((err) => {
      writeFrame({
        ok: false,
        requestId: 'fatal',
        error: err.message,
        code: 'INTERNAL_ERROR',
      });
    });
  });

  process.stdin.on('end', () => process.exit(0));
}

const NO_PROJECT_MSG =
  'The native host (deprecated) has no Salesforce project configured. Run `sfdt ui` in your ' +
  'project and pair the extension with it, or set SFDT_PROJECT_ROOT for the host.';

/**
 * Resolve the target project for read-only kinds: the host config file written
 * by the installer, with an `SFDT_PROJECT_ROOT` env override (handy for tests
 * and power users). Returns `{ projectRoot, logDir }` or null when unconfigured.
 */
async function resolveProjectContext() {
  const cfg = await readHostConfig();
  const projectRoot = process.env.SFDT_PROJECT_ROOT || cfg?.projectRoot || null;
  if (!projectRoot) return null;
  const logDir = cfg?.logDir || path.join(projectRoot, 'logs');
  return { projectRoot, logDir };
}

/** Spawn the `sfdt` CLI (PATH binary) non-interactively; never rejects. */
async function runSfdt(args, { cwd, timeout = 120000 } = {}) {
  const result = await execa('sfdt', args, {
    cwd,
    env: { ...process.env, SFDT_NON_INTERACTIVE: 'true' },
    reject: false,
    timeout,
  });
  return {
    exitCode: result.exitCode,
    stdout: (result.stdout ?? '').trim(),
    stderr: (result.stderr ?? '').trim(),
  };
}

/** Unwrap the CLI's sf-native `{ status, result, warnings }` stdout envelope. */
function unwrapEnvelope(stdout) {
  const parsed = JSON.parse(stdout);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'result' in parsed) {
    return parsed.result;
  }
  return parsed;
}

/** Read a JSON file, or null when it is absent or unreadable. */
async function readJsonIfExists(file) {
  if (!(await fs.pathExists(file))) return null;
  try {
    return await fs.readJson(file);
  } catch {
    return null;
  }
}

async function dispatch(request) {
  const { makeSuccessResponse, makeErrorResponse } = await loadContract();

  switch (request.kind) {
    case 'ping':
      return makeSuccessResponse(request.requestId, {
        pong: true,
        serverVersion: HOST_VERSION,
        transport: 'native',
      });
    case 'version': {
      // GUARD(test: test/host-stdio.test.js::gives its own version when there is no sfdt on PATH): the host may run before sfdt is on PATH
      try {
        const { stdout } = await execa('sfdt', ['version'], { timeout: 5000 });
        return makeSuccessResponse(request.requestId, { version: stdout.trim() });
      } catch {
        return makeSuccessResponse(request.requestId, {
          version: `host-${HOST_VERSION}`,
        });
      }
    }
    case 'quality': {
      if (
        typeof request.flowXml === 'string' &&
        Buffer.byteLength(request.flowXml, 'utf8') > MAX_FLOW_XML_BYTES
      ) {
        return makeErrorResponse(
          request.requestId,
          `quality.flowXml exceeds the ${MAX_FLOW_XML_BYTES}-byte limit`,
          'REQUEST_INVALID',
        );
      }
      let metadata;
      try {
        metadata = JSON.parse(request.flowXml);
      } catch (err) {
        return makeErrorResponse(
          request.requestId,
          `quality request body must be JSON-stringified Flow.Metadata. Parse error: ${err.message}`,
          'REQUEST_INVALID',
        );
      }
      const { runFlowQuality } = await import('@sfdt/flow-core');
      const report = runFlowQuality(metadata);
      return makeSuccessResponse(request.requestId, {
        overallScore: report.summary.overallScore,
        rating: report.summary.rating,
        severityCounts: report.summary.severityCounts,
        categoryCounts: report.summary.categoryCounts,
        issueFamilyCount: report.issueFamilies.length,
      });
    }
    case 'org-health': {
      const ctx = await resolveProjectContext();
      if (!ctx) return makeErrorResponse(request.requestId, NO_PROJECT_MSG, 'NOT_FOUND');
      const readSnapshot = async (name) => {
        const data = await readJsonIfExists(path.join(ctx.logDir, name));
        if (!data) return null;
        return { timestamp: data?.timestamp ?? new Date().toISOString(), data };
      };
      const [audit, monitor] = await Promise.all([
        readSnapshot('audit-latest.json'),
        readSnapshot('monitor-latest.json'),
      ]);
      return makeSuccessResponse(request.requestId, { audit, monitor });
    }
    case 'quality.results': {
      const ctx = await resolveProjectContext();
      if (!ctx) return makeErrorResponse(request.requestId, NO_PROJECT_MSG, 'NOT_FOUND');
      const { readQuality } = await loadCliLib('gui-server/parsers.js');
      const snapshot = await readQuality(ctx.logDir);
      if (!snapshot) {
        return makeSuccessResponse(request.requestId, {
          available: false,
          hint: 'No quality results yet — run Quality from the `sfdt ui` dashboard to record a run.',
        });
      }
      return makeSuccessResponse(request.requestId, {
        available: true,
        timestamp: snapshot.date ?? null,
        status: snapshot.status ?? null,
        summary: snapshot.summary ?? { critical: 0, high: 0, medium: 0, low: 0 },
        violations: snapshot.violations ?? [],
        unavailableMessage: snapshot.unavailableMessage ?? null,
      });
    }
    case 'drift': {
      const ctx = await resolveProjectContext();
      if (!ctx) return makeErrorResponse(request.requestId, NO_PROJECT_MSG, 'NOT_FOUND');
      if (request.refresh) {
        const run = await runSfdt(['drift'], { cwd: ctx.projectRoot, timeout: 300000 });
        if (run.exitCode !== 0) {
          return makeErrorResponse(
            request.requestId,
            `Drift run failed: ${run.stderr || run.stdout || `exit ${run.exitCode}`}`,
            'INTERNAL_ERROR',
          );
        }
      }
      const snapshot = await readJsonIfExists(path.join(ctx.logDir, 'drift-latest.json'));
      if (!snapshot) {
        return makeSuccessResponse(request.requestId, {
          available: false,
          hint: 'No drift snapshot yet — run `sfdt drift` in your project to generate one.',
        });
      }
      // GUARD(test: host/src/index.test.js::U021: drift reads the snapshot the drift script writes, a failed run included): older snapshots keep these fields at the top level
      const payload = snapshot?.data && typeof snapshot.data === 'object' ? snapshot.data : snapshot;
      let components = Array.isArray(payload?.components) ? payload.components : [];
      if (request.component) {
        const needle = request.component.toLowerCase();
        components = components.filter((c) =>
          `${c?.type ?? ''}.${c?.name ?? c?.member ?? ''}`.toLowerCase().includes(needle),
        );
      }
      return makeSuccessResponse(request.requestId, {
        available: true,
        org: snapshot?.org ?? null,
        driftStatus: payload?.status ?? snapshot?.driftStatus ?? null,
        ...(payload?.error ? { error: payload.error } : {}),
        timestamp: snapshot?.timestamp ?? snapshot?.date ?? null,
        component: request.component ?? null,
        components,
      });
    }
    case 'scan': {
      const ctx = await resolveProjectContext();
      if (!ctx) return makeErrorResponse(request.requestId, NO_PROJECT_MSG, 'NOT_FOUND');
      const run = await runSfdt(['scan', '--json'], { cwd: ctx.projectRoot });
      if (run.exitCode !== 0) {
        return makeErrorResponse(
          request.requestId,
          `Scan failed: ${run.stderr || run.stdout || `exit ${run.exitCode}`}`,
          'INTERNAL_ERROR',
        );
      }
      let result;
      try {
        result = unwrapEnvelope(run.stdout);
      } catch (err) {
        return makeErrorResponse(request.requestId, `Could not parse scan output: ${err.message}`, 'INTERNAL_ERROR');
      }
      return makeSuccessResponse(request.requestId, {
        org: result?.org ?? null,
        scanType: request.scanType,
        totalTypes: result?.summary?.totalTypes ?? 0,
        totalMembers: result?.summary?.totalMembers ?? 0,
        inventory: result?.inventory ?? {},
      });
    }
    case 'compare': {
      const ctx = await resolveProjectContext();
      if (!ctx) return makeErrorResponse(request.requestId, NO_PROJECT_MSG, 'NOT_FOUND');
      const run = await runSfdt(['compare', '--source', request.left, '--target', request.right], {
        cwd: ctx.projectRoot,
        timeout: 180000,
      });
      if (run.exitCode !== 0) {
        return makeErrorResponse(
          request.requestId,
          `Compare failed: ${run.stderr || run.stdout || `exit ${run.exitCode}`}`,
          'INTERNAL_ERROR',
        );
      }
      const snapshot = await readJsonIfExists(path.join(ctx.logDir, 'compare-latest.json'));
      if (!snapshot) {
        return makeErrorResponse(request.requestId, 'Compare produced no logs/compare-latest.json snapshot', 'INTERNAL_ERROR');
      }
      const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
      return makeSuccessResponse(request.requestId, {
        left: snapshot?.source ?? request.left,
        right: snapshot?.target ?? request.right,
        sourceOnly: items.filter((i) => i.status === 'source-only').length,
        targetOnly: items.filter((i) => i.status === 'target-only').length,
        both: items.filter((i) => i.status === 'both').length,
        items,
      });
    }
    case 'manifest.discover': {
      let org = request.org;
      if (!org) {
        const ctx = await resolveProjectContext();
        if (ctx) {
          const projectConfig = await readJsonIfExists(
            path.join(ctx.projectRoot, '.sfdt', 'config.json'),
          );
          org = projectConfig?.defaultOrg;
        }
      }
      if (!org) {
        return makeErrorResponse(
          request.requestId,
          'No org specified and no default org configured for manifest.discover',
          'REQUEST_INVALID',
        );
      }
      try {
        const { listMetadataTypes, listMetadataMembers } = await loadCliLib('org-inventory.js');
        if (request.type === undefined) {
          const types = await listMetadataTypes(org);
          return makeSuccessResponse(request.requestId, { org, types: [...types].sort() });
        }
        const members = await listMetadataMembers(org, request.type);
        if (members === null) {
          // GUARD(test: host/src/index.test.js::manifest.discover surfaces an unlistable type as an error, never an empty tree): a failed listing must not read as an empty type
          return makeErrorResponse(
            request.requestId,
            `Could not list ${request.type} members from ${org}. The type may not be listable, or the org is unreachable.`,
            'INTERNAL_ERROR',
          );
        }
        return makeSuccessResponse(request.requestId, {
          org,
          type: request.type,
          members: members.map((m) => m.name).sort(),
        });
      } catch (err) {
        return makeErrorResponse(request.requestId, `Discover failed: ${err.message}`, 'INTERNAL_ERROR');
      }
    }
    case 'manifest.render': {
      // GUARD(test: host/src/index.test.js::is byte-identical to the CLI renderPackageXml): both transports must give the same manifest
      const { collapseManifestItems } = await loadContract();
      const metadata = collapseManifestItems(request.items);
      if (Object.keys(metadata).length === 0) {
        return makeErrorResponse(request.requestId, 'No valid items to render', 'REQUEST_INVALID');
      }
      const { renderPackageXml } = await loadCliLib('metadata-mapper.js');
      let resolvedVersion = request.apiVersion;
      if (!resolvedVersion) {
        const ctx = await resolveProjectContext();
        if (ctx) {
          const projectConfig = await readJsonIfExists(
            path.join(ctx.projectRoot, '.sfdt', 'config.json'),
          );
          resolvedVersion = projectConfig?.sourceApiVersion;
        }
      }
      resolvedVersion = resolvedVersion ?? '63.0';
      const mode = request.mode ?? 'additive';
      if (mode === 'destructive') {
        return makeSuccessResponse(request.requestId, {
          mode,
          destructiveChangesXml: renderPackageXml(metadata, resolvedVersion),
          emptyPackageXml: renderPackageXml({}, resolvedVersion),
        });
      }
      return makeSuccessResponse(request.requestId, {
        mode,
        xml: renderPackageXml(metadata, resolvedVersion),
      });
    }
    case 'deploy':
    case 'rollback':
    case 'ai':
      return makeErrorResponse(
        request.requestId,
        `Request kind "${request.kind}" is not available via the native messaging host, ` +
          'which is a limited read-only fallback transport. This operation requires the HTTP bridge: ' +
          'run `sfdt ui` in your Salesforce project to start it, then retry.',
        'NOT_IMPLEMENTED',
      );
    default:
      return makeErrorResponse(
        request.requestId,
        `Unknown request kind: ${request.kind}`,
        'REQUEST_INVALID',
      );
  }
}

export async function handleMessage(raw) {
  const { validateSfdtRequest, makeErrorResponse } = await loadContract();
  const validation = validateSfdtRequest(raw);
  if (!validation.ok) {
    const requestId = typeof raw?.requestId === 'string' ? raw.requestId : 'unknown';
    return makeErrorResponse(
      requestId,
      'Invalid request: ' + validation.errors.map((e) => `${e.field} ${e.reason}`).join('; '),
      'REQUEST_INVALID',
    );
  }
  try {
    return await dispatch(validation.request);
  } catch (err) {
    return makeErrorResponse(validation.request.requestId, err.message, 'INTERNAL_ERROR');
  }
}

async function main() {
  const smokeArg = process.argv.find((a) => a.startsWith('--smoke='));
  if (smokeArg) {
    const json = smokeArg.slice('--smoke='.length);
    let parsed;
    try {
      parsed = JSON.parse(json);
    } catch (err) {
      writeFrame({
        ok: false,
        requestId: 'smoke',
        error: `--smoke payload was not valid JSON: ${err.message}`,
        code: 'REQUEST_INVALID',
      });
      process.exit(1);
    }
    const response = await handleMessage(parsed);
    writeFrame(response);
    process.exit(0);
  }

  setupStdinReader(async (msg) => {
    const response = await handleMessage(msg);
    writeFrame(response);
  });
}

// GUARD(test: test/host-stdio.test.js::does not wait for input when it is only imported): importing the host must not attach a reader to stdin
const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  hardenChildEnvironment();
  main().catch((err) => {
    writeFrame({
      ok: false,
      requestId: 'fatal',
      error: err.message,
      code: 'INTERNAL_ERROR',
    });
    process.exit(1);
  });
}
