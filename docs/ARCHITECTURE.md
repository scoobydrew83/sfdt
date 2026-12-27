# SFDT Architecture

> For end-user command walkthroughs see [USAGE.md](USAGE.md); for the MCP server see
> [MCP.md](MCP.md). This document is for contributors: how the pieces fit, why they fit that way,
> and what to touch when you add things.

## 1. System context

SFDT (Salesforce DevTools) is a DevOps toolkit for any Salesforce DX project: deployment,
testing, org health, quality analysis, metadata intelligence, and release management. It is
deliberately generic — no org aliases, branch names, or project-specific values are baked in.

One codebase ships several **surfaces** over the same engine:

| Surface | What it is | Entry |
|---------|-----------|-------|
| CLI | `@sfdt/cli` on npm; the engine everything else drives | `sfdt <command>` |
| GUI dashboard | Local Express server + prebuilt React app | `sfdt ui` (port 7654) |
| Chrome extension | "SFDT for Salesforce" — in-page tools on Salesforce Setup/Flow Builder/record pages | `extension/` (WXT) |
| VS Code extension | `sfdt.sfdt-devtools` — CLI-backed command center inside the editor | `vscode/` |
| Salesforce CLI plugin | `@sfdt/plugin` — exposes every command as `sf sfdt <command>` | `packages/plugin/` |
| MCP server | Read/write tools for AI agents over stdio | `sfdt mcp` (`src/lib/mcp-server.js`) |
| GitHub Action | Composite action, `uses: scoobydrew83/sfdt@v0` | `action.yml` |
| Docker / Homebrew | GHCR multi-arch image; Homebrew tap `scoobydrew83/homebrew-sfdt` | `Dockerfile`, tap repo |

The public docs site (https://sfdt.dev/) lives in a separate repo (`sfdt-site`) and must be
updated alongside any user-facing change here.

The CLI is pure ESM, no transpilation, targeting Node `>=22.19.0` (the `engines` floor in
`package.json` — `tools/check-node-version-consistency.mjs` enforces that every other place a
Node version appears agrees with it).

## 2. Package topology

The repo is an npm-workspaces monorepo. Root = `@sfdt/cli`; workspaces = `gui`, `extension`,
`host`, `vscode`, `packages/*` (see `generated/packages.json` for the authoritative list with
versions).

```
@sfdt/flow-core (packages/flow-core)   pure-TS shared core, zero UI deps
        ▲            ▲          ▲           ▲
        │            │          │           │
   @sfdt/cli       gui/    extension/    host/ (@sfdt/host)
        ▲
        │ (spawns the sfdt binary / reads its JSON output)
   @sfdt/plugin (packages/plugin)   ·   vscode/ (sfdt-devtools)
```

- **`@sfdt/flow-core`** is the only shared library. It is built with `tsc` to `dist/`, and every
  other build (`build:gui`, `build:ext`, `build:vscode`, `pretest`) builds it first because
  package `exports` resolve to the compiled output.
- **`@sfdt/plugin`** resolves `@sfdt/cli` at runtime via `require.resolve` (overridable with
  `SFDT_CLI_ENTRYPOINT`); its codegen and tests import the CLI from local source by relative
  path, because npm does not symlink the monorepo *root* package into `node_modules`. It
  declares `@sfdt/cli` as a `>=` dependency (not an exact pin) so the version-bump commit's
  `npm ci` never 404s on a not-yet-published version; the two always publish together.
- **`@sfdt/host`** (deprecated, see §7) is launched by Chrome (not by the CLI), so it cannot
  discover a project from its cwd — it reads a pointer file (`~/.config/sfdt-host.json`, written by
  `sfdt extension install-host`) to find the project's `logs/` and `.sfdt/config.json`.
- **`vscode/`** publishes to the Marketplace, which rejects scoped names — its manifest `name`
  is unscoped (`sfdt-devtools`), so root scripts select it by path (`-w vscode`), not by name.

All packages are Apache-2.0; `tools/check-license-consistency.mjs` enforces manifest/LICENSE/prose
agreement.

## 3. CLI command lifecycle

```
bin/sfdt.js
  → createCli()                 src/cli.js — builds the Commander program, registers every
                                src/commands/*.js module (one register function per command)
  → program.parseAsync(argv)
        → command module action
              → src/lib/*.js runner (native Node), or
              → runScript() via src/lib/script-runner.js (shell script)
```

**The SFDT_ env-var contract.** Shell scripts take *no positional configuration*. Before
spawning a script with execa (`stdio: 'inherit'` for full TTY passthrough), `script-runner.js`'s
`buildScriptEnv()` flattens the loaded config into `SFDT_`-prefixed environment variables
(`SFDT_PROJECT_ROOT`, `SFDT_DEFAULT_ORG`, `SFDT_API_VERSION`, …). The full variable table is
maintained in `docs/ENV-VARS.md` — when you add one, update
both `buildScriptEnv()` and that table.

Commands that support `--json` emit the Salesforce sf-native envelope on stdout via
`emitJson()`/`emitJsonError()` in `src/lib/output.js` — `{ status, result, warnings }`. This is a
**stdout-only** contract: on-disk snapshot files stay raw (§8), and the MCP server is the only
consumer that unwraps `.result`.

Package-internal paths (scripts/, templates/, `gui/dist/`) are always resolved from
`import.meta.url`, never from cwd or `config._projectRoot` — a globally installed CLI runs with
its cwd inside the *user's* project. `/validate-npm-paths` checks this before releases.

## 4. Configuration resolution

`sfdt init` creates a per-project `.sfdt/` directory. At load time (`src/lib/config.js`):

1. `.sfdt/config.json` is read and validated with AJV against `src/lib/config-schema.json`
   (`additionalProperties: false` on every object — unknown keys fail fast with a named path).
2. Sibling files (`environments.json`, `pull-config.json`, `test-config.json`) are merged in.
3. The result is enriched from `sfdx-project.json`: `sourceApiVersion`, and `defaultSourcePath`
   derived from `packageDirectories`.
4. Internal keys `_configDir` and `_projectRoot` are attached.

**Three-place lockstep.** Adding a config key means touching: the canonical template
(`src/templates/sfdt.config.json` — `init` deep-merges answers onto it), the AJV schema, and the
consuming code. A key present in the template but missing from the schema fails
`validateConfig()` at runtime.

**Three local stores, three different jobs.** `logs/history.db` (`run-history.js`) indexes RUNS —
counts only, pruned to 200 per type. `logs/audit.json` (`audit-logger.js`) is the GUI's action log —
a JSON array, rewritten whole, capped at 1000. `logs/ledger.jsonl` (`ledger.js`) is the change
ledger: append-only, hash-chained, and the only one that records the STATE a change replaced. The
first two are not append-only — one deletes rows, the other rewrites the file — which is exactly why
the ledger is a third store rather than a column on either. It is also the one carve-out to golden
principle #5: a ledger write that fails aborts the org write it was about to record.

**`.sfdt/` also holds DATA files, which are not config and must not be treated as such.**
`packages.json` (installed-package annotations, `src/lib/packages-runner.js`) and
`telemetry-snapshot.json` live in the same directory but are deliberately absent from
`CONFIG_FILES`: they are not merged into the config object, not validated by the AJV schema, and
carry no three-place obligation. Registering one would drag arbitrary user data through
`additionalProperties: false` and make every new field a schema change. Each data file owns its own
reader, its own validation, and its own `version` field so a future shape change is detectable
rather than silently mis-parsed.

## 5. Script vs native-Node ownership

The original core is bash; new features are native Node. Current split:

- **Still bash** (`scripts/`): the interactive deployment assistant and test runner
  (`scripts/core/`), preflight/drift/rollback/smoke (`scripts/ops/`), Code Analyzer and test
  quality (`scripts/quality/`), shared shell utilities (`scripts/lib/`), and the CI pipeline
  templates + partials (`scripts/ci/`). These are battle-tested `sf`-CLI orchestrations with
  interactive TTY flows that would be costly to port; they stay POSIX-leaning bash and read only
  `SFDT_` vars. Exception: `scripts/postinstall.js` is a Node ESM file run by npm's lifecycle
  hook, not by script-runner.
- **Native Node** (`src/lib/`): everything added since — audit/monitor runners, smart deploy,
  pull (SQLite delta cache), compare, dependencies, doc generator, data runner, scratch pool,
  notifier, run history, retrofit, PR decoration, and all servers. Native code gets structured
  errors, `--json` envelopes, and unit tests; bash gets neither, which is why the boundary only
  moves in one direction.

`src/lib/metadata-mapper.js` resolves source files to metadata types and members through the
Salesforce metadata registry. `src/lib/metadata-registry.js` is the only module that loads
`@salesforce/source-deploy-retrieve` (lazily: the library costs about half a second to load, so
commands that never map a file never pay for it). On top of the mapper, `metadata-delta.js` turns
a git diff into a manifest delta, `deletion-safeguard.js` is its last step before a member is
listed as deleted (nothing at the head ref may be that component; what it holds back is reported
with a reason), `source-inventory.js` lists what a source directory holds, and
`release-manifest.js` writes release manifests. Every surface that maps files goes through them:
`manifest`, smart deploy, `retrofit`, `release`, `compare`, `pr-description` and the dashboard.
The bash twins (`scripts/lib/metadata-parser.sh`, `scripts/lib/git-utils.sh`,
`scripts/core/generate-release-manifest.sh`) are no longer called; they stay until their removal,
with parity tests against the JS engine.

## 6. Shared core: @sfdt/flow-core

`packages/flow-core/src/` is pure TypeScript with no Salesforce or UI dependencies, so the same
logic runs in Node (CLI, host) and the browser (GUI, Chrome extension):

- **Flow analysis & scoring** — `rules.ts`, `scorer.ts`, `flow-quality.ts`, plus
  `subflow-graph.ts`, `trigger-conflicts.ts`, `trigger-order.ts`, `scheduled-calc.ts`.
- **Bridge contract** — `bridge-contract.ts` defines the `SfdtRequest`/`SfdtResponse`
  discriminated union, the protocol version, and a validator (§7).
- **Org release & health** — `org-release.ts`, `org-health-checks.ts`, `health-findings.ts`.
- **Dependency intelligence** — `dependencies.ts` (shared `METADATA_TYPE_REGISTRY` used by both
  the CLI `dependencies` command and the GUI graph) and `dependency-parsers.ts` (source-parsed
  "inferred" edges the Tooling API misses).
- **Misc shared logic** — API-name generation, coverage math, metadata cleaning, prompts.

It publishes to npm first in every release because `@sfdt/cli` depends on it at runtime. The CLI
imports it lazily in server paths so `sfdt ui` can boot with a helpful error before
`npm run build:flow-core` has run in a dev checkout.

## 7. Bridge and native host

The Chrome extension needs local capabilities (drift, quality scoring with project context,
deploys). The HTTP bridge is the supported transport. A second one, the native messaging host, is
deprecated and goes away in a future release; until then both serve one contract:

1. **HTTP bridge** — mounted at `/api/bridge/` by the GUI server (`src/lib/bridge/`):
   - `GET /api/bridge/ping` — CORS-only discovery probe; also delivers the kill-switch list.
   - `POST /api/bridge/exchange` — the request router. Requires a Bearer token and an allowed
     Origin. Payloads are validated by flow-core's contract validator before any handler runs;
     each envelope carries a `requestId` echoed back so concurrent calls pair up.
2. **Native messaging host** (`host/`, deprecated) — in a custom build of the extension only (see
   below), tried after localhost when a user installed one. Chrome launches it via
   `chrome.runtime.connectNative('com.sfdt.host')`; messages are
   length-framed JSON per Chrome's native-messaging protocol. Its dispatcher deliberately mirrors the HTTP one, so the
   extension is written against a single `SfdtRequest`/`SfdtResponse` contract regardless of
   transport.

The published extension does not request Chrome's `nativeMessaging` permission, so the host is
reachable only from a custom build that adds `nativeMessaging`. Nothing under `src/` depends on `host/` except
`sfdt extension install-host`, which loads the installer when it runs: the status and removal code is in
`src/lib/native-host.js`, so users can still remove a host after `host/` is gone.

The contract is versioned (`protocolVersion`, currently 1.5 — see
`generated/bridge-contract.json` for the authoritative kind list). Each kind declares
`mutating` and `nativeHost`. **The native host is read-only by design**: mutating kinds
(`deploy`, `rollback`) and `ai` are bridge-only (`nativeHost: false`) — a Chrome-launched
process with no visible terminal must never deploy or invoke a paid AI backend; those flows
require the user to have deliberately started `sfdt ui`.

**Mutating kinds are bound to the browser's org.** A deploy or a flow activation starts with a
click in a browser tab signed in to one org, while the bridge runs `sf` against the project's
target org (`targetOrg` of the request, else `defaultOrg`). Since protocol 1.5 a `deploy` or
`rollback` request must carry `orgId`, the browser's `Organization.Id`. The runner
(`src/lib/bridge/org-guard.js`) reads the id of the org behind its target alias with
`sf org display` and stops before any other `sf` call unless the two are the same org:
`ORG_MISMATCH` when they differ, `ORG_UNVERIFIED` when the target org's id cannot be read. The
same `sf org display` call returns the username the alias is signed in as, and every later `sf`
call of that request names that username (`--target-org <username>`), not the alias: an alias
re-pointed between the check and the action does not move the action to another org. (One case is
left: the Salesforce CLI reads a `--target-org` value as an alias first, so an alias spelled exactly
like that username would be followed.) If no usable username comes back, the request is refused
(`ORG_UNVERIFIED`).

Each side fails closed on what it can know. The bridge: the validator rejects a `deploy` or
`rollback` without `orgId`, so an extension older than 1.5 cannot change an org through it. The
extension: a bridge older than 1.5 ignores `orgId` and cannot defend itself, so the request must
never reach one. That is enforced in the bridge client itself (`sendOrgBound` in
`extension/lib/sfdt-bridge.ts`), for every caller and every transport setting:

- the two kinds (`ORG_BOUND_KINDS` in the contract) go to the localhost bridge only, never to the
  native host; with the transport set to `native` nothing is sent
- before each request the client pings the URL the request will go to
  (`POST /api/bridge/exchange`, same token) and sends only when the answer is protocol 1.5 or later.
  No other source of a version counts: not the service worker's `GET /api/bridge/ping`
  (`getServerInfo`, which falls back to the native host), not `discover()`, not an earlier request.
  The version is never cached, so an older `sfdt ui` started on the same port is refused on the
  next click
- one attempt: no retry and no fallback to another transport
- `extension/lib/bridge-org.ts` reads the browser's `Organization.Id` and sends nothing when it
  cannot

Not closed: a bridge replaced by an older one between that ping and the request, two HTTP
requests apart. A bridge older than 1.5 rejects nothing it does not know, so the client cannot
close it.

Auth: the bridge token is a user-global secret in `~/.sfdt/bridge-token` (created lazily,
chmod 0600), pasted once into the extension's options page. It is a bearer token rather than the
CSRF token because the bridge serves *cross-origin* callers (Salesforce domains and
`chrome-extension://` origins, matched by anchored regex allowlists in
`src/lib/bridge/middleware.js`).

Kill switch: `.sfdt/feature-flags.json`'s `disabled[]` (managed by `sfdt feature-flags`) is
served through the ping; the extension tears down disabled features mid-session and caches the
list for at most 24h so a dead bridge can't pin features off forever.

## 8. GUI server and security

`sfdt ui` (`src/commands/ui.js` + `src/lib/gui-server/`) starts Express on
`DEFAULT_UI_PORT = 7654` (`src/lib/ui-port.js`), **localhost only**, serving the prebuilt React
app from `gui/dist/` (build with `npm run build:gui`; the server shows build instructions when
dist is absent).

Security model (`src/lib/gui-server/security.js`):

- The browser is opened with a one-time **launch token** in the URL; the app exchanges it at
  `/api/csrf-token` (Bearer) for a per-session **CSRF token**.
- Every mutating `/api/*` route requires the `x-sfdt-csrf` header (constant-time compare). SSE
  endpoints accept `?csrf=` because EventSource cannot set headers — an accepted, documented
  tradeoff.
- An origin guard rejects non-localhost Origins and refuses mutating requests with no Origin at
  all; rate limiting on token endpoints; the bridge routes (§7) carry their own auth.

Long-running operations (preflight, drift, deploys, audits) stream as **Server-Sent Events**
through the shared cli-run helpers (`src/lib/gui-server/cli-run.js`).

**Snapshot files are the cross-surface data contract.** Runners write raw JSON snapshots
(`logs/audit-latest.json`, `logs/monitor-latest.json`, quality/coverage/test logs); the GUI, the
VS Code extension, the MCP server, and the native host all *read the same files* instead of
re-running logic. These files are deliberately not wrapped in the `--json` stdout envelope.

The GUI page registry is `gui/src/routes.js` (`GUI_ROUTES`) — plain JS on purpose so the catalog
generator can import it outside Vite.

## 9. Chrome extension runtime

`extension/` is a WXT + TypeScript project (manifest generated by `wxt.config.ts`; host
permissions cover Salesforce domains plus `http://127.0.0.1/*` for the bridge).

- **Entrypoints**: `content.ts` (the in-page feature engine), `background.ts` (session-cookie
  access — its host allowlist is kept in sync with the bridge's origin allowlist),
  `app/` (a full-page **workspace** tab hosting the larger tools: SOQL runner, REST/SOAP
  explorers, comparisons, etc.), and `options/`.
- **Feature registry** (`extension/lib/feature-registry.ts`): every feature is one file in
  `extension/features/` exporting a manifest (`id`, `name`, `contexts`, optional Zod
  `settingsSchema`) plus lifecycle hooks (`init`/`onActivate`/`refresh`/`teardown`). The
  checked-in `extension/lib/feature-manifests.json` is parity-tested against the real
  registrations and feeds `generated/chrome-features.json`.
- **Contexts** (`extension/lib/context-detector.ts`) classify the current Salesforce page (Flow
  Builder, Setup, Object Manager, record pages, …) via URL + DOM probes; the registry activates
  only matching features and re-inits on SPA navigation.
- **Gating**: a feature runs only if the user hasn't disabled it *and* the remote kill switch
  (§7) hasn't. Most features are standalone; a minority require the bridge (counts in
  `generated/summary.json`).

## 10. VS Code integration

`vscode/` is **not** a passive viewer — it is a CLI-backed command center. What it contributes
(see `generated/vscode-commands.json`):

- a **command tree** generated from a typed `COMMAND_CATALOG` (`vscode/src/lib/commands.ts`)
  that runs sfdt commands in integrated terminals or captures `--json` output;
- an **Org Health tree** and status bar fed by the snapshot files (§8);
- **diagnostics**: quality snapshots are mapped into a `DiagnosticCollection`, so analyzer
  findings appear as squiggles in the editor;
- **CodeLens**: "Run agent test" on Agentforce test definitions (`AiEvaluationDefinition` and
  `AiTestingDefinition`), listed in `vscode/src/lib/codelens.ts`. Apex test classes get no lens:
  the Salesforce Apex extension has its own, and `SFDT: Run This Test Class` stays in the palette;
- an **embedded dashboard** webview wrapping the local `sfdt ui`.

The invariant it keeps: **it reimplements no CLI logic** — it spawns the `sfdt` binary and reads
the same JSON the CLI wrote. Testable logic lives in `vscode`-free modules under
`vscode/src/lib/`; the `vscode`-importing shell is esbuild-bundled and not unit-tested.

## 11. Salesforce CLI plugin

`packages/plugin/` is a thin oclif wrapper: `sf plugins install @sfdt/plugin` →
`sf sfdt <command>`. The oclif command files under `src/commands/sfdt/**` are **code-generated**
from `createCli()` by `scripts/generate-commands.mjs` (run by `npm run gen`/`build`) — the
Commander tree is the single source of truth; never hand-edit them (they're gitignored).
Generated commands set `strict = false` so unknown flags, positionals, and `--json` pass through
verbatim to the forwarded `sfdt` process (`forward.ts`, same execa pattern as the MCP server).
CI builds the plugin on every PR precisely because the codegen + tsc catches command-tree drift.

## 12. MCP server

`sfdt mcp` runs a stdio MCP server (`src/lib/mcp-server.js`). The `TOOLS` array is the registry
(mirrored to `generated/mcp-tools.json`; the counts are in `generated/summary.json`). Design rules:

- **confirmExecution gating**: every mutating tool's input schema requires
  `confirmExecution: true` (deploys, rollback, release, scratch create/delete, data import, …).
  The mapping of tools to commands and their mutating classification lives in
  `src/lib/command-policy.js` and is *enforced* by `test/command-policy.test.js` — a mutating
  tool without the gate fails the suite. A tool that only writes its output into the project
  (`sfdt_data_export`, `sfdt_docs`, `sfdt_manifest_from_git`, the backup of `sfdt_monitor`) is
  deliberately **not** gated, but it says so with `writesFiles` in the policy: it is not hinted
  read-only, and a read-only server does not offer it.
- **Argument check** (`src/lib/mcp-args.js`): the SDK does not check a call against the tool's
  `inputSchema`, so the call handler does, once for all tools and before anything runs: types,
  enums, required arguments, and no text that begins with `-`, which would become an option of the
  child command (the exceptions, such as notes and inline Apex, are listed in that file).
- **A person agrees to org writes** (`src/lib/mcp-confirm.js`): `confirmExecution` is set by the
  model, so a call that writes to an org also needs the person's answer to a client prompt
  (elicitation) that names the org, or `confirmOrg` on a client that cannot ask. Only an org that
  `isProductionOrg()` clears is exempt. Which argument names the org is `orgArg` in
  `src/lib/command-policy.js`; the check sits in `#runCliCommand`, so no handler can skip it. What
  each path protects against is in [MCP.md](./MCP.md#who-confirms-a-write).
- **Toolsets, read-only mode, annotations** (`src/lib/mcp-toolsets.js`): derived from the same
  policy; a tool that is not offered is refused when called, not only hidden.
- **Path containment** (`src/lib/safe-path.js`): MCP arguments are chosen by a model, and this
  CLI's AI surfaces feed that model untrusted org content, so any path-shaped argument is an
  untrusted input. `resolveInProject()` guards `sfdt_apex_run`'s `file` and the `manifest` of
  `sfdt_validate`/`sfdt_deploy`; `assertSetName()` guards the data-set name of the four
  `sfdt_data_*` tools at the argv boundary, and `dataSetDir()` re-checks it at the path sink.
  The GUI routes import the same helpers, so the two surfaces cannot drift apart on the same
  parameter again. `confirmExecution` is not a substitute — it authorises the *operation* while
  the model still supplies the argument.
- **Parking** (`src/lib/mcp-parking.js`): results larger than ~50 KB are written to a local
  cache (24h TTL) and replaced by a descriptor envelope; `sfdt_get_parked_result` retrieves
  them. This keeps giant audit snapshots from blowing out an agent's context window.
- **Envelope unwrapping**: the server shells out to the CLI with `--json` and its
  `#parseCliJson` unwraps the sf-native `{ status, result }` envelope — it is the only stdout
  consumer; everything else reads snapshot files.
- **Multi-project routing**: every tool schema exposes optional `projectRoot`. A server started
  inside an initialized project preserves legacy cwd-bound behavior; a neutral server requires
  `projectRoot` per call. `loadConfig(projectRoot)` validates the target before execution, and
  `AsyncLocalStorage` keeps config, CLI cwd, logs, and parked results isolated across concurrent
  requests. Never replace this with mutable shared request state.
- Three tools are not command-backed: `sfdt_logs`, `sfdt_org_list` and
  `sfdt_get_parked_result` (`MCP_INTERNAL_TOOLS`).

## 13. AI system

AI features are optional, gated on `config.features.ai`, and provider-pluggable via
`ai.provider`: `claude` | `gemini` | `openai` (each shells out to that vendor's local CLI as a
read-only-sandboxed agentic subprocess) | `http` (any OpenAI-compatible `/chat/completions`
endpoint — Ollama, OpenRouter, etc. — via native `fetch`).

Key consequences:

- Use `isAiAvailable(config)` / `aiUnavailableMessage(config)` from `src/lib/ai.js`; never the
  legacy Claude-only check.
- The `http` provider **cannot run tools**, so agentic commands pre-gather context via
  `src/lib/ai-context.js` (git log, latest test results) when
  `providerSupportsAgenticTools(config)` is false, and the command writes output files itself.
- **Prompts are data, not code**: defaults live in `src/lib/prompts.js`; per-project overrides
  are stored in `.sfdt/prompts.json` and editable from the GUI Settings page. Features name
  their prompt key (`review`, `explain`, `deploy-error`, `monitor-summary`, `doc-role-guide`, …).
- **Redaction**: `redactSensitiveData` (`src/lib/audit-logger.js`) is applied to every payload
  before it leaves the machine — mandatory for `http`, where diffs and logs go to a user-chosen
  endpoint.
- **Write-capable agents are double-gated**: `src/lib/agent-loop.js` (the `deploy --ai-fix`
  auto-fix loop) refuses to run unless `ai.agent.enabled` *and* `ai.agent.allowWrite` are both
  true, is bounded in turns, and re-validates with a dry-run each iteration. Default off.
- Secrets are configured by env-var *name* (`ai.apiKeyEnv`), never stored (§18).

## 14. Surface catalogs & drift contracts

The mechanism that keeps this document — and the docs site, and the extension listings — honest:

- `tools/generate-catalogs.mjs` regenerates everything under `generated/` from the code that
  defines it: the Commander tree + `COMMAND_POLICY` → `commands.json` / `surface-parity.json`;
  the Chrome feature manifests → `chrome-features.json`; `GUI_ROUTES` → `gui-pages.json`;
  VS Code contributes + `COMMAND_CATALOG` → `vscode-commands.json`; MCP `TOOLS` →
  `mcp-tools.json`; flow-core → `bridge-contract.json`; plus `packages.json`, `summary.json`
  (the counts), and `catalog-version.json` (versions + protocol; deliberately no timestamp so
  output is byte-identical across runs).
- `npm run check:catalogs` fails if a checked-in catalog differs from a fresh generation;
  `check:licenses`, `check:node`, and `check:auth-docs` scan prose (including this file) for
  stale license, Node-version, and auth-doc claims. `npm run check:all-contracts` runs all four
  and is a required CI step.
- `src/lib/command-policy.js` records the intent Commander cannot express — `mutating`,
  `requiresProject`/`requiresOrg`, `supportsJson`, docs category, per-surface exposure, and the
  MCP tool mapping — with its invariants enforced by `test/command-policy.test.js`.

Rule of thumb: **never hardcode a count** of commands/features/pages in prose; cite `generated/`.

## 15. Logging, run history, notifications

- `src/lib/log-writer.js` writes per-run logs under `logs/`; audit/monitor also archive full
  timestamped snapshots (`logs/audit-results/`, retention 50).
- `src/lib/run-history.js` keeps a compact SQLite index (`node:sqlite`, `logs/history.db`, 200
  rows per run type) of every preflight/test/deploy/audit/etc. run. `recordRun()` is best-effort
  — a history failure can never fail the command. Surfaced by `sfdt history` and the read-only
  `sfdt_history` MCP tool.
- `src/lib/notifier.js` dispatches to Slack, MS Teams, Google Chat, generic webhooks, Grafana
  Loki, and email (lazy-imported nodemailer, an optionalDependency). Channels declare an
  `events` filter and a `severityThreshold`; secrets are env-var names. An optional AI executive
  summary (editable `monitor-summary` prompt) can front the snapshot body.

## 16. Testing architecture

Root `vitest.config.js` declares `test.projects` for **every workspace** — CLI, extension,
flow-core, plugin, host, GUI, and vscode run in one `npm test` invocation (with `pretest`
building flow-core first) and one unified coverage report.

Conventions: execa is mocked for script-runner tests; the host tests run against an in-memory
fs + scripted execa but load the real flow-core bridge contract from `dist/`. The high-value
**parity tests** are the ones that pin cross-surface contracts:

- `test/command-policy.test.js` — policy map ↔ Commander tree ↔ MCP `TOOLS` ↔ confirmExecution
  schemas ↔ actual `--json` support;
- `extension/test/feature-manifests.test.ts` — checked-in feature manifests ↔ real feature
  registrations;
- `tools/check-catalog-drift.mjs` — checked-in catalogs ↔ regenerated catalogs.

## 17. Release architecture

Publishing is **CI-first** (`.github/workflows/ci.yml`); humans merge, CI ships:

- Push to `main` with a version bump → the `publish` job (GitHub `production` environment,
  npm **OIDC trusted publishing** with provenance — no npm token) publishes in dependency
  order: `@sfdt/flow-core` → `@sfdt/cli` → `@sfdt/plugin`. Each step is idempotent
  ("already published" is not a failure), and the bump check also compares against
  `npm view` so a half-failed publish self-heals on the next push.
- Tags: `v<version>` per release, plus a **floating `v<major>` tag** (`v0` today) force-moved on
  every stable release so `uses: scoobydrew83/sfdt@v0` consumers track the latest CLI. Beta
  publishes (prerelease versions pushed to `develop`) go out under the npm `beta` dist-tag and
  never move the floating tag.
- The `docker` job invokes the reusable `docker-publish.yml` in the same run (a
  `GITHUB_TOKEN`-created release does not re-trigger workflows) to build the multi-arch GHCR
  image; a best-effort step bumps the Homebrew tap formula (needs the `HOMEBREW_TAP_TOKEN`
  secret; `continue-on-error` so a cosmetic tap failure never blocks a release).
- `docker-publish.yml` also runs **weekly on a schedule**: it rebuilds the latest published
  `@sfdt/cli` with the current Salesforce CLI (passed as the `SF_CLI_VERSION` build argument, so
  the layer cache misses when Salesforce ships a new CLI) and a freshly pulled base image. The
  image carries a Java runtime and Python for Code Analyzer's Java- and Python-based engines.
- Releases promote `develop` → `main` wholesale — CLI, flow-core, plugin, and extension versions
  move together (coupled release), which is also why the plugin's `>=` dependency is safe.

## 18. Threat boundaries

| Boundary | Control |
|----------|---------|
| GUI server | Binds localhost only; launch-token → CSRF-token handshake; origin guard; rate limits; constant-time token compares |
| HTTP bridge | User-global bearer token (`~/.sfdt/bridge-token`, 0600); anchored-regex origin allowlist (Salesforce domains + `chrome-extension://`); payload validation + size caps before parsing; `deploy` and `rollback` run only when the bridge's target org is the org open in the browser (`orgId`, §7) |
| Native host (deprecated) | **Read-only** — mutating kinds and `ai` are `nativeHost: false` in the contract; project access only via the explicit install-host pointer file |
| GitHub Action | `args-json` input is spawned **with no shell** (a JSON argv array); the legacy `command` string is restricted to shell-neutral characters unless `allow-shell-command: true` is explicitly set |
| MCP | Every mutating tool requires `confirmExecution: true`; enforced by tests, not convention. A write to an org that is not a confirmed sandbox also needs a person's answer through the client, or `confirmOrg` where the client cannot ask; the model can write that argument, so it guards against the wrong org and not against the model (`--read-only` does). Path-shaped arguments (`file`, `manifest`, data-set `set`) are contained by `src/lib/safe-path.js` — the model supplies them, so the confirm gate is not the control |
| `.sfdt/config.json` | **Untrusted input.** `sfdt init` gitignores only `*.local.json`, so `config.json` is committed and arrives with whatever repo was cloned. `loadConfig()` refuses settings **by capability, not by key name** — the first version enumerated five keys, so every new path-, URL- or privilege-shaped key shipped unguarded until someone remembered it. The classes: **privilege** (`ai.agent.enabled`/`allowWrite`), **destination** (non-loopback `ai.baseURL`; a channel's literal `webhookUrl`/`url`, `*Env` forms still allowed), **path** (every key in `PROJECT_PATH_CONFIG_KEYS`, contained to the project root by `isPathWithinRoot`). All overridable by `SFDT_ALLOW_UNSAFE_CONFIG=1`. The opt-in is an env var **by necessity**: an in-config flag would be set by the same attacker. See `src/lib/config-trust.js` |
| `.sfdt/prompts.json` | **Untrusted input, same reasoning.** It is not inert data — it is the instruction text handed to an AI provider, including the write-capable auto-fix loop, and it ships with the clone. `getPrompt()` ignores repo-supplied overrides unless `SFDT_ALLOW_UNSAFE_CONFIG=1` and says once what it ignored. Free-form instruction text has no safe subset, so the choice is the whole file or none of it; the dashboard's prompt editor reads and writes the raw file either way, since filtering the read side would make a save drop the user's other overrides. `sfdt init` recommends gitignoring it |
| Secrets | Config stores env-var **names**, never values (`ai.apiKeyEnv`, `webhookUrlEnv`, `headersEnv`, SMTP `*Env`); AI payloads pass through `redactSensitiveData`. Note the name alone is a primitive: whoever controls the config picks *which* var is read, so the guard above removes the attacker-chosen **destination** rather than the name |
| AI subprocesses | CLI providers run in read-only sandboxes; the write-capable agent loop is granted **only** by `SFDT_ALLOW_AI_WRITE=1` in the operator's environment and is dry-run-verified per turn. It used to be gated on `ai.agent.enabled` + `ai.agent.allowWrite`, both read from the committed config file — two booleans an attacker sets in one edit are one gate, not two, and "double-opt-in" was never true of them. The variable is separate from `SFDT_ALLOW_UNSAFE_CONFIG` on purpose: trusting a repo's unsafe config settings should not imply handing a model `Edit`. The sandbox is gated on `allowedTools` **existing**, not on it being non-empty — `[]` means "no tools", the most restrictive request, and must not read as "unrestricted" |

## 19. "Adding a ..." recipes

- **A CLI command**: create `src/commands/<name>.js` exporting `register<Name>Command(program)`;
  import + register it in `src/cli.js`; add its entry to `COMMAND_POLICY`
  (`src/lib/command-policy.js`) — the policy test fails until you do; add tests; run
  `npm run generate:catalogs`; mirror the docs to `sfdt-site`.
- **A Chrome feature**: one file in `extension/features/<id>.ts` with a `FeatureManifest` and
  lifecycle hooks; register it with the feature registry; update
  `extension/lib/feature-manifests.json` (the parity test fails on mismatch); regenerate
  catalogs.
- **A GUI page**: component in `gui/src/pages/`; one entry in `gui/src/routes.js` `GUI_ROUTES`;
  wire `ICONS`/`PAGES` in `App.jsx`; regenerate catalogs; `npm run build:gui` before manual
  testing.
- **An MCP tool**: entry in `TOOLS` + handler in `src/lib/mcp-server.js`; claim it in the owning
  command's `mcpTools` in `COMMAND_POLICY` (or `MCP_INTERNAL_TOOLS`); if mutating, add
  `confirmExecution` to its schema and `orgArg` to its policy entry; regenerate catalogs.
- **A bridge kind**: add the type + validator arm in `packages/flow-core/src/bridge-contract.ts`
  (bump `protocolVersion` on shape changes); handler in `src/lib/bridge/routes.js`; mirror it in
  `host/src/index.js` **only if read-only**; `npm run build:flow-core`; regenerate catalogs.
- **A config key**: three places in lockstep — `src/templates/sfdt.config.json`,
  `src/lib/config-schema.json`, and the consuming code; if a shell script needs it, extend
  `buildScriptEnv()` and the `SFDT_` table in `docs/ENV-VARS.md`.
