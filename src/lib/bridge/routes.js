/**
 * Bridge HTTP routes.
 *
 * Mounted under `/api/bridge/` by the gui server.
 *
 *  - GET  /api/bridge/ping       — CORS only. Discovery probe used by the
 *                                  extension to detect whether sfdt ui is
 *                                  running on localhost.
 *  - POST /api/bridge/exchange   — CORS + bearer token. The general-purpose
 *                                  request router driven by the
 *                                  @sfdt/flow-core SfdtRequest discriminated
 *                                  union.
 *
 * Each request envelope carries a `requestId`; the response echoes it back
 * so the extension can pair concurrent calls. The contract validator from
 * @sfdt/flow-core rejects malformed payloads before they reach a handler.
 */

import path from 'node:path';
import { createBridgeAuthMiddleware, createBridgeCorsMiddleware } from './middleware.js';
import { readDisabledFeatures } from './feature-flags.js';
import { defaultApiVersion } from '../api-version-default.js';

// GUARD(test: test/lib/bridge-routes.test.js::rejects an over-the-5MB-cap flowXml at the route guard): crafted JSON must be refused before JSON.parse uses the memory
const MAX_FLOW_XML_BYTES = 5 * 1024 * 1024;

let _contract = null;
async function loadContract() {
  if (_contract) return _contract;
  _contract = await import('@sfdt/flow-core/bridge-contract');
  return _contract;
}

/**
 * Resolve the project root that the bridge should read/write files against.
 * Prefers an explicit projectRoot from caller; falls back to deriving it
 * from configDir (one level up from `.sfdt/`). process.cwd() is intentionally
 * NOT consulted — the bridge runs inside `sfdt ui` whose working directory
 * may not be the project (per golden principle #8).
 */
function resolveProjectRoot({ projectRoot, configDir }) {
  if (projectRoot) return projectRoot;
  if (configDir) return path.dirname(configDir);
  return null;
}

/**
 * Mount bridge routes onto the Express app.
 *
 * @param {import('express').Application} app
 * @param {object} opts
 * @param {number} opts.port              - The port the gui server is on.
 * @param {string} opts.version           - sfdt CLI version string.
 * @param {string} [opts.projectRoot]     - Absolute path to the user's
 *   Salesforce project. The bridge reads .sfdt/feature-flags.json and writes
 *   .sfdt/telemetry-snapshot.json against this root. If omitted, derived from
 *   `configDir`.
 * @param {string} [opts.configDir]       - Absolute path to the project's
 *   `.sfdt/` directory. Used as the fallback source for projectRoot.
 * @param {import('express').RequestHandler} [opts.rateLimiter]
 *   Optional rate limiter (uses gui-server's apiLimiter when supplied).
 */
export function mountBridgeRoutes(app, { port, version, config, projectRoot, configDir, logDir, rateLimiter }) {
  const cors = createBridgeCorsMiddleware(port);
  const auth = createBridgeAuthMiddleware();
  const limiter = rateLimiter ?? ((_req, _res, next) => next());
  const resolvedProjectRoot = resolveProjectRoot({ projectRoot, configDir });
  // GUARD(test: test/lib/bridge-routes-extra.test.js::reads snapshots from a configured logDir): a custom logDir must be read here too
  const resolvedLogDir = logDir || (resolvedProjectRoot ? path.join(resolvedProjectRoot, 'logs') : null);

  // GUARD(test: test/lib/bridge-routes.test.js::accepts an OPTIONS preflight with 204 and CORS headers): Express 5 restricts wildcard routes; preflights need this mount
  app.use('/api/bridge', cors);

  // GUARD(test: test/lib/bridge-routes.test.js::returns the server version without requiring a bearer token): the probe must work without a token and expose nothing secret
  app.get('/api/bridge/ping', limiter, async (_req, res) => {
    let disabledFeatures = [];
    if (resolvedProjectRoot) {
      try {
        disabledFeatures = await readDisabledFeatures(resolvedProjectRoot);
      } catch {
      }
    }
    const { PROTOCOL_VERSION } = await loadContract();
    res.json({
      ok: true,
      data: {
        pong: true,
        serverVersion: version,
        protocolVersion: PROTOCOL_VERSION,
        transport: 'localhost',
        disabledFeatures,
      },
    });
  });

  app.post('/api/bridge/exchange', limiter, auth, async (req, res) => {
    const { validateSfdtRequest, makeErrorResponse, makeSuccessResponse } = await loadContract();

    const validation = validateSfdtRequest(req.body);
    if (!validation.ok) {
      const requestId =
        typeof req.body?.requestId === 'string' ? req.body.requestId : 'unknown';
      return res.status(400).json({
        ...makeErrorResponse(
          requestId,
          'Invalid request: ' + validation.errors.map((e) => `${e.field} ${e.reason}`).join('; '),
          'REQUEST_INVALID',
        ),
      });
    }

    const { request } = validation;
    try {
      const response = await dispatch(request, {
        version,
        config,
        projectRoot: resolvedProjectRoot,
        logDir: resolvedLogDir,
        makeSuccessResponse,
        makeErrorResponse,
      });
      return res.json(response);
    } catch (err) {
      return res.status(500).json(makeErrorResponse(request.requestId, err.message, 'INTERNAL_ERROR'));
    }
  });
}

/**
 * Dispatch a validated SfdtRequest to the correct handler.
 *
 * All contract kinds are now handled: ping/version inline; quality/deploy/
 * rollback/ai/scan/compare/drift/org-health/telemetry.snapshot/
 * manifest.discover/manifest.render via their handlers (each keeps its own
 * fetch/runner). Unknown kinds are rejected by the contract validator before
 * reaching here.
 */
async function dispatch(request, { version, config, projectRoot, logDir, makeSuccessResponse, makeErrorResponse }) {
  switch (request.kind) {
    case 'ping': {
      let disabledFeatures = [];
      if (projectRoot) {
        try {
          disabledFeatures = await readDisabledFeatures(projectRoot);
        } catch {
        }
      }
      const { PROTOCOL_VERSION } = await loadContract();
      return makeSuccessResponse(request.requestId, {
        pong: true,
        serverVersion: version,
        protocolVersion: PROTOCOL_VERSION,
        transport: 'localhost',
        disabledFeatures,
      });
    }
    case 'version':
      return makeSuccessResponse(request.requestId, { version });
    case 'quality': {
      // GUARD(test: test/lib/bridge-routes.test.js::measures the flowXml cap in UTF-8 bytes, not string length): string length undercounts multibyte payloads up to three times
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
      const { runFlowQuality } = await import('../flow-quality.js');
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
      // GUARD(test: test/lib/bridge-routes.test.js::U095: the bridge quality call measures a flow's version against the project's): a default version would misjudge the flow
      const report = runFlowQuality(metadata, { currentApiVersion: config?.sourceApiVersion || undefined });
      return makeSuccessResponse(request.requestId, {
        overallScore: report.summary.overallScore,
        rating: report.summary.rating,
        severityCounts: report.summary.severityCounts,
        categoryCounts: report.summary.categoryCounts,
        issueFamilyCount: report.issueFamilies.length,
      });
    }
    case 'quality.results': {
      // GUARD(test: test/lib/bridge-routes.test.js::returns the latest quality snapshot, preserving a SKIPPED verdict): the panel and the dashboard must agree, SKIPPED included
      if (!projectRoot) {
        return makeErrorResponse(
          request.requestId,
          'Cannot read quality results: no project root resolved on the bridge',
          'INTERNAL_ERROR',
        );
      }
      const { readQuality } = await import('../gui-server/parsers.js');
      const snapshot = await readQuality(logDir || path.join(projectRoot, 'logs'));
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
    case 'deploy': {
      // GUARD(test: test/lib/bridge-routes-extra.test.js::returns the runner data on a successful deploy): flowId can be a record id, which deploy cannot use
      const { runFlowDeploy } = await import('../flow-deploy-runner.js');
      const flowApiName = request.flowApiName ?? request.flowId;
      const result = await runFlowDeploy({
        flowApiName,
        // GUARD(test: test/lib/bridge-routes-extra.test.js::U151: hands the browser org id to the deploy runner, which checks it): the runner deploys only when the target is this org
        orgId: request.orgId,
        ...(request.targetOrg !== undefined ? { targetOrg: request.targetOrg } : {}),
        ...(request.validateOnly !== undefined ? { validateOnly: request.validateOnly } : {}),
      });
      return result.ok
        ? makeSuccessResponse(request.requestId, result.data)
        : makeErrorResponse(request.requestId, result.error, result.code ?? 'INTERNAL_ERROR');
    }
    case 'rollback': {
      // GUARD(test: test/lib/bridge-routes-extra.test.js::returns the runner data on a successful rollback): flowId can be a record id, which rollback cannot use
      const { runFlowRollback } = await import('../flow-rollback-runner.js');
      const flowApiName = request.flowApiName ?? request.flowId;
      const result = await runFlowRollback({
        flowApiName,
        toVersion: request.toVersion,
        orgId: request.orgId,
        ...(request.targetOrg !== undefined ? { targetOrg: request.targetOrg } : {}),
      });
      return result.ok
        ? makeSuccessResponse(request.requestId, result.data)
        : makeErrorResponse(request.requestId, result.error, result.code ?? 'INTERNAL_ERROR');
    }
    case 'telemetry.snapshot': {
      // GUARD(test: test/lib/bridge-routes.test.js::writes a snapshot to .sfdt/telemetry-snapshot.json and echoes the path back): process.cwd() is not the project root, so stats would miss it
      if (!projectRoot) {
        return makeErrorResponse(
          request.requestId,
          'Cannot persist telemetry snapshot: no project root resolved on the bridge',
          'INTERNAL_ERROR',
        );
      }
      const fsExtra = (await import('fs-extra')).default;
      const file = path.join(projectRoot, '.sfdt', 'telemetry-snapshot.json');
      try {
        await fsExtra.outputJson(
          file,
          {
            monthKey: request.monthKey,
            counters: request.counters,
            writtenAt: new Date().toISOString(),
          },
          { spaces: 2 },
        );
        return makeSuccessResponse(request.requestId, { writtenTo: file });
      } catch (err) {
        return makeErrorResponse(
          request.requestId,
          `Could not write telemetry snapshot: ${err.message}`,
          'INTERNAL_ERROR',
        );
      }
    }
    case 'org-health': {
      if (!projectRoot) {
        return makeErrorResponse(
          request.requestId,
          'Cannot read org health: no project root resolved on the bridge',
          'INTERNAL_ERROR',
        );
      }
      const fsExtra = (await import('fs-extra')).default;
      const readSnapshot = async (name) => {
        const file = path.join(logDir || path.join(projectRoot, 'logs'), name);
        if (!(await fsExtra.pathExists(file))) return null;
        try {
          const data = await fsExtra.readJson(file);
          return { timestamp: data?.timestamp ?? new Date().toISOString(), data };
        } catch {
          return null;
        }
      };
      const [audit, monitor] = await Promise.all([
        readSnapshot('audit-latest.json'),
        readSnapshot('monitor-latest.json'),
      ]);
      return makeSuccessResponse(request.requestId, { audit, monitor });
    }
    case 'scan': {
      try {
        const { fetchInventory } = await import('../org-inventory.js');
        const org = config?.defaultOrg;
        if (!org) {
          return makeErrorResponse(request.requestId, 'No default org configured for scan', 'REQUEST_INVALID');
        }
        const inventory = await fetchInventory(org, config);
        return makeSuccessResponse(request.requestId, {
          org,
          scanType: request.scanType,
          totalTypes: inventory.size,
          totalMembers: [...inventory.values()].reduce((n, s) => n + s.size, 0),
          inventory: Object.fromEntries([...inventory.entries()].map(([k, v]) => [k, [...v]])),
        });
      } catch (err) {
        return makeErrorResponse(request.requestId, `Scan failed: ${err.message}`, 'INTERNAL_ERROR');
      }
    }
    case 'compare': {
      try {
        const { fetchInventory } = await import('../org-inventory.js');
        const { diffInventories } = await import('../org-diff.js');
        const [leftMap, rightMap] = await Promise.all([
          fetchInventory(request.left, config),
          fetchInventory(request.right, config),
        ]);
        const items = diffInventories(leftMap, rightMap);
        return makeSuccessResponse(request.requestId, {
          left: request.left,
          right: request.right,
          sourceOnly: items.filter((i) => i.status === 'source-only').length,
          targetOnly: items.filter((i) => i.status === 'target-only').length,
          both: items.filter((i) => i.status === 'both').length,
          items,
        });
      } catch (err) {
        return makeErrorResponse(request.requestId, `Compare failed: ${err.message}`, 'INTERNAL_ERROR');
      }
    }
    case 'drift': {
      // GUARD(test: test/lib/bridge-routes-extra.test.js::drift without refresh does NOT run the script): a browser click must not start a retrieve that takes minutes
      if (!projectRoot) {
        return makeErrorResponse(request.requestId, 'No project root resolved on the bridge', 'INTERNAL_ERROR');
      }
      const fsExtra = (await import('fs-extra')).default;
      const file = path.join(logDir || path.join(projectRoot, 'logs'), 'drift-latest.json');
      if (request.refresh) {
        try {
          const { runScript } = await import('../script-runner.js');
          await runScript('ops/drift.sh', config ?? {}, {
            cwd: projectRoot,
            env: { SFDT_TARGET_ORG: config?.defaultOrg ?? '' },
          });
        } catch (err) {
          return makeErrorResponse(request.requestId, `Drift run failed: ${err.message}`, 'INTERNAL_ERROR');
        }
      }
      if (!(await fsExtra.pathExists(file))) {
        return makeSuccessResponse(request.requestId, {
          available: false,
          hint: 'No drift snapshot yet — run `sfdt drift` in your project to generate one.',
        });
      }
      let snapshot;
      try {
        snapshot = await fsExtra.readJson(file);
      } catch (err) {
        return makeErrorResponse(request.requestId, `Could not read drift snapshot: ${err.message}`, 'INTERNAL_ERROR');
      }
      // GUARD(test: test/lib/bridge-routes-extra.test.js::U021: drift reads the snapshot the drift script writes): older snapshots keep status and components at the top level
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
    case 'manifest.discover': {
      // GUARD(test: test/lib/bridge-routes.test.js::manifest.discover surfaces an unlistable type as an error, never an empty tree): a failed listing must never look like an empty tree
      const org = request.org ?? config?.defaultOrg;
      if (!org) {
        return makeErrorResponse(
          request.requestId,
          'No org specified and no default org configured for manifest.discover',
          'REQUEST_INVALID',
        );
      }
      try {
        const { listMetadataTypes, listMetadataMembers } = await import('../org-inventory.js');
        if (request.type === undefined) {
          const types = await listMetadataTypes(org);
          return makeSuccessResponse(request.requestId, { org, types: [...types].sort() });
        }
        const members = await listMetadataMembers(org, request.type);
        if (members === null) {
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
      // GUARD(test: test/lib/bridge-routes.test.js::returns XML byte-identical to renderPackageXml): bridge, CLI and dashboard manifests must be byte-identical
      const { collapseManifestItems } = await loadContract();
      const metadata = collapseManifestItems(request.items);
      if (Object.keys(metadata).length === 0) {
        return makeErrorResponse(request.requestId, 'No valid items to render', 'REQUEST_INVALID');
      }
      const { renderPackageXml } = await import('../metadata-mapper.js');
      const mode = request.mode ?? 'additive';
      const resolvedVersion = request.apiVersion ?? (config?.sourceApiVersion || defaultApiVersion());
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
    case 'ai': {
      // GUARD(test: test/lib/bridge-routes.test.js::rejects ai when the project has not opted into AI features): a project must opt in before browser prompts reach an AI
      if (!config) {
        return makeErrorResponse(request.requestId, 'No config resolved on the bridge', 'INTERNAL_ERROR');
      }
      const { isAiAvailable, aiUnavailableMessage, runAiPrompt } = await import('../ai.js');
      if (!config.features?.ai) {
        return makeErrorResponse(
          request.requestId,
          'AI features are disabled for this project. Set "features.ai": true in .sfdt/config.json.',
          'REQUEST_INVALID',
        );
      }
      if (!(await isAiAvailable(config))) {
        return makeErrorResponse(request.requestId, aiUnavailableMessage(config), 'REQUEST_INVALID');
      }
      let prompt = request.prompt;
      if (request.context && typeof request.context === 'object' && Object.keys(request.context).length > 0) {
        prompt += `\n\n--- Context ---\n${JSON.stringify(request.context, null, 2)}`;
      }
      try {
        const result = await runAiPrompt(prompt, { config, aiEnabled: true, interactive: false });
        if (result == null) {
          return makeErrorResponse(request.requestId, 'AI provider returned no result.', 'INTERNAL_ERROR');
        }
        return makeSuccessResponse(request.requestId, {
          response: typeof result === 'string' ? result : String(result),
          provider: config.ai?.provider ?? 'claude',
        });
      } catch (err) {
        return makeErrorResponse(request.requestId, `AI request failed: ${err.message}`, 'INTERNAL_ERROR');
      }
    }
    default:
      return makeErrorResponse(
        request.requestId,
        `Unknown request kind: ${request.kind}`,
        'REQUEST_INVALID',
      );
  }
}
