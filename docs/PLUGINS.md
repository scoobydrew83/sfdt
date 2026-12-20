# SFDT Plugin Contract

> **Deprecated.** The sfdt plugin system (`sfdt plugin create`, `plugins` and `pluginOptions` in `.sfdt/config.json`) is deprecated and will be removed in a future release. It keeps working until then and prints a notice on stderr. Build an sf plugin instead: scaffold it with `sf dev generate plugin` (the first run installs `@salesforce/plugin-dev`) and install it for local use with `sf plugins link`. One real difference: sf plugins are installed per user, not per project, so every developer and every CI runner must install or link the plugin. `sf plugins install` asks for confirmation before it installs an unsigned plugin that is not on the sf allowlist, and an unanswered prompt cancels the install after 30 seconds, so CI should add the plugin to the allowlist before installing it with `sf plugins trust allowlist add --name <npm-package-name>`. That command writes `unsignedPluginAllowList.json` in the user's sf config directory: `$SF_CONFIG_DIR` if set, otherwise `$XDG_CONFIG_HOME/sf` if that is set, otherwise `~/.config/sf` on Linux and macOS or `%LOCALAPPDATA%\sf` on Windows. `sf plugins link` does no signature check. (Checked against Salesforce CLI 2.161.16.)

SFDT plugins extend the CLI with new subcommands using Commander.js. A plugin is a Node.js ESM module that exports a `register` function.

## Required Export

Every plugin must export exactly one function:

```js
/**
 * @param {import('commander').Command} program
 */
export function register(program) {
  program
    .command('my-command')
    .description('What this command does')
    .action(async () => {
      // implementation
    });
}
```

The `program` argument is the root Commander instance. Call `.command()` on it to add subcommands. Do not call `program.parse()` or `program.parseAsync()` — the CLI entry point handles that after all plugins load.

## Loading Sources

Plugins are loaded in this order before CLI argument parsing:

### 1. Explicit packages (`config.plugins[]`)

List package names in `.sfdt/config.json`:

```json
{
  "plugins": ["sfdt-plugin-my-thing", "@myorg/sfdt-plugin-deploy-ext"]
}
```

Packages are resolved from the **project's** `node_modules/`, not the global sfdt install.

> **Since 0.22.0: `plugins[]` requires an opt-in.**
>
> `.sfdt/config.json` is normally committed, so it arrives with whatever repository was cloned —
> and these entries are `import()`ed at CLI startup, before any command runs. sfdt therefore
> **refuses them by default**, printing what it skipped and how to allow it. To load them, export:
>
> ```bash
> export SFDT_ALLOW_UNSAFE_CONFIG=1
> ```
>
> The opt-in is an environment variable rather than a config key on purpose: a key inside
> `config.json` would be set by whoever wrote that file, which defeats the point. Put the export in
> your shell profile, or in the CI job that needs the plugin — never in the repo's own config.
>
> Nothing else about plugin authoring changed. See
> [ARCHITECTURE §18](./ARCHITECTURE.md#18-threat-boundaries) for the full list of guarded keys.

### 2. Auto-discovered packages (`pluginOptions.autoDiscover`)

Opt in by setting `pluginOptions.autoDiscover: true` in `.sfdt/config.json`. When enabled, sfdt scans `node_modules/` for packages whose name starts with `sfdt-plugin-` (including scoped: `@org/sfdt-plugin-*`) and loads them automatically.

**Auto-discovery is off by default.** It executes arbitrary project-local code before CLI parsing — only enable it when you control the packages in your project.

> **Since 0.22.0, `pluginOptions.autoDiscover` also requires `SFDT_ALLOW_UNSAFE_CONFIG=1`.**
> Setting it in `.sfdt/config.json` alone is no longer enough, and for the same reason as
> `plugins[]` above: that file is committed, so a cloned repository could flip this one boolean
> while vendoring its own `node_modules/sfdt-plugin-*` or dropping a file in `.sfdt/plugins/` —
> reaching the same `import()` by two more routes. Both sources are covered by the opt-in.

### 3. Local files (`.sfdt/plugins/*.js`)

Also requires `pluginOptions.autoDiscover: true`. Any `.js` or `.mjs` file in `.sfdt/plugins/` is loaded as a local plugin.

```
.sfdt/
  plugins/
    custom-deploy.js   ← loaded automatically when autoDiscover is true
```

## Minimal Example

```js
// sfdt-plugin-hello/index.js
export function register(program) {
  program
    .command('hello')
    .description('Print a greeting')
    .option('--name <name>', 'Who to greet', 'world')
    .action((options) => {
      console.log(`Hello, ${options.name}!`);
    });
}
```

Install: `npm install sfdt-plugin-hello` in your Salesforce project, then add `"sfdt-plugin-hello"` to `config.plugins[]`.

## Error Handling

Plugin failures are **warnings, never crashes**. If a plugin throws during load, sfdt prints a warning and continues:

```
⚠  Failed to load plugin "sfdt-plugin-bad": Cannot find module 'missing-dep'
```

The CLI remains fully functional. Explicit plugins (`config.plugins[]`) that fail to load do not abort startup.

## Package Naming

- npm packages: name must start with `sfdt-plugin-` for auto-discovery
- Scoped packages: `@yourorg/sfdt-plugin-name` also qualifies for auto-discovery
- Explicit packages: any name works when listed in `config.plugins[]`
