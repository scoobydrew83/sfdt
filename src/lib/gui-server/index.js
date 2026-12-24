/**
 * SFDT GUI Server
 *
 * Lightweight Express server that:
 *  - Serves the pre-built React/SLDS dashboard from gui/dist/
 *  - Exposes REST API endpoints that read sfdt config and log files
 */

import { spawn } from 'child_process';
import express from 'express';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { execa } from 'execa';
import { query as orgQuery } from '../org-query.js';
import { createInterface } from 'readline';
import { createRequire } from 'module';
import { fetchLatestVersion, isUpdateAvailable } from '../update-checker.js';
import { writeLog, parseSfdtLogLines, readLatestLog } from '../log-writer.js';
import { setNestedValue, coerceConfigValue } from '../config-utils.js';
import { loadConfig } from '../config.js';
import { getPrompt, getAllPrompts, setPromptOverride, resetPromptOverride, interpolate } from '../prompts.js';
import { buildScriptEnv } from '../script-runner.js';
import { defaultApiVersion } from '../api-version-default.js';
import { fetchOrgInventory, fetchInventory, listMetadataTypes, listMetadataMembers } from '../org-inventory.js';
import { isSafeGitRef, resolveBaseRef } from '../git-utils.js';
import { buildSourceDirArgs } from '../source-dirs.js';
import { initCache, getDelta, updateCache } from '../pull-cache.js';
import { DEFAULT_UI_PORT } from '../ui-port.js';
import { parallelRetrieve } from '../parallel-retrieve.js';
import { GRAPH_SOURCE_TYPES, resolveQueryFor, neighborsQuery } from '@sfdt/flow-core';
import { runGapReport } from '../source-dependencies.js';
import { listPackages, comparePackages, readPackageNotes, writePackageNote } from '../packages-runner.js';
import { createCsrfToken, createOriginGuard, createRateLimiter, requireCsrfToken, requireCsrfTokenFromQueryOrHeader } from './security.js';
import { mountBridgeRoutes } from '../bridge/routes.js';
import { constantTimeEqual } from '../bridge/token.js';
import { stripAnsi, tryReadJson, safeReaddir, buildPlaceholderHtml } from './shared.js';
import { isCliRunCommand, buildCliRunArgv } from './cli-run.js';
import {
  parseTestRunLines, parseQualityLines,
  readTestRuns, readPreflight, readQuality, readDrift, readCompare, readScan,
} from './parsers.js';
import {
  removeComponentFromXml, addComponentToXml,
  retrieveComponentXml, batchRetrieveTypeMembers, readLocalComponentXml,
} from './handlers.js';
import { logAuditEvent, redactSensitiveData } from '../audit-logger.js';
import { runFlowScan, runFlowConflicts, runFlowGraph } from '../flow-analyzer.js';
import {
  searchSObjects, describeSObject, discoverRelationships,
  validateQuery, explainQuery, runQuery, runSearch, toCsv,
} from '../soql-runner.js';
import { fetchDeployResult } from '../deploy-advisories.js';
import { resolveInProject, readFileContained, writeFileContained, isPathWithinRoot, isContainmentRefusal, PROJECT_PATH_CONFIG_KEYS } from '../safe-path.js';
import { PRIVILEGE_CONFIG_KEYS } from '../config-trust.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Hoisted once — used to resolve installed package metadata (e.g. @sfdt/flow-core)
// from the CLI's own module graph, regardless of how the CLI was installed.
const moduleRequire = createRequire(import.meta.url);

// index.js lives at src/lib/gui-server/ — three levels up reaches the package root
const SCRIPTS_DIR = path.resolve(__dirname, '..', '..', '..', 'scripts');
const TEMPLATE_PATH = path.resolve(__dirname, '..', '..', 'templates', 'sfdt.config.json');

// gui/dist lives at <package-root>/gui/dist
const GUI_DIST = path.resolve(__dirname, '..', '..', '..', 'gui', 'dist');

// ─── Command runner config ────────────────────────────────────────────────────

// Commands that get written as structured logs via log-writer
const STRUCTURED_LOG_TYPES = new Set(['preflight', 'drift', 'test', 'quality']);

const COMMANDS = {
  preflight: {
    script: 'ops/preflight.sh',
    logFile: 'logs/preflight-latest.json',
  },
  drift: {
    script: 'ops/drift.sh',
    logFile: 'logs/drift-latest.json',
  },
  test: {
    script: 'core/enhanced-test-runner.sh',
    logFile: 'logs/test-results/latest.json',
  },
  quality: {
    script: 'quality/code-analyzer.sh',
    logFile: 'logs/quality-latest.json',
  },
  deploy: {
    script: 'core/deployment-assistant.sh',
    logFile: 'logs/deploy-latest.log',
  },
  rollback: {
    script: 'ops/rollback.sh',
    logFile: 'logs/rollback-latest.log',
  },
};

// ─── Server factory ───────────────────────────────────────────────────────────

/**
 * Create and configure the Express app.
 *
 * @param {object} config  - Loaded sfdt config
 * @param {string} version - CLI version string
 * @returns {import('express').Application}
 */
export function createGuiApp(config, version, port = DEFAULT_UI_PORT) {
  let updateInProgress = false;
  let sessionOrg = null;
  const csrfToken = createCsrfToken();
  const launchToken = createCsrfToken();
  const app = express();
  app.launchToken = launchToken;

  // Defense-in-depth response headers. Set globally before any route handler
  // runs so static assets and JSON responses both inherit them. The bind is
  // localhost-only so the exposure is low, but these are zero-cost and stop
  // browser-side MIME-sniffing/clickjacking edge cases dead.
  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    // frame-ancestors instead of X-Frame-Options: the VS Code dashboard embeds
    // this GUI in a webview iframe from a `vscode-webview://` origin, which is
    // cross-origin to localhost — SAMEORIGIN blocked it (blank panel). Bind is
    // localhost-only, so allowing self + the webview keeps clickjacking covered.
    res.set('Content-Security-Policy', "frame-ancestors 'self' vscode-webview:");
    next();
  });

  // Body parsers split by route prefix so legitimately large bridge payloads
  // are not rejected by Express's 100 KB default. The bridge `quality`
  // handler accepts JSON-stringified Flow.Metadata, which for a complex flow
  // routinely runs 200–800 KB. Mounting a 6 MB parser on /api/bridge BEFORE
  // the global 100 KB default keeps every other endpoint conservative —
  // changelog/save and release-notes/save have their own 1 MB content caps
  // applied AFTER parsing, so the 100 KB Express default would actually
  // truncate legitimate writes there too. The MAX_FLOW_XML_BYTES check in
  // bridge/routes.js (5 MB) is now reachable as intended.
  app.use('/api/bridge', express.json({ limit: '6mb' }));
  app.use(express.json({ limit: '2mb' }));

  const logDir =
    config.logDir ||
    path.join(config._projectRoot || process.cwd(), 'logs');

  const apiLimiter = createRateLimiter(60, 60_000);
  const csrfLimiter = createRateLimiter(10, 60_000);

  // Bridge routes are mounted BEFORE the default origin guard because they
  // accept cross-origin requests from chrome-extension:// and *.salesforce.com.
  // Each bridge route applies its own origin allowlist + bearer-token auth
  // (see src/lib/bridge/middleware.js).
  mountBridgeRoutes(app, {
    port,
    version,
    config,
    projectRoot: config._projectRoot,
    configDir: config._configDir,
    logDir,
    rateLimiter: apiLimiter,
  });

  const originGuard = createOriginGuard(port);
  app.use('/api/', originGuard);

  // The `?csrf=` form exists because EventSource cannot set headers, and
  // security.js's docstring scopes it to that. It was wired globally, so all
  // ~55 GET routes accepted a token in the query string — and the route at
  // /api/compare/stream documents the consequence itself: "any cross-origin
  // page could trigger retrieves by loading the URL in an <img>". A subresource
  // load sends no Origin, and the origin guard only rejects a *present* bad
  // one, so once the token appears anywhere the design already treats as leaky
  // (access log, HAR, support bundle) every GET route was drivable from any
  // site. A header-only token forces a preflight, which sends Origin, which
  // 403s. gui/src/api.js's csrfQuery() has exactly one caller — Compare.jsx —
  // so this is the whole surface that needs the exception. (sfdt-private#21)
  const QUERY_CSRF_ROUTES = new Set(['/compare/stream']);
  app.use('/api/', (req, res, next) => {
    if (req.path === '/health' || req.path === '/csrf-token' || req.path.startsWith('/bridge')) {
      return next();
    }
    const check = QUERY_CSRF_ROUTES.has(req.path)
      ? requireCsrfTokenFromQueryOrHeader
      : requireCsrfToken;
    if (!check(req, res, csrfToken)) return;
    next();
  });

  // ── API routes ──────────────────────────────────────────────────────────────

  app.get('/api/health', apiLimiter, (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.get('/api/csrf-token', csrfLimiter, (req, res) => {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const token = auth.substring(7);
    if (!constantTimeEqual(token, launchToken)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    res.json({ token: csrfToken });
  });

  let rawConfigPath = config._configDir
    ? path.join(config._configDir, 'config.json')
    : null;
  let initInProgress = false;

  app.get('/api/config', apiLimiter, async (_req, res) => {
    if (!rawConfigPath) return res.status(503).json({ error: 'Config dir unavailable' });
    try {
      const raw = await fs.readJson(rawConfigPath);
      res.json(raw);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Keys that must not be API-writable. Two categories:
  //   - Privilege keys, taken from config-trust.js.
  //   - `defaultOrg`: flows into `--target-org` for every sf invocation; the
  //     dashboard's intended path is POST /api/session/org which validates the
  //     alias against a strict regex. PATCH-ing it directly would let a write
  //     coerce sf to point at an attacker-controlled org.
  //
  // Note: `deployment.preflight.*` is intentionally NOT blocked — those safety
  // flags are editable from the Settings page, which renders an inline caution.
  //
  // The match check below is `key === prefix || key.startsWith(`${prefix}.`)`
  // — exact match OR a dot-bounded prefix. That means:
  //   - `defaultOrg` blocks the literal key (the schema's only legitimate
  //     shape — defaultOrg is a string, not a nested object).
  //   - `defaultOrgFoo` is NOT blocked (different key entirely; the dot
  //     boundary prevents over-broad matching).
  // Companion to `src/lib/config-trust.js`, which applies the same threat model
  // one layer lower — at config *load* time, where the committed file crosses
  // the trust boundary. This list stays because the two guard different things:
  // that one refuses what a cloned repo supplies (overridable by the operator
  // via SFDT_ALLOW_UNSAFE_CONFIG), this one refuses what the HTTP API may
  // *write*, which nothing should override. `defaultOrg` is API-blocked here but
  // deliberately not load-blocked there — every project legitimately sets it.
  const BLOCKED_CONFIG_KEY_PREFIXES = [
    'defaultOrg',
    // Privilege keys, *derived* from config-trust rather than restated here.
    // They are inert today only because agent-loop.js reads SFDT_ALLOW_AI_WRITE
    // and never the config — incidental, not enforced by this list. Deriving
    // them means a future privilege key is blocked at this layer the moment it
    // is added there, rather than depending on someone editing two files. Same
    // reasoning as the path keys below.
    ...PRIVILEGE_CONFIG_KEYS,
  ];
  // Path keys must resolve within projectRoot to prevent logDir/manifestDir
  // redirection attacks. The key set and the containment rule both come from
  // `safe-path.js` now: this route used to carry its own copy of both, which is
  // how it ended up guarding five keys while config load guarded none of them
  // (sfdt-private#14, M1). One set, two surfaces, no drift.
  const PATH_KEYS_WITHIN_ROOT = new Set(PROJECT_PATH_CONFIG_KEYS);

  app.patch('/api/config', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    if (!rawConfigPath) return res.status(503).json({ error: 'Config dir unavailable' });
    const { key, value } = req.body ?? {};
    if (!key || typeof key !== 'string') return res.status(400).json({ error: 'key is required' });
    if (value === undefined || value === null) return res.status(400).json({ error: 'value is required' });
    if (BLOCKED_CONFIG_KEY_PREFIXES.some((prefix) => key === prefix || key.startsWith(`${prefix}.`))) {
      return res.status(403).json({ error: 'This config key cannot be set via the API' });
    }
    if (PATH_KEYS_WITHIN_ROOT.has(key)) {
      if (typeof value !== 'string') {
        return res.status(400).json({ error: 'value must be a string for path keys' });
      }
      if (!isPathWithinRoot(config._projectRoot || process.cwd(), value)) {
        return res.status(400).json({ error: `${key} must be within the project root` });
      }
    }
    try {
      const raw = await fs.readJson(rawConfigPath);
      const coerced = coerceConfigValue(String(value));
      setNestedValue(raw, key, coerced);
      await fs.writeJson(rawConfigPath, raw, { spaces: 2 });
      await logAuditEvent('config-update', { key, value: coerced }, { actor: 'GUI Operator', ip: req.ip });
      // Refresh in-memory config so subsequent script runs use updated values
      const fresh = await loadConfig(config._projectRoot);
      Object.assign(config, fresh);
      res.json({ ok: true, key, value: coerced });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/init', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const projectRoot = config._projectRoot || process.cwd();
      const configDir = path.join(projectRoot, '.sfdt');
      if (rawConfigPath || initInProgress) {
        return res.status(409).json({ error: 'Already initialized' });
      }
      initInProgress = true;
      if (await fs.pathExists(configDir)) {
        initInProgress = false;
        return res.status(409).json({ error: 'Already initialized' });
      }

      const { projectName = 'Salesforce Project', defaultOrg = '' } = req.body ?? {};
      if (!projectName.trim()) {
        initInProgress = false;
        return res.status(400).json({ error: 'projectName is required' });
      }
      if (!defaultOrg.trim()) {
        initInProgress = false;
        return res.status(400).json({ error: 'defaultOrg is required' });
      }

      const template = await fs.readJson(TEMPLATE_PATH);
      const configData = { ...template, projectName: projectName.trim(), defaultOrg };

      await fs.ensureDir(configDir);
      await fs.writeJson(path.join(configDir, 'config.json'), configData, { spaces: 2 });
      await fs.writeJson(path.join(configDir, 'environments.json'), {
        default: defaultOrg,
        orgs: defaultOrg ? [{ alias: defaultOrg, type: 'development', description: 'Default development org' }] : [],
      }, { spaces: 2 });
      await fs.writeJson(path.join(configDir, 'pull-config.json'), {
        metadataTypes: [
          'ApexClass', 'ApexTrigger', 'LightningComponentBundle', 'CustomObject',
          'CustomField', 'Layout', 'FlexiPage', 'PermissionSet', 'Flow',
        ],
        targetDir: 'force-app/main/default',
      }, { spaces: 2 });
      await fs.writeJson(path.join(configDir, 'test-config.json'), {
        coverageThreshold: template.deployment?.coverageThreshold ?? 75,
        testLevel: 'RunLocalTests',
        suites: [],
        testClasses: [],
        apexClasses: [],
      }, { spaces: 2 });

      rawConfigPath = path.join(configDir, 'config.json');

      // Reload in-memory config so all endpoints see the new values immediately
      const fresh = await loadConfig(projectRoot);
      Object.assign(config, fresh);

      initInProgress = false;
      res.json({ ok: true });
    } catch (err) {
      initInProgress = false;
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/ping', apiLimiter, (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/project', apiLimiter, (_req, res) => {
    res.json({
      name: config.projectName || 'Salesforce Project',
      org: config.defaultOrg || null,
      apiVersion: config.sourceApiVersion || null,
      coverageThreshold: config.deployment?.coverageThreshold ?? 75,
      features: config.features || {},
      version,
    });
  });

  app.get('/api/session/org', apiLimiter, (_req, res) => {
    res.json({ org: sessionOrg ?? config.defaultOrg ?? null });
  });

  app.post('/api/session/org', apiLimiter, (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    const { org } = req.body ?? {};
    if (!org || typeof org !== 'string') return res.status(400).json({ error: 'org is required' });
    const safe = org.trim().slice(0, 80);
    if (!safe) return res.status(400).json({ error: 'org is required' });
    // Match the bridge-contract ORG_ALIAS_RE and the /api/compare org checks:
    // first char must be alphanumeric or '@' (no leading '-' so a flag-style
    // value can't sneak into `sf --target-org`).
    if (!/^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/.test(safe)) {
      return res.status(400).json({ error: 'Invalid org alias' });
    }
    sessionOrg = safe;
    res.json({ org: sessionOrg });
  });

  app.get('/api/test/classes', apiLimiter, async (_req, res) => {
    try {
      const projectRoot = config._projectRoot ?? process.cwd();
      const sourcePath  = config.defaultSourcePath ?? 'force-app/main/default';
      const absSource   = path.join(projectRoot, sourcePath);

      const configured = config.testConfig?.testClasses ?? [];

      let discovered = [];
      if (await fs.pathExists(absSource)) {
        const { glob } = await import('glob');
        const files = await glob('**/*.cls', { cwd: absSource, nodir: true });
        discovered = files
          .map((f) => path.basename(f, '.cls'))
          .filter((name) => /(?:Test|Tests)$/i.test(name) && !configured.includes(name))
          .sort();
      }

      res.json({ configured, discovered });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/test/classes/sync', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const projectRoot = config._projectRoot ?? process.cwd();
      const sourcePath  = config.defaultSourcePath ?? 'force-app/main/default';
      const absSource   = path.join(projectRoot, sourcePath);
      const configPath  = path.join(projectRoot, '.sfdt', 'config.json');

      if (!(await fs.pathExists(absSource))) {
        return res.status(400).json({ error: `Source path not found: ${sourcePath}` });
      }

      const { glob } = await import('glob');
      const files = await glob('**/*.cls', { cwd: absSource, nodir: true });
      const discovered = files
        .map((f) => path.basename(f, '.cls'))
        .filter((name) => /(?:Test|Tests)$/i.test(name))
        .sort();

      if (discovered.length === 0) {
        return res.status(400).json({ error: 'No test classes found in source path' });
      }

      const existing = config.testConfig?.testClasses ?? [];
      const added    = discovered.filter((c) => !existing.includes(c)).length;
      const removed  = existing.filter((c) => !discovered.includes(c)).length;

      const raw = await fs.readJson(configPath);
      if (!raw.testConfig) raw.testConfig = {};
      raw.testConfig.testClasses = discovered;
      await fs.writeJson(configPath, raw, { spaces: 2 });

      // Refresh in-memory config so subsequent requests see the change
      const fresh = await loadConfig(config._projectRoot);
      Object.assign(config, fresh);

      res.json({ added, removed, total: discovered.length });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/test-runs', apiLimiter, async (_req, res) => {
    try {
      const runs = await readTestRuns(logDir);
      res.json({ runs });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/test-runs/:filename', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { filename } = req.params;
      if (!filename.endsWith('.json') || path.basename(filename) !== filename || filename.includes('..')) {
        return res.status(400).json({ error: 'Invalid filename' });
      }
      const testResultsDir = path.resolve(logDir, 'test-results');
      const filePath = path.resolve(testResultsDir, filename);
      if (!filePath.startsWith(testResultsDir + path.sep)) {
        return res.status(400).json({ error: 'Invalid filename' });
      }

      if (!(await fs.pathExists(filePath))) return res.status(404).json({ error: 'Not found' });
      await fs.remove(filePath);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/preflight', apiLimiter, async (_req, res) => {
    try {
      const data = await readPreflight(logDir);
      res.json(data ?? { date: null, status: null, checks: [] });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/drift', apiLimiter, async (_req, res) => {
    try {
      const data = await readDrift(logDir);
      res.json(data ?? { date: null, status: null, components: [] });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Org diagnose/audit and monitoring snapshots are plain JSON written by the
  // `sfdt audit` / `sfdt monitor` commands; serve them read-only for the
  // Audit and Monitor dashboard pages.
  const readSnapshotFile = async (name) => {
    const file = path.join(logDir, name);
    if (!(await fs.pathExists(file))) return null;
    return fs.readJson(file);
  };

  app.get('/api/audit', apiLimiter, async (_req, res) => {
    try {
      const data = await readSnapshotFile('audit-latest.json');
      res.json(data ?? { timestamp: null, org: null, checks: [], summary: { total: 0, ok: 0, warn: 0, fail: 0, error: 0 } });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Installed package inventory. The annotations come from .sfdt/packages.json,
  // a committed repo file — so this page edits something the whole team shares
  // and reviews, not browser-local state.
  //
  // Namespaced `installed-packages`, NOT `packages`: `/api/packages` already
  // exists and means the sfdx-project.json packageDirectories. Two unrelated
  // things under one path is how a route gets silently shadowed — which is
  // exactly what happened on the first attempt at this.
  app.get('/api/installed-packages', apiLimiter, async (req, res) => {
    try {
      const org = typeof req.query.org === 'string' && req.query.org
        ? req.query.org
        : sessionOrg ?? config.defaultOrg;
      if (!org) return res.status(400).json({ error: 'No org selected' });
      res.json(await listPackages(config, org));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/installed-packages/compare', apiLimiter, async (req, res) => {
    try {
      const { source, target } = req.query;
      if (typeof source !== 'string' || !source) {
        return res.status(400).json({ error: 'source is required' });
      }
      const to = typeof target === 'string' && target ? target : sessionOrg ?? config.defaultOrg;
      if (!to) return res.status(400).json({ error: 'target is required' });
      if (source === to) return res.status(400).json({ error: 'source and target are the same org' });
      res.json(await comparePackages(source, to));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // The annotations alone, for rendering the editor without an org round-trip.
  app.get('/api/installed-packages/notes', apiLimiter, async (_req, res) => {
    try {
      res.json(await readPackageNotes(config));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/installed-packages/notes', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    const { namespace, ...patch } = req.body ?? {};
    if (!namespace || typeof namespace !== 'string') {
      return res.status(400).json({ error: 'namespace is required' });
    }
    // Only the fields the note model knows about; anything else in the body is
    // ignored rather than written through into a committed file.
    const allowed = {};
    for (const key of ['url', 'latestKnown', 'owner', 'notes']) {
      if (patch[key] !== undefined) allowed[key] = patch[key];
    }
    if (Object.keys(allowed).length === 0) {
      return res.status(400).json({ error: 'Nothing to record' });
    }
    try {
      const result = await writePackageNote(config, namespace, allowed);
      await logAuditEvent('packages-note', { namespace, fields: Object.keys(allowed) }, { actor: 'GUI Operator', ip: req.ip });
      res.json({ ok: true, ...result });
    } catch (err) {
      // Validation failures (an unparseable version, a non-http URL) are the
      // caller's fault, not a server error.
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/monitor', apiLimiter, async (_req, res) => {
    try {
      const data = await readSnapshotFile('monitor-latest.json');
      res.json(data ?? { timestamp: null, org: null, checks: [], summary: { total: 0, ok: 0, warn: 0, fail: 0, error: 0 } });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Redacted notification-channel config (never returns secrets/URLs).
  app.get('/api/notifications', apiLimiter, async (_req, res) => {
    try {
      const { describeChannels } = await import('../notifier.js');
      res.json({
        enabled: config.notifications?.enabled === true || config.features?.notifications === true,
        summary: config.notifications?.summary?.enabled === true,
        channels: describeChannels(config),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Send a test message to all configured channels.
  app.post('/api/notifications/test', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { dispatchTest } = await import('../notifier.js');
      const results = await dispatchTest(config);
      res.json({ results });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/quality', apiLimiter, async (_req, res) => {
    try {
      const data = await readQuality(logDir);
      res.json(data ?? { date: null, status: null, summary: { critical: 0, high: 0, medium: 0, low: 0 }, violations: [], unavailableMessage: null });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Flow-specific quality endpoint: takes a Tooling-API-shaped Flow.Metadata
  // payload in the request body and returns the @sfdt/flow-core report.
  // The Chrome extension hits this via the bridge; the dashboard hits it
  // directly. Same engine in both paths, so results match the CLI's
  // `sfdt flow scan` output byte-for-byte.
  app.post('/api/flow/quality', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { runFlowQuality } = await import('../flow-quality.js');
      const metadata = req.body?.metadata;
      if (!metadata || typeof metadata !== 'object') {
        return res.status(400).json({ error: 'metadata (object) is required in the body' });
      }
      const report = runFlowQuality(metadata, {
        flowApiName: req.body?.flowApiName,
        flowVersionId: req.body?.flowVersionId,
        // The project's API version is the target the outdated-version rule
        // measures against; flow-core falls back to the GA version without it.
        currentApiVersion: config.sourceApiVersion || undefined,
      });
      res.json(report);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/pull/groups', apiLimiter, (_req, res) => {
    const pullGroups = config.pullConfig?.pullGroups ?? {};
    const groups = Object.entries(pullGroups).map(([key, g]) => ({
      key,
      description: g.description ?? key,
    }));
    res.json({ groups });
  });

  app.get('/api/logs', apiLimiter, async (req, res) => {
    try {
      const typeFilter = req.query.type ?? 'all';
      const archiveDirs = [
        { type: 'preflight', dir: 'preflight-results' },
        { type: 'drift',     dir: 'drift-results' },
        { type: 'quality',   dir: 'quality-results' },
        { type: 'test-run',  dir: 'test-results' },
      ].filter(({ type }) => typeFilter === 'all' || type === typeFilter);

      const logs = [];

      for (const { dir } of archiveDirs) {
        const archiveDir = path.join(logDir, dir);
        if (!(await fs.pathExists(archiveDir))) continue;

        let entries;
        try { entries = await fs.readdir(archiveDir); } catch { continue; }

        const jsonFiles = entries.filter((f) => f.endsWith('.json') && f !== 'latest.json');

        for (const file of jsonFiles) {
          const filePath = path.resolve(archiveDir, file);
          if (!filePath.startsWith(path.resolve(logDir) + path.sep)) continue; // path traversal guard
          const envelope = await tryReadJson(filePath);
          if (!envelope || envelope.schemaVersion !== '1') continue;
          logs.push(envelope);
        }
      }

      const rawArchiveDirs = [
        { type: 'deploy',   dir: 'deploy-results' },
        { type: 'rollback', dir: 'rollback-results' },
      ].filter(({ type }) => typeFilter === 'all' || type === typeFilter);

      for (const { dir } of rawArchiveDirs) {
        const archiveDir = path.join(logDir, dir);
        if (!(await fs.pathExists(archiveDir))) continue;

        let entries;
        try { entries = await fs.readdir(archiveDir); } catch { continue; }

        const jsonFiles = entries.filter((f) => f.endsWith('.json'));

        for (const file of jsonFiles) {
          const filePath = path.resolve(archiveDir, file);
          if (!filePath.startsWith(path.resolve(logDir) + path.sep)) continue;
          const envelope = await tryReadJson(filePath);
          if (!envelope || envelope.schemaVersion !== 'raw-1') continue;
          logs.push(envelope);
        }
      }

      logs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
      res.json({ logs });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Check for updates ──────────────────────────────────────────────────────

  app.get('/api/check-updates', apiLimiter, async (_req, res) => {
    try {
      const latest = await fetchLatestVersion();
      res.json({ current: version, latest, updateAvailable: isUpdateAvailable(latest, version) });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  // ── Flow Core package info ──────────────────────────────────────────────────
  // Read-only panel data for the Settings → Flow Core tab. @sfdt/flow-core ships
  // as a pinned runtime dependency of the CLI, so "updating" it means updating
  // the CLI (the panel reuses POST /api/update/stream). Always returns 200 and
  // degrades gracefully — installed info stays useful even when npm is offline.
  app.get('/api/flow-core/info', apiLimiter, async (_req, res) => {
    let installedVersion = null;
    let description = null;
    let protocolVersion = null;

    // Resolve flow-core from the CLI's own module graph so it works when the CLI
    // is installed globally (avoid hardcoded node_modules paths).
    try {
      let pkg = null;
      try {
        // Preferred: flow-core exposes ./package.json in its exports map.
        pkg = moduleRequire('@sfdt/flow-core/package.json');
      } catch {
        // Fallback for older flow-core builds (e.g. 0.9.0) whose exports map
        // omits ./package.json: resolve the package entry and walk up to it.
        let dir = path.dirname(moduleRequire.resolve('@sfdt/flow-core'));
        const { root } = path.parse(dir);
        for (;;) {
          const candidate = path.join(dir, 'package.json');
          if (fs.existsSync(candidate)) {
            const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
            if (parsed.name === '@sfdt/flow-core') { pkg = parsed; break; }
          }
          if (dir === root) break;
          dir = path.dirname(dir);
        }
      }
      installedVersion = pkg?.version ?? null;
      description = pkg?.description ?? null;
    } catch {
      // Older install without flow-core, or not resolvable — leave null.
    }

    try {
      const contract = await import('@sfdt/flow-core/bridge-contract');
      protocolVersion = contract.PROTOCOL_VERSION ?? null;
    } catch {
      // Bridge contract not resolvable — leave null.
    }

    let latestVersion = null;
    let latestError = false;
    try {
      latestVersion = await fetchLatestVersion('@sfdt/flow-core');
    } catch {
      latestError = true; // Still return installed info.
    }

    const updateAvailable = isUpdateAvailable(latestVersion, installedVersion);

    res.json({
      name: '@sfdt/flow-core',
      installedVersion,
      latestVersion,
      latestError,
      updateAvailable,
      protocolVersion,
      description,
      cliVersion: version,
    });
  });

  // ── Update via npm (SSE) ────────────────────────────────────────────────────

  app.get('/api/update/stream', apiLimiter, (_req, res) => {
    res.status(405).json({ error: 'Use POST /api/update/stream' });
  });

  app.post('/api/update/stream', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    if (updateInProgress) {
      return res.status(409).json({ error: 'An update is already in progress' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    updateInProgress = true;
    let child;
    req.on('close', () => { if (child && !child.killed) child.kill(); });

    try {
      child = execa('npm', ['install', '--global', '@sfdt/cli@latest'], {
        stdout: 'pipe',
        stderr: 'pipe',
      });

      const streamLines = (readable) => {
        const rl = createInterface({ input: readable, crlfDelay: Infinity });
        rl.on('line', (line) => {
          const stripped = stripAnsi(line);
          if (!res.writableEnded && !stripped.startsWith('SFDT_LOG:')) {
            res.write('data: ' + JSON.stringify({ type: 'log', line: stripped, ts: new Date().toISOString() }) + '\n\n');
          }
        });
        return rl;
      };

      const rlOut = streamLines(child.stdout);
      const rlErr = streamLines(child.stderr);

      let exitCode = 0;
      try {
        await child;
      } catch (execErr) {
        // exitCode 1 covers both real errors and SIGKILL on client disconnect
        exitCode = execErr.exitCode ?? 1;
      } finally {
        rlOut.close();
        rlErr.close();
      }

      if (!res.writableEnded) {
        res.write('data: ' + JSON.stringify({ type: 'result', exitCode }) + '\n\n');
        if (exitCode === 0) {
          res.write('data: ' + JSON.stringify({ type: 'restarting' }) + '\n\n');
        }
        res.end();
      }

      if (exitCode === 0) {
        setTimeout(() => {
          const child = spawn(process.argv[0], [process.argv[1], 'ui'], {
            detached: true,
            stdio: 'ignore',
            env: process.env,
            cwd: config._projectRoot || process.cwd(),
          });
          child.unref();
          process.exit(0);
        }, 500);
        return;
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.write('data: ' + JSON.stringify({ type: 'error', message: err.message }) + '\n\n');
        res.end();
      }
    } finally {
      updateInProgress = false;
    }
  });

  // ── Native-CLI runner (SSE) ─────────────────────────────────────────────────
  // Runs the sfdt CLI entrypoint itself (same convention as runSfdtJson and
  // mcp-server.js) for commands that are native Node runners rather than
  // shell scripts (audit, monitor, scratch, data, docs), streaming stdout +
  // stderr over SSE with the same event shapes as /api/command/run. The
  // commands write their own snapshots/artifacts (e.g. logs/audit-latest.json),
  // so the existing GET endpoints serve fresh data after a run completes.
  const streamCliOverSse = async (req, res, argv) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    let child;
    req.on('close', () => { if (child && !child.killed) child.kill(); });

    try {
      child = execa(process.argv[0], [process.argv[1], ...argv], {
        cwd: config._projectRoot ?? process.cwd(),
        env: { ...process.env, SFDT_NON_INTERACTIVE: 'true' },
        stdout: 'pipe',
        stderr: 'pipe',
      });

      const streamLines = (readable) => {
        const rl = createInterface({ input: readable, crlfDelay: Infinity });
        rl.on('line', (rawLine) => {
          // Redact at ingest so secrets never reach the SSE stream.
          const stripped = stripAnsi(redactSensitiveData(rawLine));
          if (!res.writableEnded && !stripped.startsWith('SFDT_LOG:')) {
            res.write('data: ' + JSON.stringify({ type: 'log', line: stripped, ts: new Date().toISOString() }) + '\n\n');
          }
        });
        return rl;
      };

      const rlOut = streamLines(child.stdout);
      const rlErr = streamLines(child.stderr);

      let exitCode = 0;
      try {
        await child;
      } catch (execErr) {
        exitCode = execErr.exitCode ?? 1;
      } finally {
        rlOut.close();
        rlErr.close();
      }

      if (!res.writableEnded) {
        res.write('data: ' + JSON.stringify({ type: 'result', exitCode }) + '\n\n');
        res.end();
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.write('data: ' + JSON.stringify({ type: 'error', message: err.message }) + '\n\n');
        res.end();
      }
    }
  };

  // ── Audit / Monitor: run from the dashboard (SSE) ───────────────────────────
  // POST /api/audit/run and /api/monitor/run run `sfdt audit all` /
  // `sfdt monitor all` (optionally against the session org or a validated
  // body.targetOrg) so the snapshot file updates and GET /api/audit /
  // GET /api/monitor return fresh data.
  for (const snapshotCommand of ['audit', 'monitor']) {
    app.get(`/api/${snapshotCommand}/run`, apiLimiter, (_req, res) => {
      res.status(405).json({ error: `Use POST /api/${snapshotCommand}/run` });
    });

    app.post(`/api/${snapshotCommand}/run`, apiLimiter, async (req, res) => {
      if (!requireCsrfToken(req, res, csrfToken)) return;
      const built = buildCliRunArgv(snapshotCommand, req.body ?? {}, sessionOrg ?? '');
      if (built.error) return res.status(400).json({ error: built.error });
      await streamCliOverSse(req, res, built.argv);
    });
  }

  // ── Generic command runner (SSE) ───────────────────────────────────────────

  app.get('/api/command/run', apiLimiter, (_req, res) => {
    res.status(405).json({ error: 'Use POST /api/command/run' });
  });

  app.post('/api/command/run', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    const { command, classes, testLevel, targetOrg } = req.body ?? {};

    if (targetOrg !== undefined && !/^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/.test(String(targetOrg))) {
      return res.status(400).json({ error: 'Invalid targetOrg' });
    }
    const cmd = COMMANDS[command];
    if (!cmd) {
      // Native-CLI allowlist (scratch/data/docs actions + audit/monitor):
      // fixed argv templates with strictly validated user values — see
      // ./cli-run.js. Mutating operations are recorded in the audit trail;
      // the GUI confirms them with the user before calling this endpoint.
      if (isCliRunCommand(command)) {
        const built = buildCliRunArgv(command, req.body ?? {}, sessionOrg ?? '');
        if (built.error) return res.status(400).json({ error: built.error });
        if (built.mutating) {
          await logAuditEvent('command-run', { command, argv: built.argv }, { actor: 'GUI Operator', ip: req.ip });
        }
        return streamCliOverSse(req, res, built.argv);
      }
      return res.status(400).json({ error: 'Unknown command' });
    }

    let requestedTestClasses = '';
    if (command === 'test' && classes) {
      const classNames = String(classes).split(',').map((c) => c.trim()).filter(Boolean);
      if (classNames.some((c) => !/^[A-Za-z][A-Za-z0-9_]*$/.test(c))) {
        return res.status(400).json({ error: 'Invalid Apex class name in classes parameter' });
      }
      requestedTestClasses = classNames.join(',');
    }

    if (command === 'test' && testLevel !== undefined && testLevel !== null) {
      const VALID_TEST_LEVELS = ['RunSpecifiedTests', 'RunLocalTests', 'RunAllTestsInOrg', 'NoTestRun'];
      if (!VALID_TEST_LEVELS.includes(testLevel)) {
        return res.status(400).json({ error: 'Invalid testLevel' });
      }
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    let child;
    const startTime = Date.now();

    req.on('close', () => {
      if (child && !child.killed) child.kill();
    });

    try {
      const { execa } = await import('execa');
      const { createInterface } = await import('readline');

      const projectRoot = config._projectRoot ?? process.cwd();
      const scriptPath = path.join(SCRIPTS_DIR, cmd.script);

      const scriptEnv = {
        ...buildScriptEnv(config),
        SFDT_TARGET_ORG: targetOrg ?? sessionOrg ?? config.defaultOrg ?? '',
        SFDT_NON_INTERACTIVE: 'true',
      };

      if (requestedTestClasses) {
        scriptEnv.SFDT_TEST_CLASSES = requestedTestClasses;
      }

      if (command === 'test' && testLevel) {
        scriptEnv.SFDT_TEST_LEVEL = testLevel;
      }

      child = execa('bash', [scriptPath], {
        env: { ...process.env, ...scriptEnv },
        cwd: projectRoot,
        stdout: 'pipe',
        stderr: 'pipe',
      });

      const lines = [];

      const streamLines = (readable) => {
        const rl = createInterface({ input: readable, crlfDelay: Infinity });
        rl.on('line', (rawLine) => {
          // Redact at ingest so secrets never sit in the in-memory buffer or
          // reach the browser via the SSE stream.
          const line = redactSensitiveData(rawLine);
          lines.push(line);
          const stripped = stripAnsi(line);
          if (!res.writableEnded && !stripped.startsWith('SFDT_LOG:')) {
            res.write('data: ' + JSON.stringify({ type: 'log', line: stripped, ts: new Date().toISOString() }) + '\n\n');
          }
        });
        return rl;
      };

      const rlStdout = streamLines(child.stdout);
      const rlStderr = streamLines(child.stderr);

      let exitCode = 0;
      try {
        await child;
      } catch (execErr) {
        exitCode = execErr.exitCode ?? 1;
      } finally {
        rlStdout.close();
        rlStderr.close();
      }

      const runDurationMs = Date.now() - startTime;
      if (STRUCTURED_LOG_TYPES.has(command)) {
        const logType = command === 'test' ? 'test-run' : command;
        let data;
        if (command === 'preflight') {
          const { checks } = parseSfdtLogLines(lines);
          const hasFailure = checks.some((c) => c.status === 'FAIL');
          const hasWarn = checks.some((c) => c.status === 'WARN');
          data = {
            status: hasFailure ? 'FAIL' : hasWarn ? 'WARN' : 'PASS',
            checks,
          };
        } else if (command === 'drift') {
          // A run that did not exit 0 read nothing it can vouch for (sf failed, its
          // output could not be read, or the run was stopped): record an error, never
          // 'clean'. Readers show "drift is unknown" for it.
          if (exitCode !== 0) {
            data = {
              status: 'error',
              components: [],
              error: `The drift check exited with code ${exitCode}.`,
            };
          } else {
            const { components } = parseSfdtLogLines(lines);
            data = {
              status: components.length > 0 ? 'drift' : 'clean',
              components,
            };
          }
        } else if (command === 'test') {
          data = parseTestRunLines(lines);
        } else if (command === 'quality') {
          data = parseQualityLines(lines);
        } else {
          data = {};
        }
        await writeLog(logDir, logType, data, {
          org: config.defaultOrg ?? '',
          projectName: config.projectName ?? '',
          exitCode,
          durationMs: runDurationMs,
          retention: config.logRetention ?? 50,
        });
      } else {
        // Non-structured commands (deploy, rollback) keep raw format.
        // Lines were already redacted at ingest in streamLines.
        const logPayload = {
          date: new Date().toISOString(),
          command,
          exitCode,
          lines
        };
        const logFilePath = path.join(projectRoot, cmd.logFile);
        await fs.outputJson(logFilePath, logPayload, { spaces: 2 });
      }

      if (!res.writableEnded) {
        res.write('data: ' + JSON.stringify({ type: 'result', exitCode }) + '\n\n');
        res.end();
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.write('data: ' + JSON.stringify({ type: 'error', message: err.message }) + '\n\n');
        res.end();
      }
    }
  });

  // ── Pull endpoint (SSE) ────────────────────────────────────────────────────

  app.get('/api/pull', apiLimiter, (_req, res) => {
    res.status(405).json({ error: 'Use POST /api/pull' });
  });

  app.post('/api/pull', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const emit = (obj) => {
      if (!res.writableEnded) res.write('data: ' + JSON.stringify(obj) + '\n\n');
    };

    const startTime = Date.now();
    const rawOrg = req.body?.targetOrg || config.defaultOrg;
    const mode = req.body?.mode ?? 'delta';
    const projectRoot = config._projectRoot ?? process.cwd();
    const cacheDir = path.join(config._configDir ?? path.join(projectRoot, '.sfdt'), 'cache');

    if (!rawOrg) {
      emit({ type: 'log', line: 'No target org configured. Set defaultOrg in .sfdt/config.json.' });
      emit({ type: 'result', exitCode: 1, retrieved: 0, elapsed: 0 });
      res.end();
      return;
    }

    if (!/^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/.test(String(rawOrg))) {
      emit({ type: 'log', line: 'Invalid org alias.' });
      emit({ type: 'result', exitCode: 1, retrieved: 0, elapsed: 0 });
      res.end();
      return;
    }

    const org = rawOrg;
    const ac = new AbortController();
    let child;

    req.on('close', () => {
      ac.abort();
      if (child && !child.killed) child.kill();
    });

    const streamChild = (spawnedChild) => new Promise((resolve, reject) => {
      child = spawnedChild;
      child.on('error', reject);
      const rlStdout = createInterface({ input: child.stdout, crlfDelay: Infinity });
      const rlStderr = createInterface({ input: child.stderr, crlfDelay: Infinity });
      rlStdout.on('line', (line) => emit({ type: 'log', line: stripAnsi(line) }));
      rlStderr.on('line', (line) => emit({ type: 'log', line: stripAnsi(line) }));
      child.on('close', (code) => {
        rlStdout.close();
        rlStderr.close();
        resolve(code ?? 0);
      });
    });

    try {
      if (mode === 'delta') {
        emit({ type: 'log', line: 'Fetching org inventory…' });
        const freshInventory = await fetchOrgInventory(org, null, { withDates: true });
        const total = [...freshInventory.values()].reduce((n, m) => n + m.size, 0);
        emit({ type: 'log', line: `Fetched ${total} components from org` });

        const db = initCache(cacheDir, org);
        try {
          const delta = getDelta(db, freshInventory);
          const deltaCount = [...delta.values()].reduce((n, s) => n + s.size, 0);

          if (deltaCount === 0) {
            emit({ type: 'log', line: 'Nothing to pull — org is up to date' });
            const elapsed = Math.round((Date.now() - startTime) / 1000);
            emit({ type: 'result', exitCode: 0, retrieved: 0, elapsed });
          } else {
            emit({ type: 'log', line: `${deltaCount} component(s) to retrieve` });
            const result = await parallelRetrieve(delta, config, {
              targetOrg: org,
              cwd: projectRoot,
              signal: ac.signal,
              onProgress: ({ retrieved, total: t }) => emit({ type: 'progress', retrieved, total: t }),
            });

            if (result.retrieved > 0) {
              const successSet = new Set(result.successfulMembers);
              const successInventory = new Map();
              for (const [type, members] of freshInventory) {
                const filtered = new Map();
                for (const [name, meta] of members) {
                  if (successSet.has(`${type}:${name}`)) filtered.set(name, meta);
                }
                if (filtered.size > 0) successInventory.set(type, filtered);
              }
              updateCache(db, successInventory, { fullInventory: freshInventory });
            }

            // Why batches failed, in the log the page already shows (as `sfdt pull` prints them).
            if (result.errors.length > 0) {
              emit({ type: 'log', line: `${result.errors.length} batch(es) had errors:` });
              for (const e of result.errors.slice(0, 20)) emit({ type: 'log', line: `  ${stripAnsi(String(e?.error ?? e))}` });
              if (result.errors.length > 20) emit({ type: 'log', line: `  … +${result.errors.length - 20} more` });
            }

            const elapsed = Math.round((Date.now() - startTime) / 1000);
            emit({ type: 'result', exitCode: result.errors.length > 0 ? 1 : 0, retrieved: result.retrieved, elapsed });
          }
        } finally {
          db.close();
        }
      } else if (mode === 'full') {
        const sourceDirArgs = buildSourceDirArgs(config);
        const exitCode = await streamChild(spawn('sf', ['project', 'retrieve', 'start', ...sourceDirArgs, '--target-org', org], {
          cwd: projectRoot,
          stdio: ['ignore', 'pipe', 'pipe'],
        }));
        const elapsed = Math.round((Date.now() - startTime) / 1000);
        emit({ type: 'result', exitCode, retrieved: 0, elapsed });
      } else if (mode === 'preview') {
        const sourceDirArgs = buildSourceDirArgs(config);
        const exitCode = await streamChild(spawn('sf', ['project', 'retrieve', 'preview', ...sourceDirArgs, '--target-org', org], {
          cwd: projectRoot,
          stdio: ['ignore', 'pipe', 'pipe'],
        }));
        const elapsed = Math.round((Date.now() - startTime) / 1000);
        emit({ type: 'result', exitCode, retrieved: 0, elapsed });
      } else if (mode === 'group') {
        const groupKey = req.body?.groupKey;
        if (!groupKey || !/^[A-Za-z0-9_-]+$/.test(groupKey)) {
          emit({ type: 'log', line: 'Invalid groupKey' });
          emit({ type: 'result', exitCode: 1, retrieved: 0, elapsed: 0 });
          return;
        }
        const group = config.pullConfig?.pullGroups?.[groupKey];
        if (!group) {
          emit({ type: 'log', line: `Unknown pull group: ${groupKey}` });
          const elapsed = Math.round((Date.now() - startTime) / 1000);
          emit({ type: 'result', exitCode: 1, retrieved: 0, elapsed });
        } else if (!group.metadata?.length) {
          const elapsed = Math.round((Date.now() - startTime) / 1000);
          emit({ type: 'log', line: `Pull group "${groupKey}" has no metadata entries` });
          emit({ type: 'result', exitCode: 1, retrieved: 0, elapsed });
        } else {
          const metadataPattern = /^[A-Za-z][A-Za-z0-9]*:[A-Za-z0-9_*.-]+$/;
          const invalidEntry = group.metadata.find((t) => !metadataPattern.test(String(t)));
          if (invalidEntry) {
            emit({ type: 'log', line: `Invalid metadata entry in pull group: ${invalidEntry}` });
            const elapsed = Math.round((Date.now() - startTime) / 1000);
            emit({ type: 'result', exitCode: 1, retrieved: 0, elapsed });
            return;
          }
          const typeArgs = group.metadata.flatMap((t) => ['--metadata', t]);
          const exitCode = await streamChild(spawn('sf', ['project', 'retrieve', 'start', ...typeArgs, '--target-org', org], {
            cwd: projectRoot,
            stdio: ['ignore', 'pipe', 'pipe'],
          }));
          const elapsed = Math.round((Date.now() - startTime) / 1000);
          emit({ type: 'result', exitCode, retrieved: 0, elapsed });
        }
      } else {
        const elapsed = Math.round((Date.now() - startTime) / 1000);
        emit({ type: 'log', line: `Unknown pull mode: ${mode}` });
        emit({ type: 'result', exitCode: 1, retrieved: 0, elapsed });
      }

    } catch (err) {
      const elapsed = Math.round((Date.now() - startTime) / 1000);
      emit({ type: 'log', line: `Pull failed: ${err.message}` });
      emit({ type: 'result', exitCode: 1, retrieved: 0, elapsed });
    } finally {
      // Always close the SSE stream. Early returns in the mode dispatch above
      // (invalid groupKey / invalid metadata entry) must not leave the
      // connection hanging open.
      if (!res.writableEnded) res.end();
    }
  });

  // ── Compare routes ─────────────────────────────────────────────────────────

  app.get('/api/orgs', apiLimiter, async (_req, res) => {
    try {
      const { execa } = await import('execa');
      let sfOrgs = [];
      try {
        const result = await execa('sf', ['org', 'list', '--json']);
        const parsed = JSON.parse(result.stdout);
        const allOrgs = [
          ...(parsed.result?.nonScratchOrgs ?? []),
          ...(parsed.result?.scratchOrgs ?? []),
        ];
        sfOrgs = allOrgs
          .filter((o) => o.alias)
          .map((o) => ({ alias: o.alias, username: o.username }));
      } catch {
        // sf not available or no orgs authorized
      }

      const configOrgs = (config.environments?.orgs ?? []).map((o) => ({
        alias: o.alias,
        username: o.username ?? '',
      }));

      // Merge, deduplicate by alias
      const byAlias = new Map();
      for (const org of [...sfOrgs, ...configOrgs]) {
        if (!byAlias.has(org.alias)) byAlias.set(org.alias, org);
      }

      res.json({ orgs: [...byAlias.values()] });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/compare', apiLimiter, async (_req, res) => {
    try {
      const data = await readCompare(logDir);
      res.json(data ?? { date: null, source: null, target: null, items: [] });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/compare', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { source = 'local', target } = req.body ?? {};
      if (!target) return res.status(400).json({ error: 'target is required' });
      const ORG_ALIAS_RE = /^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/;
      if (!ORG_ALIAS_RE.test(source)) return res.status(400).json({ error: 'Invalid source org alias' });
      if (!ORG_ALIAS_RE.test(target)) return res.status(400).json({ error: 'Invalid target org alias' });

      const { fetchInventory } = await import('../org-inventory.js');
      const { diffInventories } = await import('../org-diff.js');

      const [sourceMap, targetMap] = await Promise.all([
        fetchInventory(source, config),
        fetchInventory(target, config),
      ]);

      const items = diffInventories(sourceMap, targetMap);
      const payload = { date: new Date().toISOString(), source, target, items };

      const fsExtra = (await import('fs-extra')).default;
      await fsExtra.outputJson(path.join(logDir, 'compare-latest.json'), payload, { spaces: 2 });

      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/scan', apiLimiter, async (_req, res) => {
    try {
      const data = await readScan(logDir);
      if (!data) return res.status(204).end();
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Flow Intelligence endpoints ──────────────────────────────────────────

  app.get('/api/flow/scan', apiLimiter, async (_req, res) => {
    try {
      const scanFile = path.join(logDir, 'flow-scan-latest.json');
      if (await fs.pathExists(scanFile)) {
        const data = await fs.readJson(scanFile);
        return res.json(data);
      }
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/flow/scan', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { org } = req.body ?? {};
      if (!org || !org.trim()) return res.status(400).json({ error: 'org is required' });
      if (!/^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/.test(org.trim())) {
        return res.status(400).json({ error: 'Invalid org alias' });
      }

      const currentApiVersion = config.sourceApiVersion;
      const data = await runFlowScan(org.trim(), currentApiVersion);
      
      const scanFile = path.join(logDir, 'flow-scan-latest.json');
      await fs.outputJson(scanFile, data, { spaces: 2 });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/flow/conflicts', apiLimiter, async (_req, res) => {
    try {
      const conflictsFile = path.join(logDir, 'flow-conflicts-latest.json');
      if (await fs.pathExists(conflictsFile)) {
        const data = await fs.readJson(conflictsFile);
        return res.json(data);
      }
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/flow/conflicts', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { org } = req.body ?? {};
      if (!org || !org.trim()) return res.status(400).json({ error: 'org is required' });
      if (!/^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/.test(org.trim())) {
        return res.status(400).json({ error: 'Invalid org alias' });
      }

      const data = await runFlowConflicts(org.trim());
      const conflictsFile = path.join(logDir, 'flow-conflicts-latest.json');
      await fs.outputJson(conflictsFile, data, { spaces: 2 });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/flow/graph', apiLimiter, async (_req, res) => {
    try {
      const graphFile = path.join(logDir, 'flow-graph-latest.json');
      if (await fs.pathExists(graphFile)) {
        const data = await fs.readJson(graphFile);
        return res.json(data);
      }
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/flow/graph', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { org } = req.body ?? {};
      if (!org || !org.trim()) return res.status(400).json({ error: 'org is required' });
      if (!/^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/.test(org.trim())) {
        return res.status(400).json({ error: 'Invalid org alias' });
      }

      const data = await runFlowGraph(org.trim());
      const graphFile = path.join(logDir, 'flow-graph-latest.json');
      await fs.outputJson(graphFile, data, { spaces: 2 });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Governance & Audit Trail ──────────────────────────────────────────────

  app.get('/api/audit/logs', apiLimiter, async (_req, res) => {
    try {
      const auditFilePath = path.join(logDir, 'audit.json');
      if (await fs.pathExists(auditFilePath)) {
        const data = await fs.readJson(auditFilePath);
        return res.json({ logs: data });
      }
      res.json({ logs: [] });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  /**
   * Fetch complete metadata inventory from an org.
   * NOTE: For very large orgs (>10k components), the JSON payload can exceed 10MB.
   * Node.js/Express handles this in-memory; clients should expect multi-second transfers.
   */
  app.post('/api/scan', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { org } = req.body ?? {};
      if (!org || !org.trim()) return res.status(400).json({ error: 'org is required' });
      if (!/^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/.test(org.trim())) return res.status(400).json({ error: 'Invalid org alias' });

      const inventory = await fetchInventory(org, config);
      const summary = {
        totalTypes: inventory.size,
        totalMembers: [...inventory.values()].reduce((n, s) => n + s.size, 0),
      };
      const payload = {
        timestamp: new Date().toISOString(),
        org,
        inventory: Object.fromEntries([...inventory.entries()].map(([k, v]) => [k, [...v]])),
        summary,
      };

      await fs.outputJson(path.join(logDir, 'scan-latest.json'), payload, { spaces: 2 });
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/compare/stream', apiLimiter, async (req, res) => {
    // EventSource can't set custom headers, so accept the CSRF token from
    // `?csrf=`. The route spawns `sf project retrieve start` and creates temp
    // dirs — without this guard, any cross-origin page could trigger retrieves
    // by loading the URL in an <img> or via fetch.
    if (!requireCsrfTokenFromQueryOrHeader(req, res, csrfToken)) return;
    const data = await readCompare(logDir);
    if (!data) return res.status(404).json({ error: 'No comparison result found. Run compare first.' });

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    let clientClosed = false;
    req.on('close', () => {
      clientClosed = true;
    });

    const os = await import('os');
    // mkdtemp creates a uniquely-named, mode-0700 directory atomically —
    // robust against the race where a predictable `${Date.now()}` name
    // already exists on a busy box.
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-compare-'));

    try {
      const bothItems = data.items.filter((i) => i.status === 'both');
      let completed = 0;

      const sendEvent = (payload) => {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        }
      };

      sendEvent({ type: 'progress', total: bothItems.length, completed: 0 });

      // Group by type so we can batch-retrieve all members of each type in one SF CLI call
      const byType = new Map();
      for (const item of bothItems) {
        if (!byType.has(item.type)) byType.set(item.type, []);
        byType.get(item.type).push(item.member);
      }

      for (const [type, members] of byType) {
        if (clientClosed || res.destroyed) break;

        // Batch-retrieve all members of this type from both sides in parallel
        const [targetXmlMap, sourceXmlMap] = await Promise.all([
          batchRetrieveTypeMembers(data.target, type, members, tmpDir),
          data.source !== 'local'
            ? batchRetrieveTypeMembers(data.source, type, members, tmpDir)
            : Promise.resolve(new Map()),
        ]);

        for (const member of members) {
          if (clientClosed || res.destroyed) break;

          const targetXml = targetXmlMap.get(member) ?? null;
          const sourceXml =
            data.source === 'local'
              ? await readLocalComponentXml(config, type, member)
              : sourceXmlMap.get(member) ?? null;

          const status =
            sourceXml && targetXml && sourceXml.trim() === targetXml.trim()
              ? 'identical'
              : 'modified';

          sendEvent({ type: 'diff', itemType: type, member, status });
          completed++;
          sendEvent({ type: 'progress', total: bothItems.length, completed });
        }
      }

      sendEvent({ type: 'done' });
    } catch (err) {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ type: 'error', message: err.message })}\n\n`);
      }
    } finally {
      if (!res.writableEnded) res.end();
      await fs.remove(tmpDir).catch(() => {});
    }
  });

  app.get('/api/release/suggest-version', apiLimiter, async (_req, res) => {
    try {
      const projectRoot = config._projectRoot ?? process.cwd();
      const manifestDir = path.join(projectRoot, config.manifestDir ?? 'manifest/release');
      
      let latestVersion = '';

      // Check manifest files (including deployed/ subdirectory)
      if (await fs.pathExists(manifestDir)) {
        const files = await fs.readdir(manifestDir);
        const deployedDir = path.join(manifestDir, 'deployed');
        const deployedFiles = await fs.pathExists(deployedDir) ? await fs.readdir(deployedDir) : [];
        const versions = [...files, ...deployedFiles]
          .filter(f => f.match(/^rl-(\d+\.\d+\.\d+)-package\.xml$/))
          .map(f => f.match(/^rl-(\d+\.\d+\.\d+)-package\.xml$/)[1]);
        
        if (versions.length > 0) {
          versions.sort((a, b) => {
            const pa = a.split('.').map(Number);
            const pb = b.split('.').map(Number);
            for (let i = 0; i < 3; i++) {
              if (pa[i] !== pb[i]) return pa[i] - pb[i];
            }
            return 0;
          });
          latestVersion = versions[versions.length - 1];
        }
      }

      // Fallback to git tags
      if (!latestVersion) {
        try {
          const { stdout } = await execa('git', ['tag', '--list', 'v*', '--sort=-version:refname'], { cwd: projectRoot });
          const topTag = stdout.split('\n')[0];
          if (topTag) latestVersion = topTag.replace(/^v/, '');
        } catch { /* ignore git errors */ }
      }

      if (!latestVersion) return res.json({ version: '0.1.0' });

      const parts = latestVersion.split('.').map(Number);
      if (parts.length === 3) {
        parts[2]++;
        return res.json({ version: parts.join('.') });
      }

      res.json({ version: '0.1.0' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/compare/manifest', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { items = [], apiVersion, save = false, version, xml: rawXml } = req.body ?? {};
      if (rawXml && rawXml.length > 10_000_000) return res.status(413).json({ error: 'XML content too large (max 10 MB)' });
      const { renderPackageXml } = await import('../metadata-mapper.js');

      let xml = rawXml;
      if (!xml) {
        const metaMap = new Map();
        for (const { type, member } of items) {
          if (typeof type !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(type)) continue;
          if (typeof member !== 'string') continue;
          if (!metaMap.has(type)) metaMap.set(type, []);
          metaMap.get(type).push(member);
        }
        const resolvedVersion = apiVersion ?? (config.sourceApiVersion || defaultApiVersion());
        xml = renderPackageXml(Object.fromEntries(metaMap), resolvedVersion);
      }

      if (save) {
        if (version && !/^\d+\.\d+\.\d+$/.test(version)) {
          return res.status(400).json({ error: 'Invalid version format. Expected X.Y.Z (e.g. 1.2.3).' });
        }
        const projectRoot = config._projectRoot ?? process.cwd();
        const manifestDir = path.join(projectRoot, config.manifestDir ?? 'manifest/release');
        await fs.ensureDir(manifestDir);

        const filename = path.basename(version ? `rl-${version}-package.xml` : `manifest-${Date.now()}.xml`);
        const filePath = path.join(manifestDir, filename);
        const resolvedManifestDir = path.resolve(manifestDir);
        if (!path.resolve(filePath).startsWith(resolvedManifestDir + path.sep)) {
          return res.status(400).json({ error: 'Invalid manifest path' });
        }
        if (version && await fs.pathExists(filePath)) {
          return res.status(409).json({ error: `${filename} already exists. Delete it or use a different version.` });
        }
        await fs.writeFile(filePath, xml);
        return res.json({ xml, filename, path: path.relative(projectRoot, filePath), ok: true });
      }

      res.json({ xml });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/compare/diff', apiLimiter, async (req, res) => {
    const { type, member } = req.query;
    if (typeof type !== 'string' || typeof member !== 'string' || !type || !member) {
      return res.status(400).json({ error: 'type and member are required' });
    }
    // Block path traversal: null bytes, parent-directory sequences, absolute paths.
    // Dots and slashes are valid in Salesforce member names (e.g. CustomMetadata__mdt.Record, reports/Folder/Name).
    if (/[\x00]|\.\./.test(member) || /^[/\\]/.test(member)) {
      return res.status(400).json({ error: 'Invalid member name' });
    }

    const data = await readCompare(logDir);
    if (!data) return res.status(404).json({ error: 'No comparison result found.' });

    const os = await import('os');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-diff-'));

    try {
      const [sourceXml, targetXml] = await Promise.all([
        data.source === 'local'
          ? readLocalComponentXml(config, type, member)
          : retrieveComponentXml(data.source, type, member, tmpDir),
        retrieveComponentXml(data.target, type, member, tmpDir),
      ]);

      res.json({ sourceXml: sourceXml ?? '', targetXml: targetXml ?? '' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      await fs.remove(tmpDir).catch(() => {});
    }
  });

  // ── Manifest routes ────────────────────────────────────────────────────────

  app.get('/api/packages', apiLimiter, (_req, res) => {
    const packages = config.packageDirectories ?? [];
    // Return empty array for single-package (caller hides the picker)
    res.json({ packages: packages.length > 1 ? packages.map((p) => ({ name: p.name, path: p.path, default: p.default })) : [] });
  });

  app.get('/api/manifests', apiLimiter, async (_req, res) => {
    try {
      const projectRoot = config._projectRoot ?? process.cwd();
      const relManifestDir = config.manifestDir ?? 'manifest/release';
      const manifestReleaseDir = path.join(projectRoot, relManifestDir);
      const manifests = [];

      const logFiles = await safeReaddir(logDir);
      for (const file of logFiles.filter((f) => f.match(/^compare-manifest-\d/)).sort().reverse()) {
        const filePath = path.join(logDir, file);
        const stat = await fs.stat(filePath).catch(() => null);
        if (stat) manifests.push({ name: file, source: 'compare', date: stat.mtime.toISOString(), size: stat.size, relPath: `logs/${file}` });
      }

      // Scan current release manifests
      const releaseFiles = await safeReaddir(manifestReleaseDir);
      for (const file of releaseFiles.filter((f) => f.endsWith('.xml')).sort().reverse()) {
        const filePath = path.join(manifestReleaseDir, file);
        const stat = await fs.stat(filePath).catch(() => null);
        if (stat) manifests.push({ name: file, source: 'release', date: stat.mtime.toISOString(), size: stat.size, relPath: `${relManifestDir}/${file}` });
      }

      // When using subpath layout, also scan one level of subdirectories
      if ((config.manifestLayout ?? 'flat') === 'subpath') {
        const subdirs = await safeReaddir(manifestReleaseDir);
        for (const subdir of subdirs) {
          const subdirPath = path.join(manifestReleaseDir, subdir);
          const subdirStat = await fs.stat(subdirPath).catch(() => null);
          // Skip deploy/ (in-flight artifacts) and deployed/ (post-deploy
          // snapshots — surfaced via the Rollback step, not the manifest list).
          if (!subdirStat?.isDirectory() || subdir === 'deployed' || subdir === 'deploy') continue;
          const subdirFiles = await safeReaddir(subdirPath);
          for (const file of subdirFiles.filter((f) => f.endsWith('.xml')).sort().reverse()) {
            const filePath = path.join(subdirPath, file);
            const stat = await fs.stat(filePath).catch(() => null);
            if (stat) manifests.push({ name: `${subdir}/${file}`, source: 'release', date: stat.mtime.toISOString(), size: stat.size, relPath: `${relManifestDir}/${subdir}/${file}` });
          }
        }
      }

      // deployed/ snapshots are intentionally omitted here — they are surfaced
      // through the Rollback step (log-based deployHistory), not the deploy list.

      res.json({ manifests });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/manifests/content', apiLimiter, async (req, res) => {
    try {
      const rawPath = req.query.path;
      const relPath = Array.isArray(rawPath) ? rawPath[0] : rawPath;
      if (!relPath || path.isAbsolute(relPath) || relPath.includes('..')) {
        return res.status(400).json({ error: 'Invalid path' });
      }
      const projectRoot = config._projectRoot ?? process.cwd();
      const absPath = path.resolve(projectRoot, relPath);
      if (!absPath.startsWith(projectRoot + path.sep) && absPath !== projectRoot) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      // Containment alone made this a general file-read primitive scoped to the
      // project: verified reading `.env` and `.sfdt/config.json`, the very file
      // `sfdt init` designates for local secrets. Nothing about the route's name
      // or its callers wants that. The only relPaths /api/manifests hands the GUI
      // are `.xml` under manifestDir (flat or one subdir deep) or under logDir,
      // so that is the whole permitted surface. Scoping it costs nothing and
      // removes the primitive. (sfdt-private#21)
      const manifestDir = path.resolve(projectRoot, config.manifestDir ?? 'manifest/release');
      const logDirAbs = path.resolve(projectRoot, config.logDir ?? 'logs');
      const under = (dir) => absPath === dir || absPath.startsWith(dir + path.sep);
      if (!absPath.toLowerCase().endsWith('.xml') || !(under(manifestDir) || under(logDirAbs))) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      // The checks above are all on the *string*. path.resolve does not follow
      // symlinks and readFile does — so scoping by name alone left the primitive
      // intact and merely renamed it: a committed
      // `manifest/release/prod-package.xml` symlinked to ~/.npmrc, ~/.aws/credentials
      // or the project's .env passed every check and rendered in the dashboard,
      // and the listing route's fs.stat follows links so it looked like a real
      // manifest. Resolve the real path and re-check, and refuse a symlink
      // outright so the failure is explicit rather than silently following it
      // somewhere legitimate. (sfdt-private#23, M-2)
      // O_NOFOLLOW on the read itself, so there is no window between the check
      // and the read. lstat-then-readFile is separate syscalls against a *name*:
      // a concurrent write could swap the file for a symlink after the check said
      // "not a symlink" and before the read followed it. Passing the flag makes
      // the kernel refuse at open time, so the check and the read are one
      // operation and the race has nowhere to live. (sfdt-private#23)
      //
      // Containment is still re-checked on the resolved path below, because
      // O_NOFOLLOW only refuses a symlinked *leaf* — a symlinked parent
      // directory resolves normally.
      // This route was the first to get the guard and, until now, the only hand-written copy
      // of it — the same two layers readFileContained implements, kept in parallel. Since the
      // whole point of that helper is that a guard applied at one call site drifts from its
      // siblings, the duplicate is the risk it exists to remove. It takes several roots so
      // this route's "under manifestDir OR logDir" rule fits without a bespoke check.
      let xml;
      try {
        xml = await readFileContained([manifestDir, logDirAbs], absPath, { label: 'manifest' });
      } catch (err) {
        // Only a containment/symlink refusal is a 403. Everything else — a missing file, an
        // unreadable one (EACCES) — falls through to the outer catch's 404, which is what the
        // inline version did before this route moved onto the shared helper.
        const refused = isContainmentRefusal(err);
        if (!refused) throw err;
        return res.status(403).json({ error: 'Forbidden' });
      }
      res.json({ xml });
    } catch {
      res.status(404).json({ error: 'Not found' });
    }
  });

  app.post('/api/manifest/build', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { base = 'main', head = 'HEAD', package: pkg = 'all', name: releaseName } = req.body ?? {};
      if (!isSafeGitRef(String(base)) || !isSafeGitRef(String(head))) {
        return res.status(400).json({ error: 'Invalid git ref' });
      }
      const packages = config.packageDirectories ?? [];
      const projectRoot = config._projectRoot ?? process.cwd();
      const sourcePath = config.defaultSourcePath ?? 'force-app/main/default';
      const apiVersion = config.sourceApiVersion || defaultApiVersion();

      const { parseDiffToMetadata, renderPackageXml: renderXml, countMembers } = await import('../metadata-mapper.js');

      const baseRef = await resolveBaseRef(base, head, projectRoot);

      let diffPaths;
      let diffSourcePath = sourcePath;
      if (pkg !== 'all' && packages.length > 0) {
        const matched = packages.find((p) => p.name === pkg);
        if (!matched) return res.status(400).json({ error: `Unknown package "${pkg}"` });
        diffPaths = [matched.path + '/'];
        diffSourcePath = matched.path;
      } else {
        diffPaths = packages.length > 0
          ? [...new Set(packages.map((p) => p.path.split('/')[0] + '/'))]
          : [sourcePath.split('/')[0] + '/'];
      }

      const diffResult = await execa(
        'git',
        ['diff', '--name-status', baseRef, head, '--', ...diffPaths],
        { cwd: projectRoot, reject: false }
      );

      if (diffResult.exitCode !== 0) {
        return res.status(500).json({ error: `git diff failed: ${diffResult.stderr || 'unknown error'}` });
      }

      const { additive, destructive } = parseDiffToMetadata(diffResult.stdout, { sourcePath: diffSourcePath });
      const addCount = countMembers(additive);
      const delCount = countMembers(destructive);
      const xml = renderXml(additive, apiVersion);

      const { version, save = false } = req.body ?? {};
      const effectiveName = releaseName || version || null;
      if (effectiveName && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(effectiveName)) {
        return res.status(400).json({ error: 'Invalid release label. Must start with alphanumeric.' });
      }
      let filename = `manifest-${Date.now()}.xml`;
      let savedPath = '';

      if (save || effectiveName) {
        const layout = config.manifestLayout ?? 'flat';
        const pkgSuffix = layout !== 'subpath' && pkg !== 'all' ? `-${pkg}` : '';
        const subdir = layout === 'subpath' ? path.basename(String(pkg)) : '';
        const manifestDir = path.join(projectRoot, config.manifestDir ?? 'manifest/release', subdir);

        filename = effectiveName ? `rl-${effectiveName}${pkgSuffix}-package.xml` : filename;
        const filePath = path.join(manifestDir, filename);
        const rawDestFilename = (delCount > 0 && effectiveName) ? `rl-${effectiveName}${pkgSuffix}-destructiveChanges.xml` : null;
        const destFilename = rawDestFilename ? path.basename(rawDestFilename) : null;
        const destFilePath = destFilename ? path.join(manifestDir, destFilename) : null;

        // Path-containment guard: ensure constructed paths stay within manifestDir parent
        const resolvedManifestBase = path.resolve(projectRoot, config.manifestDir ?? 'manifest/release');
        if (!path.resolve(filePath).startsWith(resolvedManifestBase + path.sep)) {
          return res.status(400).json({ error: 'Invalid manifest path' });
        }
        if (destFilePath && !path.resolve(destFilePath).startsWith(resolvedManifestBase + path.sep)) {
          return res.status(400).json({ error: 'Invalid destructive changes path' });
        }
        await fs.ensureDir(manifestDir);

        // Conflict check both files before writing either (avoid orphaned primary on 409)
        if (effectiveName && await fs.pathExists(filePath)) {
          return res.status(409).json({ error: `${filename} already exists.` });
        }
        if (destFilePath && effectiveName && await fs.pathExists(destFilePath)) {
          return res.status(409).json({ error: `${destFilename} already exists.` });
        }

        await fs.writeFile(filePath, xml);
        savedPath = path.relative(projectRoot, filePath);

        if (delCount > 0) {
          const destXml = renderXml(destructive, apiVersion);
          const resolvedDestFilename = destFilename ?? `destructive-${Date.now()}.xml`;
          const resolvedDestFilePath = destFilePath ?? path.join(manifestDir, resolvedDestFilename);
          await fs.writeFile(resolvedDestFilePath, destXml);
        }
      }

      res.json({ xml, addCount, delCount, filename, path: savedPath, ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Release Hub: deploy with options (SSE) ────────────────────────────────

  app.post('/api/release/deploy', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    const {
      dryRun = false,
      skipPreflight = false,
      notifySlack = false,
      tagRelease = false,
      createPR = false,
      org,
      manifest,
      sourceDir,
      testLevel,
      testClasses,
      destructiveTiming,
      validationJobId,
    } = req.body ?? {};

    const projectRoot = config._projectRoot ?? process.cwd();

    if (manifest !== undefined && manifest !== null) {
      // Same guard the MCP handlers apply to this parameter — see safe-path.js.
      try {
        resolveInProject(projectRoot, manifest, 'manifest');
      } catch {
        return res.status(400).json({ error: 'Invalid manifest path' });
      }
    }

    if (sourceDir !== undefined && sourceDir !== null) {
      if (typeof sourceDir !== 'string' || path.isAbsolute(sourceDir) || sourceDir.includes('..')) {
        return res.status(400).json({ error: 'Invalid sourceDir path' });
      }
      const absSourceDir = path.resolve(projectRoot, sourceDir);
      if (!absSourceDir.startsWith(projectRoot + path.sep)) {
        return res.status(400).json({ error: 'Invalid sourceDir path' });
      }
    }

    if (org !== undefined && org !== null) {
      if (typeof org !== 'string' || !/^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/.test(org)) {
        return res.status(400).json({ error: 'Invalid org alias' });
      }
    }

    const VALID_TEST_LEVELS = ['NoTestRun', 'RunSpecifiedTests', 'RunLocalTests', 'RunAllTestsInOrg', 'RunRelevantTests'];
    if (testLevel !== undefined && testLevel !== null && !VALID_TEST_LEVELS.includes(testLevel)) {
      return res.status(400).json({ error: 'Invalid testLevel' });
    }

    if (destructiveTiming !== undefined && destructiveTiming !== null && !['pre', 'post', 'none', 'only'].includes(destructiveTiming)) {
      return res.status(400).json({ error: 'Invalid destructiveTiming' });
    }

    // Salesforce job IDs are 15- or 18-char alphanumeric — reject anything else so
    // we don't shell out with arbitrary user input.
    if (validationJobId !== undefined && validationJobId !== null) {
      if (typeof validationJobId !== 'string' || !/^[A-Za-z0-9]{15,18}$/.test(validationJobId)) {
        return res.status(400).json({ error: 'Invalid validationJobId' });
      }
    }

    const VALID_CLASS = /^[A-Za-z][A-Za-z0-9_]*$/;
    const classList = Array.isArray(testClasses)
      ? testClasses
      : typeof testClasses === 'string' && testClasses
        ? testClasses.split(',')
        : [];
    const normalizedList = classList.map((s) => String(s).trim()).filter(Boolean);
    if (normalizedList.some((c) => !VALID_CLASS.test(c))) {
      return res.status(400).json({ error: 'Invalid test class name' });
    }
    const normalizedTestClasses = normalizedList.join(' ');

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    await logAuditEvent(
      dryRun ? 'validation-start' : 'deployment-start',
      { org, manifest, sourceDir, testLevel, dryRun, tagRelease, createPR, notifySlack, validationJobId },
      { actor: 'GUI Operator', ip: req.ip }
    );

    let child;
    req.on('close', () => { if (child && !child.killed) child.kill(); });

    try {
      const scriptPath = path.join(SCRIPTS_DIR, 'core', 'deployment-assistant.sh');

      const scriptEnv = {
        ...buildScriptEnv(config),
        SFDT_DEFAULT_ORG: org ?? config.defaultOrg ?? '',
        SFDT_TARGET_ORG: org ?? config.defaultOrg ?? '',
        SFDT_NON_INTERACTIVE: 'true',
        SFDT_DRY_RUN: dryRun ? 'true' : 'false',
        SFDT_SKIP_PREFLIGHT: skipPreflight ? 'true' : 'false',
        SFDT_NOTIFY_SLACK: notifySlack ? 'true' : 'false',
        SFDT_TAG_RELEASE: tagRelease ? 'true' : 'false',
        SFDT_CREATE_PR: createPR ? 'true' : 'false',
        SFDT_TEST_LEVEL: testLevel ?? '',
        SFDT_SPECIFIED_TESTS: normalizedTestClasses,
        SFDT_DESTRUCTIVE_TIMING: destructiveTiming ?? 'post',
        ...(manifest ? { SFDT_MANIFEST_PATH: path.join(projectRoot, manifest) } : {}),
        ...(sourceDir ? { SFDT_DEPLOY_SOURCE_DIR: sourceDir } : {}),
        ...(validationJobId ? { SFDT_VALIDATION_JOB_ID: validationJobId } : {}),
      };

      const lines = [];
      // Captured job id from a dry-run / validate flow, surfaced to the client
      // in the final `result` message so the next click can do a true quick deploy.
      let capturedValidationJobId = null;
      // NOTE: this is the second of TWO independent parsers over the same
      // validation output — `extract_job_id()` in
      // scripts/core/deployment-assistant.sh matches the bare `0Af…` token
      // anywhere, while this one anchors on the printed `Validation Job ID:`
      // label. They can drift apart and disagree about whether a job id
      // exists; change one, check the other.
      const JOB_ID_PATTERN = /Validation Job ID:\s*([A-Za-z0-9]{15,18})/;
      const streamLines = (readable) => {
        const rl = createInterface({ input: readable, crlfDelay: Infinity });
        rl.on('line', (rawLine) => {
          // Redact at ingest so secrets never reach the buffer or the SSE stream.
          const line = redactSensitiveData(rawLine);
          lines.push(line);
          const stripped = stripAnsi(line);
          if (!capturedValidationJobId) {
            const m = stripped.match(JOB_ID_PATTERN);
            if (m) capturedValidationJobId = m[1];
          }
          if (!res.writableEnded && !stripped.startsWith('SFDT_LOG:'))
            res.write('data: ' + JSON.stringify({ type: 'log', line: stripped, ts: new Date().toISOString() }) + '\n\n');
        });
        return rl;
      };

      if (!skipPreflight) {
        const preflightPath = path.join(SCRIPTS_DIR, 'ops', 'preflight.sh');
        const pfChild = execa('bash', [preflightPath], {
          env: { ...process.env, ...scriptEnv },
          cwd: projectRoot,
          stdout: 'pipe',
          stderr: 'pipe',
        });
        const rlPOut = streamLines(pfChild.stdout);
        const rlPErr = streamLines(pfChild.stderr);
        let pfExitCode = 0;
        try { await pfChild; } catch (e) { pfExitCode = e.exitCode ?? 1; } finally { rlPOut.close(); rlPErr.close(); }
        if (pfExitCode !== 0) {
          if (!res.writableEnded) {
            res.write('data: ' + JSON.stringify({ type: 'result', exitCode: pfExitCode }) + '\n\n');
            res.end();
          }
          return;
        }
      }

      child = execa('bash', [scriptPath], {
        env: { ...process.env, ...scriptEnv },
        cwd: projectRoot,
        stdout: 'pipe',
        stderr: 'pipe',
      });

      const rlOut = streamLines(child.stdout);
      const rlErr = streamLines(child.stderr);

      let exitCode = 0;
      try {
        await child;
      } catch (execErr) {
        exitCode = execErr.exitCode ?? 1;
      } finally {
        rlOut.close();
        rlErr.close();
      }

      // Salesforce advisories (DeployNotification, e.g. ApexApiVersionRetirement)
      // of this run, from `sf project deploy report --job-id` for the job this
      // run printed (a validation's "Validation Job ID"). Never the machine's
      // most recent job, which may be another project's or org's: a run that
      // printed no job id (a deploy, a quick deploy, a failed validation) has
      // its advisories marked unread (advisoriesUnread), as does a report that
      // can't be read, rather than shown as a run without advisories.
      const advisoryRead = await fetchDeployResult(capturedValidationJobId, org ?? config.defaultOrg);
      const advisories = advisoryRead.advisories ?? [];
      const advisoriesUnread = advisoryRead.advisories == null;

      // Append to deploy history
      const historyPath = path.join(logDir, 'deploy-history.json');
      const history = await fs.readJson(historyPath).catch(() => []);
      history.unshift({
        date: new Date().toISOString(),
        manifest: manifest ?? null,
        org: org ?? config.defaultOrg ?? null,
        dryRun,
        skipPreflight,
        exitCode,
        ...(advisories.length ? { advisories } : {}),
        ...(advisoriesUnread ? { advisoriesUnread } : {}),
      });
      await fs.outputJson(historyPath, history.slice(0, 100), { spaces: 2 });

      await logAuditEvent(
        dryRun ? 'validation-end' : 'deployment-end',
        { org, manifest, dryRun, exitCode, capturedValidationJobId },
        { actor: 'GUI Operator', status: exitCode === 0 ? 'success' : 'failure', ip: req.ip }
      );

      if (!res.writableEnded) {
        const resultMsg = { type: 'result', exitCode };
        if (capturedValidationJobId) resultMsg.content = { validationJobId: capturedValidationJobId };
        if (advisories.length) resultMsg.content = { ...resultMsg.content, advisories };
        if (advisoriesUnread) resultMsg.content = { ...resultMsg.content, advisoriesUnread };
        res.write('data: ' + JSON.stringify(resultMsg) + '\n\n');
        res.end();
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.write('data: ' + JSON.stringify({ type: 'error', message: err.message }) + '\n\n');
        res.end();
      }
    }
  });

  // ── Release Hub: deployment history ───────────────────────────────────────

  app.get('/api/deploy/history', apiLimiter, async (_req, res) => {
    try {
      const historyPath = path.join(logDir, 'deploy-history.json');
      const history = await fs.readJson(historyPath).catch(() => []);
      res.json({ history });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Release Hub: path helpers ─────────────────────────────────────────────

  // Reject anything that could introduce a path separator or `..` traversal
  // segment once interpolated into a file path. Package names are simple
  // identifiers; versions may contain dots (semver) but never `..`.
  const PKG_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;
  const VERSION_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

  function assertSafePkgSegment(value, label) {
    if (typeof value !== 'string' || !PKG_SEGMENT_RE.test(value)) {
      const err = new Error(`Invalid ${label}: must match ${PKG_SEGMENT_RE}`);
      err.statusCode = 400;
      throw err;
    }
  }

  function assertSafeVersionSegment(value) {
    if (
      typeof value !== 'string' ||
      !VERSION_SEGMENT_RE.test(value) ||
      value.includes('..')
    ) {
      const err = new Error(`Invalid version: must match ${VERSION_SEGMENT_RE} and not contain '..'`);
      err.statusCode = 400;
      throw err;
    }
  }

  function resolveChangelogFilePath(projectRoot, pkgName) {
    if (!pkgName) return path.join(projectRoot, 'CHANGELOG.md');
    assertSafePkgSegment(pkgName, 'package name');
    const changelogDir = config.changelogDir ?? 'changelogs';
    return path.join(projectRoot, changelogDir, `${pkgName}.md`);
  }

  function resolveNotesFilePath(projectRoot, pkgTarget, version) {
    const releaseNotesDir = config.releaseNotesDir ?? 'release-notes';
    const layout = config.manifestLayout ?? 'flat';
    const ts = new Date().toISOString().split('T')[0];
    if (version) assertSafeVersionSegment(version);
    if (!pkgTarget || pkgTarget === 'all') {
      const name = version ? `rl-${version}-RELEASE-NOTES.md` : `release-notes-${ts}.md`;
      return path.join(projectRoot, releaseNotesDir, name);
    }
    assertSafePkgSegment(pkgTarget, 'package target');
    if (layout === 'subpath') {
      const name = version ? `rl-${version}-RELEASE-NOTES.md` : `release-notes-${ts}.md`;
      return path.join(projectRoot, releaseNotesDir, pkgTarget, name);
    }
    const name = version ? `rl-${version}-${pkgTarget}-RELEASE-NOTES.md` : `release-notes-${pkgTarget}-${ts}.md`;
    return path.join(projectRoot, releaseNotesDir, name);
  }

  // ── Release Hub: changelog content ────────────────────────────────────────

  app.get('/api/changelog/content', apiLimiter, async (req, res) => {
    try {
      const projectRoot = config._projectRoot ?? process.cwd();
      const pkgName = String(req.query.package ?? '').trim();
      const changelogPath = resolveChangelogFilePath(projectRoot, pkgName);
      if (!path.resolve(changelogPath).startsWith(path.resolve(projectRoot) + path.sep)) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      if (!(await fs.pathExists(changelogPath))) {
        return res.json({ content: '', exists: false, file: path.relative(projectRoot, changelogPath) });
      }

      const raw = await readFileContained(projectRoot, changelogPath, { label: 'changelog' });
      const match = raw.match(/## \[Unreleased\]([\s\S]*?)(?=\n## \[|$)/);
      const content = match ? match[1].trim() : '';
      res.json({ content, exists: true, file: path.relative(projectRoot, changelogPath) });
    } catch (err) {
      res.status(err.statusCode ?? 500).json({ error: err.message });
    }
  });

  app.post('/api/changelog/save', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { content, package: pkgName } = req.body ?? {};
      if (content === undefined) return res.status(400).json({ error: 'content is required' });
      if (content.length > 1_000_000) return res.status(413).json({ error: 'Content too large (max 1 MB)' });

      const projectRoot = config._projectRoot ?? process.cwd();
      const changelogPath = resolveChangelogFilePath(projectRoot, pkgName || '');
      if (!path.resolve(changelogPath).startsWith(path.resolve(projectRoot) + path.sep)) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      await fs.ensureDir(path.dirname(changelogPath));

      let fullContent = '';
      if (await fs.pathExists(changelogPath)) {
        fullContent = await readFileContained(projectRoot, changelogPath, { label: 'changelog' });
      } else {
        fullContent = '# Changelog\n\nAll notable changes to this project will be documented in this file.\n\n## [Unreleased]\n';
      }

      const unreleasedHeader = '## [Unreleased]';
      const hasUnreleased = fullContent.includes(unreleasedHeader);

      let updated;
      if (hasUnreleased) {
        updated = fullContent.replace(
          /## \[Unreleased\]([\s\S]*?)(?=\n## \[|$)/,
          `## [Unreleased]\n\n${content.trim()}\n`
        );
      } else {
        const firstHeaderMatch = fullContent.match(/^# .*\n/);
        if (firstHeaderMatch) {
          updated = fullContent.replace(firstHeaderMatch[0], `${firstHeaderMatch[0]}\n## [Unreleased]\n\n${content.trim()}\n`);
        } else {
          updated = `## [Unreleased]\n\n${content.trim()}\n\n${fullContent}`;
        }
      }

      await writeFileContained(projectRoot, changelogPath, updated, { label: 'changelog' });
      res.json({ ok: true, file: path.relative(projectRoot, changelogPath) });
    } catch (err) {
      res.status(err.statusCode ?? 500).json({ error: err.message });
    }
  });

  app.post('/api/release-notes/save', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { content, package: pkgTarget, version } = req.body ?? {};
      if (content === undefined) return res.status(400).json({ error: 'content is required' });
      if (content.length > 1_000_000) return res.status(413).json({ error: 'Content too large (max 1 MB)' });

      const projectRoot = config._projectRoot ?? process.cwd();
      const notesPath = resolveNotesFilePath(projectRoot, pkgTarget || '', version || '');
      if (!path.resolve(notesPath).startsWith(path.resolve(projectRoot) + path.sep)) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      await fs.ensureDir(path.dirname(notesPath));

      if (await fs.pathExists(notesPath)) {
        return res.status(409).json({ error: `${path.basename(notesPath)} already exists. Delete it to overwrite.` });
      }
      await fs.writeFile(notesPath, content);
      res.json({ ok: true, path: path.relative(projectRoot, notesPath) });
    } catch (err) {
      res.status(err.statusCode ?? 500).json({ error: err.message });
    }
  });

  // ── Release Hub: AI changelog generation (SSE) ────────────────────────────

  app.post('/api/changelog/generate', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const send = (payload) => {
      if (!res.writableEnded) res.write('data: ' + JSON.stringify(payload) + '\n\n');
    };

    try {
      const { isAiAvailable: checkAi, runAiPrompt: runAi } = await import('../ai.js');
      const { gatherGitLog, frameProvidedContext } = await import('../ai-context.js');
      const available = await checkAi(config);
      if (!available) {
        send({ type: 'error', message: 'AI is not available or not configured.' });
        res.end();
        return;
      }

      const projectRoot = config._projectRoot ?? process.cwd();
      const pkgName = String(req.body?.package ?? '').trim();
      const pkg = pkgName ? (config.packageDirectories ?? []).find((p) => p.name === pkgName) : null;
      const limit = 20;
      const changelogTemplate = await getPrompt('changelog', config._configDir);
      let prompt = interpolate(changelogTemplate, {
        limit,
        ...(pkg ? { packagePath: pkg.path, packageName: pkg.name } : {}),
      });

      // Always pre-gather the history, for every provider. Granting the model `git log`
      // is granting it a file write (`--output=<file>`), and what it reads here is commit
      // text authored by whoever wrote the history.
      const gitLog = await gatherGitLog(projectRoot, { limit, pkgPath: pkg?.path });
      prompt += frameProvidedContext('Git history', gitLog);

      const scopeDesc = pkg ? ` for package "${pkg.name}"` : '';
      send({ type: 'log', line: `Analyzing recent commits${scopeDesc} with AI...`, ts: new Date().toISOString() });

      const result = await runAi(prompt, {
        config,
        allowedTools: ['Read'],
        cwd: projectRoot,
        aiEnabled: true,
      });

      if (result?.stdout) {
        for (const line of result.stdout.split('\n')) {
          send({ type: 'log', line: stripAnsi(line), ts: new Date().toISOString() });
        }
      }
      send({ type: 'result', exitCode: result?.exitCode ?? 0, content: result?.stdout ?? '' });
    } catch (err) {
      send({ type: 'error', message: err.message });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // ── Release Hub: AI release notes generation (SSE) ────────────────────────

  app.post('/api/release-notes/generate', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const send = (payload) => {
      if (!res.writableEnded) res.write('data: ' + JSON.stringify(payload) + '\n\n');
    };

    try {
      const { isAiAvailable: checkAi, runAiPrompt: runAi } = await import('../ai.js');
      const { gatherGitLog, frameProvidedContext } = await import('../ai-context.js');
      const available = await checkAi(config);
      if (!available) {
        send({ type: 'error', message: 'AI is not available or not configured.' });
        res.end();
        return;
      }

      const projectRoot = config._projectRoot ?? process.cwd();
      const { package: pkgName, version } = req.body ?? {};
      const pkg = pkgName ? (config.packageDirectories ?? []).find((p) => p.name === pkgName) : null;
      const releaseNotesTemplate = await getPrompt('release-notes', config._configDir);
      let prompt = interpolate(releaseNotesTemplate, {
        version: version || 'unreleased',
        outputPath: '(streaming output — do not write to file)',
        ...(pkg ? { packageName: pkg.name } : {}),
      });

      // Always pre-gather the history, for every provider (see the changelog route above).
      // `git diff` is not replaced: `gatherGitLog` already includes `--stat`.
      const gitLog = await gatherGitLog(projectRoot, { limit: 30, pkgPath: pkg?.path });
      prompt += frameProvidedContext('Git history', gitLog);

      send({ type: 'log', line: 'Generating release notes with AI...', ts: new Date().toISOString() });

      const result = await runAi(prompt, {
        config,
        allowedTools: ['Read'],
        cwd: projectRoot,
        aiEnabled: true,
      });

      if (result?.stdout) {
        for (const line of result.stdout.split('\n')) {
          send({ type: 'log', line: stripAnsi(line), ts: new Date().toISOString() });
        }
      }
      send({ type: 'result', exitCode: result?.exitCode ?? 0, content: result?.stdout ?? '' });
    } catch (err) {
      send({ type: 'error', message: err.message });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // ── Release Hub: remove component from manifest ────────────────────────────

  app.post('/api/manifest/remove-component', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { relPath, type, member } = req.body ?? {};
      if (!relPath || !type || !member) {
        return res.status(400).json({ error: 'relPath, type, and member are required' });
      }
      if (path.isAbsolute(relPath) || relPath.includes('..')) {
        return res.status(400).json({ error: 'Invalid path' });
      }
      if (typeof type !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(type)) {
        return res.status(400).json({ error: 'Invalid type' });
      }
      if (typeof member !== 'string' || !member.trim()) {
        return res.status(400).json({ error: 'Invalid member' });
      }

      const projectRoot = config._projectRoot ?? process.cwd();
      const absPath = path.resolve(projectRoot, relPath);
      if (!absPath.startsWith(projectRoot + path.sep) && absPath !== projectRoot) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      const deployedDir = path.join(projectRoot, config.manifestDir ?? 'manifest/release', 'deployed');
      if (absPath.startsWith(deployedDir + path.sep) || absPath === deployedDir) {
        return res.status(403).json({ error: 'Deployed manifests are read-only' });
      }

      const xml = await readFileContained(projectRoot, absPath, { label: 'manifest' });
      const updatedXml = removeComponentFromXml(xml, type, member);
      await writeFileContained(projectRoot, absPath, updatedXml, { label: 'manifest' });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Discover local components by metadata type ────────────────────────────
  app.get('/api/manifest/discover', apiLimiter, async (req, res) => {
    try {
      const { type, exclude, package: pkg } = req.query;
      if (!type) return res.status(400).json({ error: 'type is required' });

      const projectRoot = config._projectRoot ?? process.cwd();
      let sourcePath = config.defaultSourcePath ?? 'force-app/main/default';
      if (pkg && pkg !== 'all') {
        const packages = config.packageDirectories ?? [];
        const matched = packages.find((p) => p.name === pkg);
        if (matched) sourcePath = matched.path;
      }
      const absSource   = path.join(projectRoot, sourcePath);
      const { glob }    = await import('glob');

      // Already-in-manifest members to exclude
      const excluded = new Set(exclude ? String(exclude).split(',') : []);

      // Type → glob pattern + name extractor
      const TYPE_MAP = {
        ApexClass:               { pat: '**/classes/*.cls',                              ext: (f) => path.basename(f, '.cls') },
        ApexTrigger:             { pat: '**/triggers/*.trigger',                          ext: (f) => path.basename(f, '.trigger') },
        ApexPage:                { pat: '**/pages/*.page',                                ext: (f) => path.basename(f, '.page') },
        ApexComponent:           { pat: '**/components/*.component',                      ext: (f) => path.basename(f, '.component') },
        LightningComponentBundle:{ pat: '**/lwc/*/',                                      ext: (f) => path.basename(f) },
        AuraDefinitionBundle:    { pat: '**/aura/*/',                                     ext: (f) => path.basename(f) },
        Flow:                    { pat: '**/flows/*.flow-meta.xml',                        ext: (f) => path.basename(f, '.flow-meta.xml') },
        FlowDefinition:          { pat: '**/flowDefinitions/*.flowDefinition-meta.xml',    ext: (f) => path.basename(f, '.flowDefinition-meta.xml') },
        CustomObject:            { pat: '**/objects/*/*.object-meta.xml',                  ext: (f) => path.basename(path.dirname(f)) },
        CustomField:             { pat: '**/objects/*/fields/*.field-meta.xml',            ext: (f) => `${path.basename(path.dirname(path.dirname(f)))}.${path.basename(f, '.field-meta.xml')}` },
        Layout:                  { pat: '**/layouts/*.layout-meta.xml',                    ext: (f) => path.basename(f, '.layout-meta.xml') },
        FlexiPage:               { pat: '**/flexipages/*.flexipage-meta.xml',              ext: (f) => path.basename(f, '.flexipage-meta.xml') },
        PermissionSet:           { pat: '**/permissionsets/*.permissionset-meta.xml',      ext: (f) => path.basename(f, '.permissionset-meta.xml') },
        PermissionSetGroup:      { pat: '**/permissionsetgroups/*.permissionsetgroup-meta.xml', ext: (f) => path.basename(f, '.permissionsetgroup-meta.xml') },
        Profile:                 { pat: '**/profiles/*.profile-meta.xml',                  ext: (f) => path.basename(f, '.profile-meta.xml') },
        StaticResource:          { pat: '**/staticresources/*.resource-meta.xml',          ext: (f) => path.basename(f, '.resource-meta.xml') },
        ContentAsset:            { pat: '**/contentassets/*.asset-meta.xml',               ext: (f) => path.basename(f, '.asset-meta.xml') },
        CustomMetadata:          { pat: '**/customMetadata/*.md-meta.xml',                 ext: (f) => path.basename(f, '.md-meta.xml') },
        CustomPermission:        { pat: '**/customPermissions/*.customPermission-meta.xml',ext: (f) => path.basename(f, '.customPermission-meta.xml') },
        CustomTab:               { pat: '**/tabs/*.tab-meta.xml',                          ext: (f) => path.basename(f, '.tab-meta.xml') },
        ValidationRule:          { pat: '**/objects/*/validationRules/*.validationRule-meta.xml', ext: (f) => `${path.basename(path.dirname(path.dirname(f)))}.${path.basename(f, '.validationRule-meta.xml')}` },
        EmailTemplate:           { pat: '**/email/**/*.email-meta.xml',                    ext: (f) => path.basename(f, '.email-meta.xml') },
        Report:                  { pat: '**/reports/**/*.report-meta.xml',                 ext: (f) => path.basename(f, '.report-meta.xml') },
        Dashboard:               { pat: '**/dashboards/**/*.dashboard-meta.xml',           ext: (f) => path.basename(f, '.dashboard-meta.xml') },
      };

      const mapping = TYPE_MAP[String(type)];
      if (!mapping) return res.json({ members: [] });

      if (!(await fs.pathExists(absSource))) return res.json({ members: [] });

      const files = await glob(mapping.pat, { cwd: absSource, nodir: !mapping.pat.endsWith('/') });
      const members = files
        .map(mapping.ext)
        .filter((m) => m && !excluded.has(m))
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

      res.json({ members: [...new Set(members)] });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Manifest builder: org discovery, render, batch save ───────────────────
  //
  // These three routes back the Manifest Builder GUI page (and, in PR-3, the
  // matching bridge kinds). All XML rendering goes through renderPackageXml
  // (metadata-mapper.js) — the single manifest writer across every surface.

  // How long a logs/scan-latest.json snapshot may serve discover-org requests
  // before the route re-queries the org. `?refresh=1` always bypasses it.
  const SCAN_CACHE_TTL_MS = 15 * 60 * 1000;

  /**
   * Collapse `[{type, member}]` request items into the `{type: members[]}`
   * map renderPackageXml consumes. Invalid entries are skipped (same policy
   * as POST /api/compare/manifest); members containing XML-special or control
   * characters are rejected so request payloads cannot inject markup into the
   * rendered manifest. A `*` member collapses the whole type to the wildcard.
   */
  function collectManifestItems(items) {
    const metaMap = new Map();
    for (const { type, member } of items) {
      if (typeof type !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(type)) continue;
      if (typeof member !== 'string' || !member.trim()) continue;
      if (/[<>&"']/.test(member) || [...member].some((c) => c.charCodeAt(0) < 0x20)) continue;
      if (!metaMap.has(type)) metaMap.set(type, new Set());
      metaMap.get(type).add(member.trim());
    }
    const out = {};
    for (const [type, members] of metaMap) {
      out[type] = members.has('*') ? ['*'] : [...members];
    }
    return out;
  }

  app.get('/api/manifest/discover-org', apiLimiter, async (req, res) => {
    try {
      const { org, type, types, refresh } = req.query;
      const orgAlias = typeof org === 'string' ? org.trim() : '';
      if (!orgAlias) return res.status(400).json({ error: 'org is required' });
      if (!/^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/.test(orgAlias)) {
        return res.status(400).json({ error: 'Invalid org alias' });
      }

      const wantTypes = types === '1' || types === 'true';
      const wantRefresh = refresh === '1' || refresh === 'true';

      // Serve from the scan snapshot when it is fresh for this org.
      let cached = null;
      if (!wantRefresh) {
        const scan = await tryReadJson(path.join(logDir, 'scan-latest.json'));
        if (
          scan?.org === orgAlias &&
          scan.inventory &&
          Date.now() - new Date(scan.timestamp).getTime() < SCAN_CACHE_TTL_MS
        ) {
          cached = scan;
        }
      }

      if (wantTypes) {
        if (cached) {
          return res.json({
            org: orgAlias,
            types: Object.keys(cached.inventory).sort(),
            cached: true,
            timestamp: cached.timestamp,
          });
        }
        // Throws on sf failure → 500 with the real message. Never degrade a
        // listMetadata failure into a fabricated empty tree.
        const typeList = await listMetadataTypes(orgAlias);
        return res.json({ org: orgAlias, types: [...typeList].sort(), cached: false });
      }

      const metadataType = typeof type === 'string' ? type.trim() : '';
      if (!metadataType) {
        return res.status(400).json({ error: 'type is required (or pass types=1 to list types)' });
      }
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(metadataType)) {
        return res.status(400).json({ error: 'Invalid metadata type' });
      }

      if (cached && Object.prototype.hasOwnProperty.call(cached.inventory, metadataType)) {
        const cachedMembers = cached.inventory[metadataType];
        return res.json({
          org: orgAlias,
          type: metadataType,
          members: [...cachedMembers].sort(),
          cached: true,
          timestamp: cached.timestamp,
        });
      }

      const members = await listMetadataMembers(orgAlias, metadataType);
      if (members === null) {
        // sf could not list this type — surface it as an error state.
        return res.status(502).json({
          error: `Could not list ${metadataType} members from ${orgAlias}. The type may not be listable, or the org is unreachable.`,
        });
      }
      res.json({
        org: orgAlias,
        type: metadataType,
        members: members.map((m) => m.name).sort(),
        cached: false,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/manifest/render', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { items, mode = 'additive', apiVersion } = req.body ?? {};
      if (mode !== 'additive' && mode !== 'destructive') {
        return res.status(400).json({ error: 'mode must be "additive" or "destructive"' });
      }
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'items is required' });
      }
      if (items.length > 20_000) {
        return res.status(413).json({ error: 'Too many items (max 20000)' });
      }
      if (apiVersion !== undefined && !/^\d+\.\d+$/.test(String(apiVersion))) {
        return res.status(400).json({ error: `Invalid apiVersion. Expected e.g. "${defaultApiVersion()}".` });
      }

      const metadata = collectManifestItems(items);
      if (Object.keys(metadata).length === 0) {
        return res.status(400).json({ error: 'No valid items to render' });
      }

      const { renderPackageXml } = await import('../metadata-mapper.js');
      const resolvedVersion = apiVersion ?? (config.sourceApiVersion || defaultApiVersion());

      if (mode === 'destructive') {
        // Destructive deploys need the pair: the destructiveChanges.xml plus
        // an empty package.xml submitted alongside it.
        return res.json({
          mode,
          destructiveChangesXml: renderPackageXml(metadata, resolvedVersion),
          emptyPackageXml: renderPackageXml({}, resolvedVersion),
        });
      }
      res.json({ mode, xml: renderPackageXml(metadata, resolvedVersion) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/manifest/save', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { items, mode = 'additive', apiVersion, name, relPath } = req.body ?? {};
      if (mode !== 'additive' && mode !== 'destructive') {
        return res.status(400).json({ error: 'mode must be "additive" or "destructive"' });
      }
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'items is required' });
      }
      if (items.length > 20_000) {
        return res.status(413).json({ error: 'Too many items (max 20000)' });
      }
      if (apiVersion !== undefined && !/^\d+\.\d+$/.test(String(apiVersion))) {
        return res.status(400).json({ error: `Invalid apiVersion. Expected e.g. "${defaultApiVersion()}".` });
      }

      const metadata = collectManifestItems(items);
      if (Object.keys(metadata).length === 0) {
        return res.status(400).json({ error: 'No valid items to save' });
      }

      const projectRoot = config._projectRoot ?? process.cwd();
      const manifestBase = path.resolve(projectRoot, config.manifestDir ?? 'manifest/release');
      const deployedDir = path.join(manifestBase, 'deployed');

      // Existing-file mode: batch-add every item into one manifest in a single
      // round trip (replaces the former per-component add-component loop).
      if (relPath !== undefined && relPath !== null) {
        if (typeof relPath !== 'string' || path.isAbsolute(relPath) || relPath.includes('..')) {
          return res.status(400).json({ error: 'Invalid path' });
        }
        const absPath = path.resolve(projectRoot, relPath);
        if (!absPath.startsWith(projectRoot + path.sep)) {
          return res.status(403).json({ error: 'Forbidden' });
        }
        if (absPath.startsWith(deployedDir + path.sep) || absPath === deployedDir) {
          return res.status(403).json({ error: 'Deployed manifests are read-only' });
        }
        let xml = await readFileContained(projectRoot, absPath, { label: 'manifest' });
        let added = 0;
        for (const [type, members] of Object.entries(metadata)) {
          for (const member of members) {
            xml = addComponentToXml(xml, type, member);
            added++;
          }
        }
        await writeFileContained(projectRoot, absPath, xml, { label: 'manifest' });
        return res.json({ ok: true, added, path: path.relative(projectRoot, absPath) });
      }

      // New-file mode: write to manifestDir with the rl-… release naming.
      if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) {
        return res.status(400).json({ error: 'Invalid release label. Must start with alphanumeric.' });
      }

      const { renderPackageXml } = await import('../metadata-mapper.js');
      const resolvedVersion = apiVersion ?? (config.sourceApiVersion || defaultApiVersion());

      const packageFilename = path.basename(`rl-${name}-package.xml`);
      const packagePath = path.join(manifestBase, packageFilename);
      const destructiveFilename = path.basename(`rl-${name}-destructiveChanges.xml`);
      const destructivePath = path.join(manifestBase, destructiveFilename);

      for (const p of [packagePath, destructivePath]) {
        const resolved = path.resolve(p);
        if (!resolved.startsWith(manifestBase + path.sep)) {
          return res.status(400).json({ error: 'Invalid manifest path' });
        }
        if (resolved.startsWith(deployedDir + path.sep) || resolved === deployedDir) {
          return res.status(403).json({ error: 'Deployed manifests are read-only' });
        }
      }

      // Conflict-check every file before writing any (no orphaned halves).
      if (await fs.pathExists(packagePath)) {
        return res.status(409).json({ error: `${packageFilename} already exists. Delete it or use a different name.` });
      }
      if (mode === 'destructive' && await fs.pathExists(destructivePath)) {
        return res.status(409).json({ error: `${destructiveFilename} already exists. Delete it or use a different name.` });
      }

      await fs.ensureDir(manifestBase);

      if (mode === 'destructive') {
        // The pair: destructiveChanges.xml + an empty package.xml with the
        // same rl-<name> prefix so the deploy script finds them together.
        const destructiveChangesXml = renderPackageXml(metadata, resolvedVersion);
        const emptyPackageXml = renderPackageXml({}, resolvedVersion);
        await fs.writeFile(destructivePath, destructiveChangesXml);
        await fs.writeFile(packagePath, emptyPackageXml);
        return res.json({
          ok: true,
          mode,
          destructiveChangesXml,
          emptyPackageXml,
          files: [
            { filename: destructiveFilename, path: path.relative(projectRoot, destructivePath) },
            { filename: packageFilename, path: path.relative(projectRoot, packagePath) },
          ],
        });
      }

      const xml = renderPackageXml(metadata, resolvedVersion);
      await fs.writeFile(packagePath, xml);
      res.json({
        ok: true,
        mode,
        xml,
        files: [{ filename: packageFilename, path: path.relative(projectRoot, packagePath) }],
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── SOQL console: schema browse, validation, plans, bounded execution ──────
  //
  // Thin wrappers over src/lib/soql-runner.js — the single query/schema engine
  // shared with `sfdt soql`, MCP, and VS Code (no logic reimplemented here).
  // Responses are the runner's RAW result shapes: the sf-native
  // {status, result, warnings} envelope is a stdout-only contract (golden
  // principle #6). Failures surface the runner's real message — never a
  // fabricated empty result. Execution inherits the runner's row bounds
  // (soql.defaultLimit clamped to soql.maxLimit, bound/truncated metadata);
  // exports are client-side downloads, so these routes never accept an output
  // path and never write files.

  const SOQL_ORG_RE = /^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/;
  const SOQL_SOBJECT_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
  const SOQL_MAX_QUERY_CHARS = 100_000; // REST caps SOQL well below this; guard the process, not the grammar

  /** Validate an optional org alias param. Returns false after responding 400. */
  function checkSoqlOrg(org, res) {
    if (org === undefined || org === null || org === '') return true;
    if (typeof org !== 'string' || !SOQL_ORG_RE.test(org)) {
      res.status(400).json({ error: 'Invalid org alias' });
      return false;
    }
    return true;
  }

  /** Validate a required query/search string. Returns false after responding. */
  function checkSoqlQueryText(query, res) {
    if (typeof query !== 'string' || !query.trim()) {
      res.status(400).json({ error: 'query is required' });
      return false;
    }
    if (query.length > SOQL_MAX_QUERY_CHARS) {
      res.status(413).json({ error: `Query too long (max ${SOQL_MAX_QUERY_CHARS} characters)` });
      return false;
    }
    return true;
  }

  /** Input-shaped runner errors → 400; everything else → 500. Real message either way. */
  function soqlErrorStatus(err) {
    return /^Invalid SO(QL|SL)|^--limit must be|^--category must be|^--direction must be|^--format must be|executes SO(QL|SL)|^No org specified|^Provide an sObject/i
      .test(err.message ?? '') ? 400 : 500;
  }

  app.get('/api/soql/sobjects', apiLimiter, async (req, res) => {
    try {
      const { org, term, category = 'all', limit } = req.query;
      if (!checkSoqlOrg(org, res)) return;
      if (!['all', 'custom', 'standard'].includes(String(category))) {
        return res.status(400).json({ error: 'category must be one of: all, custom, standard' });
      }
      const result = await searchSObjects(config, term ? String(term) : undefined, {
        org: org || undefined,
        category: String(category),
        limit: limit ? String(limit) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(soqlErrorStatus(err)).json({ error: err.message });
    }
  });

  app.get('/api/soql/describe', apiLimiter, async (req, res) => {
    try {
      const { org, name, filter, tooling } = req.query;
      if (!checkSoqlOrg(org, res)) return;
      if (typeof name !== 'string' || !SOQL_SOBJECT_RE.test(name)) {
        return res.status(400).json({ error: 'Invalid sObject name' });
      }
      const result = await describeSObject(config, name, {
        org: org || undefined,
        filter: filter ? String(filter) : undefined,
        tooling: tooling === '1' || tooling === 'true',
      });
      res.json(result);
    } catch (err) {
      res.status(soqlErrorStatus(err)).json({ error: err.message });
    }
  });

  app.get('/api/soql/relationships', apiLimiter, async (req, res) => {
    try {
      const { org, name, direction = 'both' } = req.query;
      if (!checkSoqlOrg(org, res)) return;
      if (typeof name !== 'string' || !SOQL_SOBJECT_RE.test(name)) {
        return res.status(400).json({ error: 'Invalid sObject name' });
      }
      if (!['parent', 'child', 'both'].includes(String(direction))) {
        return res.status(400).json({ error: 'direction must be one of: parent, child, both' });
      }
      const result = await discoverRelationships(config, name, {
        org: org || undefined,
        direction: String(direction),
      });
      res.json(result);
    } catch (err) {
      res.status(soqlErrorStatus(err)).json({ error: err.message });
    }
  });

  app.post('/api/soql/validate', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { query, org, tooling = false, localOnly = false } = req.body ?? {};
      if (!checkSoqlOrg(org, res)) return;
      if (!checkSoqlQueryText(query, res)) return;
      // validateQuery only throws on unexpected failures — an invalid query is
      // a 200 with { valid: false, errors } (the org's verdict, verbatim).
      const result = await validateQuery(config, query, {
        org: org || undefined,
        tooling: Boolean(tooling),
        localOnly: Boolean(localOnly),
      });
      res.json(result);
    } catch (err) {
      res.status(soqlErrorStatus(err)).json({ error: err.message });
    }
  });

  app.post('/api/soql/plan', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { query, org, apiVersion } = req.body ?? {};
      if (!checkSoqlOrg(org, res)) return;
      if (!checkSoqlQueryText(query, res)) return;
      if (apiVersion !== undefined && !/^\d+(\.\d+)?$/.test(String(apiVersion))) {
        return res.status(400).json({ error: `Invalid apiVersion. Expected e.g. "${defaultApiVersion()}".` });
      }
      const result = await explainQuery(config, query, {
        org: org || undefined,
        apiVersion: apiVersion ? String(apiVersion) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(soqlErrorStatus(err)).json({ error: err.message });
    }
  });

  app.post('/api/soql/query', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { query, org, limit, tooling = false, allRows = false } = req.body ?? {};
      if (!checkSoqlOrg(org, res)) return;
      if (!checkSoqlQueryText(query, res)) return;
      // No `out`/`format` here on purpose: the runner's file export is a CLI
      // concern. The GUI downloads client-side; `csv` below reuses the runner's
      // own CSV shaping so there is exactly one export format per kind.
      const result = await runQuery(config, query, {
        org: org || undefined,
        limit: limit ?? undefined,
        tooling: Boolean(tooling),
        allRows: Boolean(allRows),
      });
      res.json({ ...result, csv: toCsv(result.records) });
    } catch (err) {
      res.status(soqlErrorStatus(err)).json({ error: err.message });
    }
  });

  app.post('/api/soql/sosl', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { query, org, limit } = req.body ?? {};
      if (!checkSoqlOrg(org, res)) return;
      if (!checkSoqlQueryText(query, res)) return;
      const result = await runSearch(config, query, {
        org: org || undefined,
        limit: limit ?? undefined,
      });
      res.json({ ...result, csv: toCsv(result.records) });
    } catch (err) {
      res.status(soqlErrorStatus(err)).json({ error: err.message });
    }
  });

  app.post('/api/manifest/add-component', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { relPath, type, member } = req.body ?? {};
      if (!relPath || !type || !member) {
        return res.status(400).json({ error: 'relPath, type, and member are required' });
      }
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(String(type))) {
        return res.status(400).json({ error: 'Invalid metadata type name' });
      }
      if (path.isAbsolute(relPath) || !/^[A-Za-z0-9_.\-/]+$/.test(relPath) || relPath.includes('..')) {
        return res.status(400).json({ error: 'Invalid path' });
      }

      const projectRoot = config._projectRoot ?? process.cwd();
      const absPath = path.resolve(projectRoot, relPath);
      if (!absPath.startsWith(projectRoot + path.sep) && absPath !== projectRoot) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      const deployedDir = path.join(projectRoot, config.manifestDir ?? 'manifest/release', 'deployed');
      if (absPath.startsWith(deployedDir + path.sep) || absPath === deployedDir) {
        return res.status(403).json({ error: 'Deployed manifests are read-only' });
      }

      const xml = await readFileContained(projectRoot, absPath, { label: 'manifest' });
      const updatedXml = addComponentToXml(xml, type, member);
      await writeFileContained(projectRoot, absPath, updatedXml, { label: 'manifest' });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/manifest/detect-tests', apiLimiter, async (req, res) => {
    try {
      const { path: relPath } = req.query;
      if (!relPath) return res.status(400).json({ error: 'path is required' });

      const projectRoot = config._projectRoot ?? process.cwd();
      const absPath = path.resolve(projectRoot, String(relPath));
      if (!absPath.startsWith(projectRoot + path.sep)) return res.status(403).json({ error: 'Forbidden' });

      if (!(await fs.pathExists(absPath))) return res.status(404).json({ error: 'Manifest not found' });

      const xml = await readFileContained(projectRoot, absPath, { label: 'manifest' });

      // Ported logic from deployment-assistant.sh:
      // Extract <types> block where <name>ApexClass</name> exists
      const typeBlocks = xml.split(/<\/types>/);
      const apexClasses = [];

      for (const block of typeBlocks) {
        if (block.includes('<name>ApexClass</name>')) {
          const members = block.match(/<members>([^<]+)<\/members>/g) || [];
          for (const m of members) {
            const name = m.replace(/<\/?members>/g, '');
            // Filter for classes likely to be tests: ends with Test, _Test, Tests, or has Test followed by capital
            if (/(?:Test|_Test|Tests)$/i.test(name) || /Test[A-Z]/.test(name)) {
              apexClasses.push(name);
            }
          }
        }
      }

      res.json({ tests: apexClasses });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Release Hub: AI code review (SSE) ─────────────────────────────────────

  app.post('/api/review', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    const { base = 'main' } = req.body ?? {};
    if (!isSafeGitRef(base)) {
      return res.status(400).json({ error: 'Invalid base ref' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const send = (payload) => {
      if (!res.writableEnded) res.write('data: ' + JSON.stringify(payload) + '\n\n');
    };

    try {
      const { isAiAvailable: checkAi, runAiPrompt: runAi } = await import('../ai.js');
      const available = await checkAi(config);
      if (!available) {
        send({ type: 'error', message: 'AI is not available or not configured.' });
        res.end();
        return;
      }

      const projectRoot = config._projectRoot ?? process.cwd();
      const {
        buildProjectContext, readLatestTestRuns, readLatestPreflight,
        buildContextBlock, formatTestRunsSection, formatPreflightSection,
        formatMetadataTypesSection,
      } = await import('../ai-context.js');
      const { parseDiffToMetadata } = await import('../metadata-mapper.js');

      const [diffResult, nameStatusResult] = await Promise.all([
        execa('git', ['diff', `${base}...HEAD`], { cwd: projectRoot, reject: false }),
        execa('git', ['diff', '--name-status', `${base}...HEAD`], { cwd: projectRoot, reject: false }),
      ]);
      const diff = diffResult.stdout || '';

      if (!diff.trim()) {
        send({ type: 'log', line: `No changes found between ${base} and HEAD.`, ts: new Date().toISOString() });
        send({ type: 'result', exitCode: 0, content: '' });
        res.end();
        return;
      }

      const [projectCtx, testRuns, preflight] = await Promise.all([
        buildProjectContext(config),
        readLatestTestRuns(config, 3),
        readLatestPreflight(config),
      ]);
      const metadataTypes = parseDiffToMetadata(nameStatusResult.stdout || '');
      const contextBlock = buildContextBlock([
        projectCtx,
        formatMetadataTypesSection(metadataTypes),
        formatTestRunsSection(testRuns),
        formatPreflightSection(preflight),
      ]);

      const reviewPrompt = await getPrompt('review', config._configDir);

      send({ type: 'log', line: `Reviewing ${diff.split('\n').length} lines of diff vs ${base}...`, ts: new Date().toISOString() });

      const prompt = contextBlock ? `${contextBlock}\n\n${reviewPrompt}${diff}` : reviewPrompt + diff;
      const result = await runAi(prompt, {
        config,
        allowedTools: ['Read', 'Grep'],
        cwd: projectRoot,
        aiEnabled: true,
      });

      if (result?.stdout) {
        for (const line of result.stdout.split('\n')) {
          send({ type: 'log', line: stripAnsi(line), ts: new Date().toISOString() });
        }
      }
      send({ type: 'result', exitCode: result?.exitCode ?? 0, content: result?.stdout ?? '' });
    } catch (err) {
      send({ type: 'error', message: err.message });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // ── Release Hub: AI explain (SSE) ─────────────────────────────────────────

  app.post('/api/explain', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    const { logPath } = req.body ?? {};

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const send = (payload) => {
      if (!res.writableEnded) res.write('data: ' + JSON.stringify(payload) + '\n\n');
    };

    try {
      const { isAiAvailable: checkAi, runAiPrompt: runAi } = await import('../ai.js');
      const projectRoot = config._projectRoot ?? process.cwd();

      // Resolve log file
      let resolvedLogPath;
      if (logPath) {
        if (path.isAbsolute(logPath) || logPath.includes('..')) {
          send({ type: 'error', message: 'Invalid path' });
          res.end();
          return;
        }
        const abs = path.resolve(projectRoot, logPath);
        if (!abs.startsWith(projectRoot + path.sep) && abs !== projectRoot) {
          send({ type: 'error', message: 'Forbidden path' });
          res.end();
          return;
        }
        resolvedLogPath = abs;
      } else {
        // Find most recent .log file
        const { glob } = await import('glob');
        const candidates = await glob('**/*.log', { cwd: logDir, absolute: true });
        if (candidates.length === 0) {
          send({ type: 'error', message: 'No log files found in logs directory.' });
          res.end();
          return;
        }
        const statted = await Promise.all(candidates.map(async (p) => ({ path: p, mtime: (await fs.stat(p)).mtimeMs })));
        statted.sort((a, b) => b.mtime - a.mtime);
        resolvedLogPath = statted[0].path;
        send({ type: 'log', line: `Analyzing log: ${path.relative(projectRoot, resolvedLogPath)}`, ts: new Date().toISOString() });
      }

      const MAX_LOG_BYTES = 512 * 1024;
      let logContent;
      try {
        logContent = await readFileContained(projectRoot, resolvedLogPath, { label: 'log' });
      } catch (err) {
        // A missing file is a 404-shaped condition, not a containment refusal. Without this
        // the SSE stream reported "resolves outside the project" for a path the caller simply
        // mistyped.
        if (err?.code === 'ENOENT') {
          send({ type: 'error', message: `Log file not found: ${path.relative(projectRoot, resolvedLogPath)}` });
          res.end();
          return;
        }
        throw err;
      }
      if (logContent.length > MAX_LOG_BYTES) logContent = logContent.slice(-MAX_LOG_BYTES);

      const available = await checkAi(config);
      if (!available) {
        const { runHeuristicAnalysis } = await import('../explain-heuristics.js');
        const { markdown } = runHeuristicAnalysis(logContent);
        send({ type: 'log', line: 'AI not configured — running heuristic pattern scan.', ts: new Date().toISOString() });
        send({ type: 'result', exitCode: 0, content: markdown, source: 'heuristic' });
        res.end();
        return;
      }

      const {
        buildProjectContext, readLatestTestRuns, readLatestPreflight, readDeployHistory,
        buildContextBlock, formatTestRunsSection, formatPreflightSection, formatDeployHistorySection,
      } = await import('../ai-context.js');

      const [projectCtx, testRuns, preflight, deployHistory] = await Promise.all([
        buildProjectContext(config),
        readLatestTestRuns(config, 1),
        readLatestPreflight(config),
        readDeployHistory(config, 3),
      ]);
      const contextBlock = buildContextBlock([
        projectCtx,
        formatTestRunsSection(testRuns),
        formatPreflightSection(preflight),
        formatDeployHistorySection(deployHistory),
      ]);

      const explainPrompt = await getPrompt('explain', config._configDir);

      const prompt = contextBlock ? `${contextBlock}\n\n${explainPrompt}${logContent}` : explainPrompt + logContent;
      const result = await runAi(prompt, {
        config,
        allowedTools: ['Read', 'Grep'],
        cwd: projectRoot,
        aiEnabled: true,
      });

      if (result?.stdout) {
        for (const line of result.stdout.split('\n')) {
          send({ type: 'log', line: stripAnsi(line), ts: new Date().toISOString() });
        }
      }
      send({ type: 'result', exitCode: result?.exitCode ?? 0, content: result?.stdout ?? '', source: 'ai' });
    } catch (err) {
      send({ type: 'error', message: err.message });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // ── Explain: list available log files ─────────────────────────────────────

  app.get('/api/logs/list', apiLimiter, async (_req, res) => {
    try {
      if (!(await fs.pathExists(logDir))) {
        return res.json({ files: [] });
      }
      const { glob } = await import('glob');
      // Root .log files + deploy/rollback .json archives
      const patterns = ['*.log', 'deploy-results/*.json', 'rollback-results/*.json'];
      const logFiles = await glob(patterns, { cwd: logDir });

      const statted = await Promise.all(
        logFiles.map(async (name) => ({
          name,
          mtime: (await fs.stat(path.join(logDir, name))).mtimeMs,
        }))
      );
      statted.sort((a, b) => b.mtime - a.mtime);
      const projectRoot = config._projectRoot ?? process.cwd();
      const logRelDir = path.relative(projectRoot, logDir);
      res.json({ files: statted.slice(0, 50).map((f) => path.join(logRelDir, f.name)) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Quality: AI fix plan (SSE) ────────────────────────────────────────────

  app.post('/api/quality/fix-plan', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const send = (payload) => {
      if (!res.writableEnded) res.write('data: ' + JSON.stringify(payload) + '\n\n');
    };

    try {
      const { isAiAvailable: checkAi, runAiPrompt: runAi } = await import('../ai.js');
      const available = await checkAi(config);
      if (!available) {
        send({ type: 'error', message: 'AI is not available or not configured.' });
        res.end();
        return;
      }

      const {
        buildProjectContext, readLatestTestRuns, readLatestPreflight,
        buildContextBlock, formatTestRunsSection, formatPreflightSection,
      } = await import('../ai-context.js');

      const qualityLog = await readLatestLog(logDir, 'quality');

      const [projectCtx, testRuns, preflight] = await Promise.all([
        buildProjectContext(config),
        readLatestTestRuns(config, 5),
        readLatestPreflight(config),
      ]);

      const qualitySection = qualityLog
        ? `## QUALITY ANALYSIS RESULTS\n${JSON.stringify(qualityLog?.data ?? qualityLog, null, 2)}`
        : '';

      const fixPlanPrompt = await getPrompt('quality-fix-plan', config._configDir);

      const prompt = buildContextBlock([
        projectCtx,
        formatTestRunsSection(testRuns),
        formatPreflightSection(preflight),
        qualitySection,
        fixPlanPrompt,
      ]).trimEnd();
      const projectRoot = config._projectRoot ?? process.cwd();

      send({ type: 'log', line: 'Building AI fix plan...', ts: new Date().toISOString() });

      const result = await runAi(prompt, {
        config,
        allowedTools: ['Read', 'Grep'],
        cwd: projectRoot,
        aiEnabled: true,
      });

      if (result?.stdout) {
        for (const line of result.stdout.split('\n')) {
          send({ type: 'log', line: stripAnsi(line), ts: new Date().toISOString() });
        }
      }
      send({ type: 'result', exitCode: result?.exitCode ?? 0, content: result?.stdout ?? '' });
    } catch (err) {
      send({ type: 'error', message: err.message });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // ── AI chat (SSE) ─────────────────────────────────────────────────────────

  app.post('/api/ai/chat', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    const { messages, pageContext } = req.body ?? {};

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    let aborted = false;
    let aiProc = null;
    req.on('close', () => { aborted = true; if (aiProc && !aiProc.killed) aiProc.kill(); });

    const send = (payload) => {
      if (!res.writableEnded && !aborted) res.write('data: ' + JSON.stringify(payload) + '\n\n');
    };

    try {
      if (!messages || !Array.isArray(messages) || messages.length === 0) {
        send({ type: 'error', message: 'messages array is required' });
        res.end();
        return;
      }

      const messagesValid = messages.every(
        (m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'
      );
      if (!messagesValid) {
        send({ type: 'error', message: 'Each message must have role (user|assistant) and string content' });
        res.end();
        return;
      }
      if (messages.length > 100) {
        send({ type: 'error', message: 'Conversation too long (max 100 messages)' });
        res.end();
        return;
      }
      const totalChars = messages.reduce((n, m) => n + m.content.length, 0);
      if (totalChars > 200_000) {
        send({ type: 'error', message: 'Message content too large' });
        res.end();
        return;
      }

      const rawContext = pageContext?.data ? JSON.stringify(pageContext.data, null, 2) : 'No context provided';
      const contextStr = rawContext.length > 32768 ? rawContext.slice(0, 32768) + '\n...(truncated)' : rawContext;
      const safePage = String(pageContext?.page || 'Dashboard').slice(0, 64);

      const chatTemplate = await getPrompt('ai-chat', config._configDir);
      const systemPrompt = interpolate(chatTemplate, {
        projectName: config.projectName || 'Salesforce Project',
        defaultOrg: config.defaultOrg || 'not set',
        sourceApiVersion: config.sourceApiVersion || 'not set',
        safePage,
        contextStr,
      });

      const { isAiAvailable, streamAiResponse } = await import('../ai.js');
      if (!(await isAiAvailable(config))) {
        send({ type: 'error', message: 'AI is not available or not configured.' });
        res.end();
        return;
      }

      await streamAiResponse(messages, systemPrompt, { config }, (text) => send({ type: 'chunk', text }), (proc) => { aiProc = proc; });
      send({ type: 'done' });
    } catch (err) {
      send({ type: 'error', message: err.message });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // ── Prompt management ─────────────────────────────────────────────────────

  app.get('/api/prompts', apiLimiter, async (_req, res) => {
    try {
      const prompts = await getAllPrompts(config._configDir);
      res.json({ prompts });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.patch('/api/prompts/:key', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { key } = req.params;
      const { value } = req.body ?? {};
      if (typeof value !== 'string') return res.status(400).json({ error: 'value must be a string' });
      if (!config._configDir) return res.status(503).json({ error: 'Project not initialized' });
      await setPromptOverride(key, value, config._configDir);
      res.json({ ok: true, key });
    } catch (err) {
      res.status(err.message.startsWith('Unknown') ? 404 : 500).json({ error: err.message });
    }
  });

  app.delete('/api/prompts/:key', apiLimiter, async (req, res) => {
    if (!requireCsrfToken(req, res, csrfToken)) return;
    try {
      const { key } = req.params;
      if (!config._configDir) return res.status(503).json({ error: 'Project not initialized' });
      await resetPromptOverride(key, config._configDir);
      res.json({ ok: true, key });
    } catch (err) {
      res.status(err.message.startsWith('Unknown') ? 404 : 500).json({ error: err.message });
    }
  });

  // ── Dependencies: Tooling API graph ───────────────────────────────────────

  /** 5-minute in-memory cache keyed by `org|types` */
  const depCache = new Map();
  const DEP_CACHE_TTL_MS = 5 * 60 * 1000;

  /**
   * Parse a package.xml string and return a Set of component names.
   * Includes all <members> values regardless of metadata type.
   */
  function parseManifestComponents(xml) {
    const members = new Set();
    const matches = xml.matchAll(/<members>([^<]+)<\/members>/g);
    for (const m of matches) {
      const name = m[1].trim();
      if (name && name !== '*') members.add(name);
    }
    return members;
  }

  /** Standard Salesforce types that are always present in an org — skip missing checks for these. */
  const STANDARD_REF_TYPES = new Set([
    'CustomObject', 'StandardEntity', 'CustomField', 'FlowDefinition',
    'StandardField', 'AuraDefinitionBundle', 'LightningComponentBundle',
  ]);

  /** Default graph source types = flow-core's default-on set (keeps API ⇄ GUI in lockstep). */
  const DEFAULT_GRAPH_TYPES = GRAPH_SOURCE_TYPES
    .filter((t) => t.graphDefaultOn)
    .map((t) => t.type)
    .join(',');

  app.get('/api/dependencies', apiLimiter, async (req, res) => {
    try {
      const { org, types = DEFAULT_GRAPH_TYPES } = req.query;
      if (!org || typeof org !== 'string' || !org.trim()) {
        return res.status(400).json({ error: 'org is required' });
      }
      // Sanitize: org aliases are alphanumeric + hyphens/underscores/dots only
      const safeOrg = String(org).trim();
      if (!/^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/.test(safeOrg)) {
        return res.status(400).json({ error: 'Invalid org alias' });
      }

      const typeList = String(types)
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .filter((t) => /^[A-Za-z][A-Za-z0-9]*$/.test(t)); // only valid SF type names
      if (!typeList.length) {
        return res.status(400).json({ error: 'types must contain at least one valid metadata type' });
      }

      const cacheKey = `${safeOrg}|${typeList.sort().join(',')}`;
      const cached = depCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < DEP_CACHE_TTL_MS) {
        return res.json(cached.data);
      }

      const DEP_ROW_LIMIT = 5000;
      const inClause = typeList.map((t) => `'${t}'`).join(',');
      const soql = [
        'SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType,',
        'RefMetadataComponentId, RefMetadataComponentName, RefMetadataComponentType',
        'FROM MetadataComponentDependency',
        `WHERE MetadataComponentType IN (${inClause})`,
        `LIMIT ${DEP_ROW_LIMIT}`,
      ].join(' ');

      let records = [];
      try {
        records = await runToolingQuery(soql, safeOrg);
      } catch (err) {
        return res.status(500).json({ error: err.message });
      }

      // Build graph — deduplicate nodes by id
      const nodesById = new Map();
      const edges = [];
      const edgeSet = new Set();

      for (const rec of records) {
        const srcId = rec.MetadataComponentId;
        const srcName = rec.MetadataComponentName;
        const srcType = rec.MetadataComponentType;
        const refId = rec.RefMetadataComponentId;
        const refName = rec.RefMetadataComponentName;
        const refType = rec.RefMetadataComponentType;

        if (srcId && !nodesById.has(srcId)) {
          nodesById.set(srcId, { id: srcId, name: srcName, type: srcType });
        }
        if (refId && !nodesById.has(refId)) {
          nodesById.set(refId, { id: refId, name: refName, type: refType });
        }
        if (srcId && refId) {
          const edgeKey = `${srcId}|${refId}`;
          if (!edgeSet.has(edgeKey)) {
            edgeSet.add(edgeKey);
            edges.push({ source: srcId, target: refId });
          }
        }
      }

      const nodes = [...nodesById.values()];
      const truncated = records.length === DEP_ROW_LIMIT;
      const payload = {
        nodes,
        edges,
        cachedAt: new Date().toISOString(),
        nodeCount: nodes.length,
        edgeCount: edges.length,
        truncated,
        ...(truncated ? { limit: DEP_ROW_LIMIT } : {}),
      };

      depCache.set(cacheKey, { ts: Date.now(), data: payload });
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Dependencies: seed resolution + expand-on-click neighbors (Tier 2) ──────

  const DEP_ORG_RE = /^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/;

  /** Run a Tooling SOQL query and return its records, or throw with an sf-extracted message. */
  async function runToolingQuery(soql, safeOrg) {
    try {
      return await orgQuery(safeOrg, soql, { tooling: true });
    } catch (execErr) {
      // orgQuery already surfaces sf's structured error message.
      const e = new Error(execErr.message ?? 'sf command failed');
      e.isSfError = true;
      throw e;
    }
  }

  app.get('/api/dependencies/resolve', apiLimiter, async (req, res) => {
    try {
      const safeOrg = String(req.query.org ?? '').trim();
      if (!safeOrg || !DEP_ORG_RE.test(safeOrg)) {
        return res.status(400).json({ error: 'Invalid or missing org alias' });
      }
      const safeType = String(req.query.type ?? '').trim();
      if (!GRAPH_SOURCE_TYPES.some((t) => t.type === safeType)) {
        return res.status(400).json({ error: 'Invalid metadata type' });
      }
      const safeName = String(req.query.name ?? '').trim();
      if (!safeName) return res.status(400).json({ error: 'name is required' });

      // CustomObject (and any non-CLI-resolvable graph type) has no resolver: reject as a seed.
      let soql;
      try {
        soql = resolveQueryFor(safeType, safeName);
      } catch {
        return res.status(400).json({ error: `${safeType} cannot be resolved by name — use it as a neighbor instead` });
      }

      let records;
      try {
        records = await runToolingQuery(soql, safeOrg);
      } catch (err) {
        return res.status(500).json({ error: err.message });
      }
      if (!records.length) return res.json({ found: false, name: safeName, type: safeType });
      return res.json({ found: true, id: records[0].Id, name: safeName, type: safeType });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/dependencies/neighbors', apiLimiter, async (req, res) => {
    try {
      const safeOrg = String(req.query.org ?? '').trim();
      if (!safeOrg || !DEP_ORG_RE.test(safeOrg)) {
        return res.status(400).json({ error: 'Invalid or missing org alias' });
      }
      const safeId = String(req.query.id ?? '').trim();
      if (!/^[A-Za-z0-9]{15,18}$/.test(safeId)) {
        return res.status(400).json({ error: 'Invalid component id' });
      }
      let cap = parseInt(req.query.cap, 10);
      if (!Number.isFinite(cap)) cap = 50;
      cap = Math.max(1, Math.min(200, cap));

      let refRows, refByRows;
      try {
        [refRows, refByRows] = await Promise.all([
          runToolingQuery(neighborsQuery(safeId, 'references', cap), safeOrg),
          runToolingQuery(neighborsQuery(safeId, 'referencedBy', cap), safeOrg),
        ]);
      } catch (err) {
        return res.status(500).json({ error: err.message });
      }

      const nodesById = new Map();
      const edges = [];
      const edgeSet = new Set();
      const addNode = (id, name, type) => { if (id && !nodesById.has(id)) nodesById.set(id, { id, name, type }); };
      const addEdge = (source, target) => {
        const key = `${source}|${target}`;
        if (source && target && !edgeSet.has(key)) { edgeSet.add(key); edges.push({ source, target }); }
      };

      const refHasMore = refRows.length > cap;
      const refByHasMore = refByRows.length > cap;
      const refShown = refRows.slice(0, cap);
      const refByShown = refByRows.slice(0, cap);

      for (const r of refShown) {
        addNode(r.RefMetadataComponentId, r.RefMetadataComponentName, r.RefMetadataComponentType);
        addEdge(safeId, r.RefMetadataComponentId);
      }
      for (const r of refByShown) {
        addNode(r.MetadataComponentId, r.MetadataComponentName, r.MetadataComponentType);
        addEdge(r.MetadataComponentId, safeId);
      }

      return res.json({
        nodes: [...nodesById.values()],
        edges,
        references: { hasMore: refHasMore, shown: refShown.length },
        referencedBy: { hasMore: refByHasMore, shown: refByShown.length },
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/dependencies/gaps', apiLimiter, async (req, res) => {
    try {
      const name = String(req.query.name ?? '').trim();
      if (!name) return res.status(400).json({ error: 'name is required' });
      const type = String(req.query.type ?? '').trim();
      if (!GRAPH_SOURCE_TYPES.some((t) => t.type === type)) {
        return res.status(400).json({ error: 'Invalid metadata type' });
      }
      const org = req.query.org ? String(req.query.org).trim() : undefined;
      if (org && !DEP_ORG_RE.test(org)) return res.status(400).json({ error: 'Invalid org alias' });
      const config = await loadConfig();
      const report = await runGapReport(config, { name, type, org });
      res.json(report);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/dependencies/preflight', apiLimiter, async (req, res) => {
    try {
      const { manifest: manifestParam, org } = req.query;
      if (!manifestParam || typeof manifestParam !== 'string' || !manifestParam.trim()) {
        return res.status(400).json({ error: 'manifest is required' });
      }
      if (!org || typeof org !== 'string' || !org.trim()) {
        return res.status(400).json({ error: 'org is required' });
      }

      // Validate org alias
      const safeOrg = String(org).trim();
      if (!/^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/.test(safeOrg)) {
        return res.status(400).json({ error: 'Invalid org alias' });
      }

      // Only accept relative paths; validate character set before resolving
      const projectRoot = config._projectRoot ?? process.cwd();
      if (path.isAbsolute(manifestParam) || !/^[A-Za-z0-9_.\-/]+$/.test(manifestParam) || manifestParam.includes('..')) {
        return res.status(400).json({ error: 'Invalid manifest path' });
      }
      const absManifest = path.resolve(projectRoot, manifestParam);
      if (!absManifest.startsWith(projectRoot + path.sep)) {
        return res.status(403).json({ error: 'Forbidden: manifest path outside project root' });
      }
      if (!(await fs.pathExists(absManifest))) {
        return res.status(404).json({ error: 'Manifest file not found' });
      }

      const xml = await readFileContained(projectRoot, absManifest, { label: 'manifest' });
      const manifestComponents = parseManifestComponents(xml);

      if (!manifestComponents.size) {
        return res.json({ status: 'pass', missing: [], warnings: [] });
      }

      // Build SOQL scoped to the manifest's component names
      const nameList = [...manifestComponents].map((n) => `'${n.replace(/'/g, "''")}'`).join(',');

      // Guard against MALFORMED_QUERY: SOQL IN clause has a character limit
      if (nameList.length > 15000) {
        return res.status(200).json({
          status: 'warn',
          missing: [],
          warnings: [{ name: 'MANIFEST_TOO_LARGE', type: 'system', referencedBy: [`Manifest has ${manifestComponents.size} components; dependency check limited to first batch`] }],
        });
      }

      const soql = [
        'SELECT MetadataComponentName, MetadataComponentType,',
        'RefMetadataComponentName, RefMetadataComponentType',
        'FROM MetadataComponentDependency',
        `WHERE MetadataComponentName IN (${nameList})`,
      ].join(' ');

      let records = [];
      try {
        records = await runToolingQuery(soql, safeOrg);
      } catch (execErr) {
        const errMsg = execErr.message;
        // MetadataComponentDependency is a capability-gated Tooling object: some
        // orgs (Dev Hub / Developer Edition) reject the query (INVALID_TYPE /
        // INVALID_FIELD "…is unknown"). A rejected query means "this org can't run
        // the dependency check", not "the manifest is bad" — degrade to warn so the
        // Preflight page shows a tidy "unavailable" note instead of a raw 500 dump,
        // matching the audit/monitor runners' degrade-to-warn (never error) pattern.
        return res.status(200).json({
          status: 'warn',
          missing: [],
          warnings: [{
            name: 'DEPENDENCY_API_UNAVAILABLE',
            type: 'system',
            referencedBy: [`Dependency data unavailable in this org (MetadataComponentDependency not queryable): ${String(errMsg).replace(/[\r\n]+/g, ' ').slice(0, 300)}`],
          }],
        });
      }

      // For each dependency: if RefMetadataComponentName is not in the manifest,
      // categorize as either warning (standard type) or missing (custom/unknown type).
      const missingMap = new Map(); // key: `type:name`, value: { name, type, referencedBy: [] }
      const warningsMap = new Map(); // key: `type:name`, value: { name, type, referencedBy: [] }

      for (const rec of records) {
        const refName = rec.RefMetadataComponentName;
        const refType = rec.RefMetadataComponentType;
        const srcName = rec.MetadataComponentName;

        if (!refName) continue;
        if (manifestComponents.has(refName)) continue; // deployed together — OK

        const key = `${refType}:${refName}`;
        const targetMap = STANDARD_REF_TYPES.has(refType) ? warningsMap : missingMap;

        if (!targetMap.has(key)) {
          targetMap.set(key, { name: refName, type: refType, referencedBy: [] });
        }
        const entry = targetMap.get(key);
        if (srcName && !entry.referencedBy.includes(srcName)) {
          entry.referencedBy.push(srcName);
        }
      }

      const missing = [...missingMap.values()];
      const warnings = [...warningsMap.values()];
      let status = 'pass';
      if (missing.length > 0) {
        status = 'fail';
      } else if (warnings.length > 0) {
        status = 'warn';
      }

      res.json({ status, missing, warnings });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── AI availability ────────────────────────────────────────────────────────

  app.get('/api/ai/available', apiLimiter, async (_req, res) => {
    try {
      const { isAiAvailable } = await import('../ai.js');
      const available = await isAiAvailable(config);
      res.json({ available, enabled: !!config.features?.ai, provider: config.ai?.provider ?? null });
    } catch {
      res.json({ available: false, enabled: false, provider: null });
    }
  });

  // ── Capability dashboards: scratch / data / docs / coverage ────────────────
  // These shell out to the `sfdt` binary itself with `--json` and unwrap the
  // sf-native `{ status, result, warnings }` envelope (see src/lib/output.js).
  // Read-only commands only — write actions (scratch fill, docs generate) stay
  // in the CLI / CommandRunner stream path.
  const runSfdtJson = async (args) => {
    const { stdout } = await execa(process.argv[0], [process.argv[1], ...args, '--json'], {
      cwd: config._projectRoot ?? process.cwd(),
      reject: false, // emitJsonError still prints the envelope on non-zero exit
    });
    let envelope;
    try { envelope = JSON.parse(stdout); }
    catch { throw new Error(`sfdt ${args.join(' ')} did not return valid JSON`); }
    if (envelope && typeof envelope.status === 'number' && envelope.status !== 0) {
      throw new Error(envelope.message || `sfdt ${args.join(' ')} failed`);
    }
    return envelope?.result ?? null;
  };

  app.get('/api/scratch', apiLimiter, async (_req, res) => {
    try {
      const [pool, list] = await Promise.all([
        runSfdtJson(['scratch', 'pool', 'status']),
        runSfdtJson(['scratch', 'list']),
      ]);
      res.json({
        pool: pool ?? { size: 0, members: [] },
        orgs: list?.orgs ?? [],
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/data', apiLimiter, async (_req, res) => {
    try {
      const result = await runSfdtJson(['data', 'list']);
      res.json({ sets: result?.sets ?? [] });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/coverage', apiLimiter, async (_req, res) => {
    try {
      const result = await runSfdtJson(['coverage']);
      res.json(result ?? { org: null, threshold: null, orgWide: null, belowThreshold: false, classes: [] });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Docs has no read-only query command — generation is a write action. Surface
  // the configured docs settings + AI gate so the page can show status and a
  // "generate" trigger note instead of shelling out.
  app.get('/api/docs', apiLimiter, (_req, res) => {
    const docs = config.docs ?? {};
    res.json({
      config: {
        outputDir:  docs.outputDir  ?? 'docs',
        ai:         docs.ai         ?? false,
        diagrams:   docs.diagrams   ?? false,
        roleGuides: docs.roleGuides ?? false,
        roles:      docs.roles      ?? [],
      },
      aiEnabled: !!config.features?.ai,
      note: 'Run `sfdt docs generate` to build the MkDocs site (a write action). This panel reflects the current docs configuration.',
    });
  });

  // ── Static: serve pre-built React app ──────────────────────────────────────

  if (fs.existsSync(GUI_DIST)) {
    app.use(express.static(GUI_DIST)); // codeql[js/missing-rate-limiting] - localhost-only dev server; static asset delivery does not require rate limiting

    // SPA fallback — all non-API routes return index.html
    app.use(apiLimiter, (_req, res) => {
      res.sendFile(path.join(GUI_DIST, 'index.html'));
    });
  } else {
    // GUI not built yet — serve a helpful plain-HTML placeholder
    app.get('/', (_req, res) => {
      res.send(buildPlaceholderHtml(version));
    });
  }

  app.cleanup = async () => {};

  return app;
}

/**
 * Start the GUI server.
 *
 * @param {number} port
 * @param {object} config
 * @param {string} version
 * @returns {Promise<import('http').Server>}
 */
export async function startGuiServer(port, config, version) {
  const app = createGuiApp(config, version, port);

  return new Promise((resolve, reject) => {
    const server = app.listen(port, '127.0.0.1', () => {
      server.cleanup = app.cleanup;
      server.launchToken = app.launchToken;
      resolve(server);
    });
    server.once('error', reject);
  });
}

