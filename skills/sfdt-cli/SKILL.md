---
name: sfdt-cli
license: Apache-2.0
description: "Explains how to use and extend the @sfdt/cli (Salesforce DevTools) command-line tool: its commands, config system, SFDT_ environment variables, and development workflow. Use when the user mentions sfdt or its commands, a .sfdt/ directory is present and the user wants sfdt-driven workflows (smart deploys, drift, monitoring, docs generation, release manifests), or the user wants sfdt to support something new — which means implementing it in the CLI. For general deploy, test, or audit guidance without sfdt, the sf-* skills own those jobs."
triggers:
  - sfdt
  - ".sfdt/"
  - salesforce devtools
  - org drift
  - release manifest
  - sfdt deploy
---

# sfdt CLI — Salesforce DevTools

`@sfdt/cli` is a Node.js CLI that wraps Salesforce DX workflows into opinionated, configurable commands. It handles deployment (including smart delta deploys), testing, quality analysis, release management, metadata pulls, redeploy of a previous manifest (`sfdt rollback`, which does not restore earlier content), drift detection, org health audits and monitoring, documentation generation, data seeding, scratch-org pooling, notifications, and AI-powered code review for any Salesforce DX project. It also ships a web dashboard (`sfdt ui`), an MCP server (`sfdt mcp`), a VS Code extension, and an `sf` CLI plugin (`sf sfdt <command>`).

## How sfdt works

sfdt is a **generic tool** — it contains no project-specific values. All configuration lives in a `.sfdt/` directory created per-project by `sfdt init`. Commands are thin wrappers that load config, set `SFDT_`-prefixed environment variables, and delegate to shell scripts in `scripts/`.

```
User runs command → Load .sfdt/ config → Set SFDT_* env vars → Execute shell script
```

**Prerequisites**: Node.js >= 22.15.0 (see `engines` in package.json), Salesforce CLI (`sf`), and optionally an AI provider (see "AI features" below).

## Commands quick reference

**Deploy & release**

| Command | What it does |
|---------|-------------|
| `sfdt deploy [--managed] [--smart] [--source-dir <path>]` | Deploy to an org (`--managed` is deprecated, removed in a future release); `--smart` computes a git delta with smart test selection; `--source-dir` deploys a folder without a manifest |
| `sfdt preflight [--strict]` | Pre-deployment validation gates |
| `sfdt rollback [--org <alias>] [--manifest <path>] [--confirm-org <alias>] [--json]` | Redeploy previous manifest (does not restore earlier content; production needs `--confirm-org` when non-interactive) |
| `sfdt smoke [--org <alias>]` | Post-deploy smoke tests |
| `sfdt manifest [--package <name\|all>] [--name <label>] [--destructive <path>]` | Generate scoped `package.xml` (and destructive manifest) from git diff |
| `sfdt release [--package <name\|all>] [--name <label>]` | Release manifest + optional AI release notes |
| `sfdt changelog generate\|release\|check` | AI-generate entries, cut a version section, verify vs git |
| `sfdt retrofit --source <a> --target <b> [--execute]` | Retrieve from source org → commit → smart-deploy to target |
| `sfdt explain [file]` | AI analysis of a deployment error log |

**Test & quality**

| Command | What it does |
|---------|-------------|
| `sfdt test [--analyze] [--logic] [--class-names <list>]` | Run Apex tests (`--logic`: unified Apex + Flow tests; `--analyze` is deprecated, removed in a future release: use `sfdt quality` and `sfdt coverage`) |
| `sfdt coverage [--org <alias>] [--threshold <pct>]` | Org-wide + per-class coverage; non-zero exit below threshold |
| `sfdt quality [--all] [--fix-plan] [--include-fixes]` | Code Analyzer (`--all` is the same as the default; the test analyzer no longer runs); optional AI fix plan |
| `sfdt review [--base <branch>]` | AI-powered code review of branch diff |
| `sfdt agent-test` | Run an Agentforce agent test as a CI gate |

**Org health & inspection**

| Command | What it does |
|---------|-------------|
| `sfdt audit [all\|<check>] [--org] [--json] [--notify]` | Org health audit: licenses, MFA, unused Apex, inactive users/flows/validations, API versions, FLS, … |
| `sfdt monitor [all\|<check>] [--org] [--json] [--notify]` | Org monitoring: limits, Apex failures, security score, deploy history, legacy API usage, backup |
| `sfdt drift [--org <alias>] [--json]` | Detect org metadata drift vs local source |
| `sfdt compare [--source <alias\|local>] [--target <alias>]` | Diff two orgs or local vs org; `--output` writes package.xml |
| `sfdt scan [--org <alias>] [--format json\|table]` | Full metadata inventory from an org |
| `sfdt dependencies <name> [--gaps]` | What a component references / is referenced by (Tooling API + source parsing) |
| `sfdt flow scan\|map\|conflicts [--org] [--json]` | Flow health analysis (`scan --fail-on <severity>` / `--min-score <0-100>` gate CI); map of trigger order, next runs and Flow tests; record-triggered flow collision detection |
| `sfdt history [--type <t>] [--limit <n>] [--json]` | Recent run history from the local index |
| `sfdt versions [--org <alias>] [--local-only] [--advise] [--json]` | API-version audit: local meta files (Apex/Flow/LWC/Aura) + org distributions vs the org max; `--advise` adds registry-grounded AI upgrade advice (`--target <ver>`, `--type apex\|flow\|lwc`) |
| `sfdt pull` | Pull metadata from default org |

**Project & data**

| Command | What it does |
|---------|-------------|
| `sfdt init` | Initialize `.sfdt/` config (interactive prompts) |
| `sfdt config get\|set <key> [value]` | Read/write config with dot notation |
| `sfdt docs generate [--ai] [--roles [list]]` | Generate project docs (objects/Apex/flows/LWC) + ER diagram |
| `sfdt data list\|export\|import <set>` | Named data sets over `sf data export tree` and `sf data import tree` for sandbox/scratch seeding |
| `sfdt scratch create\|delete\|list\|pool` | Scratch org lifecycle and pre-created org pooling |
| `sfdt notify <event> [--message <msg>]` | Notifications (Slack, Teams, Google Chat, webhook, Loki, email) |
| `sfdt pr comment [--type audit\|monitor]` | Post snapshots/results as PR comments (via `gh`) |
| `sfdt pr-description` | Generate a PR description from deployment changes |
| `sfdt ci init --provider <p> --type <t>` | Generate CI pipeline templates (GitHub/GitLab/Azure/Bitbucket) |
| `sfdt ci describe --json` | Read the project's pipeline rules: target orgs, gates, CI auth, release settings |

**Tooling & integrations**

| Command | What it does |
|---------|-------------|
| `sfdt ui` | Local web dashboard (port 7654) |
| `sfdt mcp` | Manage the MCP server (for AI agents/IDEs) |
| `sfdt skills export --target <t>` | Export these agent skills as per-skill folders (`agents`: `.agents/skills` + AGENTS.md; `claude`: `.claude/skills`) or an `npx skills` pack |
| `sfdt plugin` | Manage sfdt CLI plugins |
| `sfdt extension` / `sfdt feature-flags` | Chrome extension bridge + kill-switches |
| `sfdt doctor [--extension]` | Diagnose the local sfdt install |
| `sfdt ai` / `sfdt completion` / `sfdt update` | AI utilities, shell completion, self-update |

Most commands support `--json`, emitting an sf-native `{ status, result, warnings }` envelope on stdout. For full command details including options, arguments, and behavior, read `references/commands.md`.

## Configuration system

`sfdt init` creates a `.sfdt/` directory with four JSON files:

| File | Purpose |
|------|---------|
| `config.json` | Project name, default org, feature flags (ai, notifications, releaseManagement) |
| `environments.json` | Org aliases with types (development, staging, production) |
| `pull-config.json` | Metadata types to pull and target directory |
| `test-config.json` | Coverage threshold, test level, test suites, test classes |

Config is enriched at load time with values from `sfdx-project.json` (sourceApiVersion, defaultSourcePath from packageDirectories).

For the full config schema and SFDT_ environment variable mapping, read `references/config.md`.

## Using sfdt from AI agents

sfdt is designed to be composable and callable by AI agents, not just humans in a terminal. All commands are non-interactive by default when stdin is not a TTY (`SFDT_NON_INTERACTIVE=true`), making them safe to invoke from agent subprocesses.

## Key patterns to follow

### Running sfdt commands

Always ensure the user is in a Salesforce DX project directory (has `sfdx-project.json`) before running sfdt commands. If `.sfdt/` doesn't exist yet, run `sfdt init` first.

```bash
# First-time setup
sfdt init

# Typical workflow
sfdt preflight              # Validate before deploy
sfdt deploy                 # Deploy to default org
sfdt smoke                  # Verify deployment
sfdt test --analyze         # Run tests + analysis (deprecated, removed in a future release: use `sfdt quality`)
```

### AI features require opt-in

AI-powered commands (`review`, `explain`, `quality --fix-plan`, `changelog generate`, `release` notes, `docs generate --ai`) only work when:
1. `features.ai` is `true` in `.sfdt/config.json`
2. The configured provider is available. `ai.provider` selects it: `claude` (Claude Code CLI), `gemini` (Gemini CLI), `openai` (Codex CLI), or `http` (any OpenAI-compatible endpoint — Ollama, OpenRouter, etc. — via `ai.baseURL`/`ai.model`/`ai.apiKeyEnv`)

If either condition fails, the command exits with a friendly message — it does not error. The three CLI providers run agentic subprocesses (read-only sandbox); the `http` provider is plain text completion, so agentic commands pre-gather context for it instead.

### Targeting different orgs

Most commands use the `defaultOrg` from config. Commands that accept `--org <alias>` (deploy, rollback, smoke, drift, audit, monitor, coverage, flow, data, …) override this for one-off operations against other orgs.

### Deploy modes

`sfdt deploy` uses `deployment-assistant.sh` by default (interactive). Two alternatives:
- `--managed` (deprecated, removed in a future release) uses `deploy-manager.sh`; use plain `sfdt deploy` or `--smart` instead
- `--smart` runs a self-contained non-interactive delta deploy: computes changed metadata from the git diff, respects `package-no-overwrite.xml`, and picks the minimal safe test level (never downgrades tests in production). Combine with `--dry-run` for validate-only, `--pr-comment` to decorate the PR, or `--ai-fix` for AI-assisted error fixing. This is the mode CI pipelines use.

## Common tasks

### "Set up sfdt in my Salesforce project"
```bash
cd /path/to/salesforce-project
npm install -g @sfdt/cli   # or: npx @sfdt/cli init
sfdt init                   # Interactive setup
```

### "Deploy and verify"
```bash
sfdt preflight --strict     # Fail on any warning
sfdt deploy                 # Deploy to default org  
sfdt smoke                  # Post-deploy verification
sfdt test                   # Run Apex tests
```

### "Review my changes before merging"
```bash
sfdt review --base main     # AI review of branch diff
sfdt quality --all --fix-plan  # Code Analyzer scan + AI fix plan
```

### "Cut a release"
```bash
sfdt changelog generate           # AI-generate changelog from commits
sfdt changelog release 1.2.0      # Move unreleased to version
sfdt release 1.2.0                # Generate manifest + release notes
```

### "Multi-package project — scope a manifest to one package"
```bash
# Generates manifest/release/rl-1.2.0-feature-a-package.xml
sfdt manifest --package feature-a --name 1.2.0

# Deploy that folder directly without a manifest
sfdt deploy --source-dir force-app/feature-a

# All packages in one manifest
sfdt manifest --package all --name 1.2.0
```

`--package` matches the last segment of the `packageDirectories` path (e.g. `force-app/feature-a` → `feature-a`). Set `manifestLayout: subpath` in `.sfdt/config.json` to organize outputs into per-package subdirectories (`manifest/release/feature-a/rl-1.2.0-package.xml`).

### "Check for org drift"
```bash
sfdt drift                  # Check default org
sfdt drift --org staging    # Check specific org
```

### "Check org health"
```bash
sfdt audit all --org prod --json      # licenses, MFA, unused Apex, API versions, FLS, …
sfdt monitor all --org prod --notify  # limits, Apex failures, security score → notification channels
sfdt history --type audit --limit 10  # trend recent runs
```

### "Deploy only what changed in this branch (CI)"
```bash
sfdt deploy --smart --dry-run   # validate the delta
sfdt deploy --smart --prod      # real deploy, tests never downgraded
```

## Troubleshooting

| Problem | Cause | Fix |
|---------|-------|-----|
| "Run `sfdt init` first" | No `.sfdt/` directory found | Run `sfdt init` in project root |
| "AI features are not enabled" | `features.ai` is false | Edit `.sfdt/config.json`, set `features.ai: true` |
| AI provider not found | Configured provider CLI not installed | Install the CLI for `ai.provider` (claude/gemini/codex), or switch to the `http` provider |
| Command can't find `sf` | Salesforce CLI not on PATH | Install `@salesforce/cli` globally |
| Deploy fails | Org auth expired | Run `sf org login web -a <alias>` |

## Extending or modifying the sfdt CLI

When the user says sfdt **should** support something, **could** do something, or suggests sfdt **can help** with a task — that means implementing it in the CLI. Use the full implementation guide at [references/development.md](references/development.md).

**Quick orientation**:
- New command → `src/commands/<name>.js` + register in `src/cli.js`
- New shell script → `scripts/<category>/<name>.sh` (de-parameterized, reads `SFDT_` vars)
- New config key → start in `src/templates/sfdt.config.json` (source of truth)
- New `SFDT_` env var → update `buildScriptEnv()` in `src/lib/script-runner.js` AND the `docs/ENV-VARS.md` env var table — both must stay in sync

```bash
npm install && npm link   # dev setup
npm test                   # vitest
npm run lint               # ESLint
npm run test:coverage      # coverage report
```

**Next steps:** For guidance that doesn't depend on sfdt, use the matching `sf-*` skill (`sf-deploy`, `sf-test`, `sf-pmd-scan`, `sf-org-audit`). When extending the CLI itself, follow the repo's CLAUDE.md and `docs/golden-principles.md`. Skip if the user is done.
