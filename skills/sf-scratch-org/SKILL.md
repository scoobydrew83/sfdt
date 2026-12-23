---
name: sf-scratch-org
license: Apache-2.0
description: "Creates and manages Salesforce scratch orgs: create from a definition file, push and pull source with conflict handling, assign permission sets, seed basic data, and delete orgs. Use when the user mentions scratch orgs, Dev Hub, spinning up a dev or test environment, source push/pull conflicts, or setting up local Salesforce DX development, including \"give me a fresh org\". Not for deploying to sandboxes or production (sf-deploy) or larger data loads (sf-data)."
triggers:
  - scratch org
  - create org
  - dev org
  - push source
  - pull changes
  - sf org create
---

# Scratch Org Management Skill

Manages the full scratch org lifecycle for a Salesforce DX project.

If the project uses the sfdt CLI (`.sfdt/` directory present), `sfdt scratch create|delete|list` wraps the commands below with the project's configured definition file, and `sfdt scratch pool` maintains a pool of pre-created orgs so developers don't wait on org creation. Prefer those; use the raw `sf` commands for one-offs.

Generic scratch org guidance is maintained by Salesforce. In Claude Code, install Salesforce's `salesforce-development` plugin for it (`/plugin install salesforce-development@claude-plugins-official`); its scratch org and snapshot skills go deeper than this one. Other agents can add Salesforce's skills pack with `npx skills add forcedotcom/sf-skills`. Salesforce says its skills may be renamed or removed between releases, so the fallback below stays usable on its own.

## Raw `sf` fallback

Check first: `sf org list --verbose` shows the authorized Dev Hub; definition files live in `config/`.

```bash
# Create from the project definition file (1-30 days; --target-dev-hub <devhubAlias> to pick the Dev Hub)
sf org create scratch --definition-file config/project-scratch-def.json --alias dev-scratch --duration-days 7 --set-default

# Push local source, pull changes made in the org UI (source-tracked)
sf project deploy start --target-org dev-scratch --wait 30
sf project retrieve start --target-org dev-scratch

# Typical setup after creation
sf org assign permset --name MyPermissionSet --target-org dev-scratch
sf data import tree --plan data/sample-data-plan.json --target-org dev-scratch
sf org open --target-org dev-scratch

# List orgs with expiry dates; delete when done — confirm the alias first; --no-prompt skips the CLI's own check
sf org list --verbose
sf org delete scratch --target-org dev-scratch --no-prompt
```

### Optional: create from a snapshot

A snapshot is a point-in-time copy of a scratch org, made with `sf org create snapshot` and kept in the Dev Hub, so a new org can start from a prepared state instead of repeating the setup steps. This route is optional: check that the Dev Hub offers snapshots before relying on it, and keep the definition-file route above as the default. Use the same Dev Hub that holds the snapshot, and a longer wait:

```bash
sf org create scratch --alias dev-scratch --snapshot <snapshotName> --target-dev-hub <devhubAlias> --wait 10
```

### Conflicts

`sf project deploy preview` and `sf project retrieve preview` show both sides before you choose one.

```bash
# Force local wins — overwrites changes made in the org. Preview first and confirm with the user.
sf project deploy start --target-org dev-scratch --ignore-conflicts
# Force org wins — overwrites local files with the org's version. Preview first and confirm with the user.
sf project retrieve start --target-org dev-scratch --ignore-conflicts
```

## Scratch Org Limits

- Active-org and daily-creation allocations vary by Dev Hub edition (e.g. Developer Edition allows far fewer than Enterprise/Unlimited)
- Check the actual allocation: `sf org list limits --target-org <devHubAlias>` (look for `ActiveScratchOrgs` and `DailyScratchOrgs`)
- Max scratch org duration: 30 days
- Always delete expired/unused orgs: `sf org delete scratch`

**Next steps:** For seeding or extracting data beyond the basics here, use `sf-data`. When work in the scratch org is ready for a sandbox or production, use `sf-deploy`. Skip if the user only needed the org.
