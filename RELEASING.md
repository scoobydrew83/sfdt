# Releasing sfdt

Five workspaces, different cadences:

| Workspace | Distribution | Versioning |
|---|---|---|
| `@sfdt/cli` | npm; also drives the Homebrew tap, the GHCR Docker image, and the composite GitHub Action's floating tag | Independent semver (`package.json`, tag `vX.Y.Z`). Most releases come from here. |
| `@sfdt/flow-core` | npm, published by `ci.yml` as a coupled sub-step of every CLI release (**before** the CLI — the CLI's runtime dep must resolve first). No standalone trigger. | Bumps with the CLI's release commit. |
| `@sfdt/plugin` | npm (`sf plugins install @sfdt/plugin`), published by `ci.yml` **after** the CLI so its `@sfdt/cli` dep resolves | Bumps with the CLI's release commit. |
| `@sfdt/extension` | Chrome Web Store, auto-uploaded by `extension.yml` (tag `ext-vX.Y.Z`) | Independent semver in `extension/package.json`. Web Store review is slow — bump on its own schedule. |
| `sfdt-devtools` (`/vscode`) | VS Code Marketplace as `sfdt.sfdt-devtools` (+ Open VSX), via `vscode-release.yml` (tag `vscode-vX.Y.Z`) | Independent semver in `vscode/package.json`. |

`@sfdt/host` has no independent release — it ships inside `@sfdt/cli`.

## Wire-protocol version (`PROTOCOL_VERSION`)

Lives in `packages/flow-core/src/bridge-contract.ts`, exchanged on `/api/bridge/ping`.
Same major+minor → ok; same major, different minor → warn; different major → refuse to talk.

- Bump **MINOR** for additive changes: new `SfdtRequestKind`, new optional response field, new error code.
- Bump **MAJOR** for breaking ones: removed kind, renamed required field, changed field type, removed legacy fallback.
- A protocol bump is separate from any package version; patch releases don't touch it.

When bumping:

1. Edit `PROTOCOL_VERSION` in `bridge-contract.ts` and add a line to its changelog comment block.
2. Update the tests in `test/lib/bridge-routes.test.js`, `extension/test/sfdt-bridge.test.ts`, and `packages/flow-core/test/protocol-version.test.ts`.
3. `npm run build:flow-core`.

**Never ship a breaking (major) protocol change in the CLI before the matching extension has cleared Web Store review** — see the rollback playbook (§6).

## 1. The normal path: CI-first

**You do not run `npm publish`.** `.github/workflows/ci.yml` publishes; your job is to land a
version-bump commit on the right branch and let CI do the rest.

### Stable release (push to `main`)

Runs whenever `package.json#version` has no **published** (non-draft) GitHub Release
`vX.Y.Z` yet. The release is the job's last step, after all three npm publishes succeed, so
its existence is the "done" signal. npm's `latest` isn't: right after a publish, npm can report
the version as staged for several minutes (v0.27.1: 4–6 min), while `latest` still shows the
old one. Until the release exists, every push to `main` re-runs the job, and every step is
idempotent, so a previously failed publish **self-heals** on the next push to `main`. Publish
runs are serialized (`concurrency: release-publish-main`, never cancelled). If GitHub delivers
one merge as two pushes, as it did for v0.27.1, the second run queues, sees the published
release, and skips the tag, npm and release steps. The downstream channels are checked
separately on every push to `main`, because a run can be cancelled after the release
exists. The job compares the GHCR image `:X.Y.Z`, the Homebrew formula (this version's tarball
and a non-empty sha256) and the skills-pack README footer against the version. Whichever is
missing re-runs (tap bump, skills sync, `docker` job), even when the release is already
published. The `docker` job is serialized as well (`release-docker-main`). The `publish` job,
in order:

1. Tags `vX.Y.Z` if the tag is missing. It leaves the tag alone if it already points at the release commit, and refuses (red run) to move a tag that a GitHub Release uses: deleting a release's tag turns the release into an untagged draft. Then it force-moves the floating major tag (`v0` today), only if it isn't already on that commit, so `uses: scoobydrew83/sfdt@v0` resolves to the newest stable. Betas never move it.
2. Builds the GUI; pins npm 11.x (OIDC trusted publishing + `--provenance`; no token).
3. Publishes **`@sfdt/flow-core` → `@sfdt/cli` → `@sfdt/plugin`**, in that order. Each step is idempotent — republishing an already-published version is tolerated, which is what makes the self-healing re-run safe.
4. Creates the GitHub Release (`--generate-notes --verify-tag --latest`), or publishes an existing draft for the same tag on that tag. Then it checks the release is not a draft and fails the step if it is.
5. Bumps the Homebrew tap (`scoobydrew83/homebrew-sfdt`, `Formula/sfdt.rb` url + sha256). Needs the `HOMEBREW_TAP_TOKEN` fine-grained PAT and runs `continue-on-error` — a failure is a yellow step, not a red run. It downloads the npm tarball with backoff (up to ~15 min), checks it against npm's `dist.integrity`, and refuses an empty download, so the empty-input sha256 `e3b0c442…` can't ship again (v0.27.1). Check it; bump the tap manually if it skipped. The tap repo is the single source of truth for the formula.
6. The downstream `docker` job calls the reusable `docker-publish.yml` via `workflow_call` in the **same run** (a `GITHUB_TOKEN`-created Release doesn't fire downstream workflows), pushing `ghcr.io/scoobydrew83/sfdt:X.Y.Z` + `:latest`. It first waits up to ~15 min, with backoff, for `@sfdt/cli@X.Y.Z` and its dependencies to be installable from npm. Publishing a draft release by hand (not via `GITHUB_TOKEN`) fires `release: published`, and that also builds the image. Re-publish a version on demand via `workflow_dispatch` with the version input.
7. Syncs the standalone skills pack repo (`scoobydrew83/sfdt-skills`, backs `npx skills add`) by running `sfdt skills export --target pack`, which regenerates `skills/` + `manifest.json` **and bumps the README "Synced from `@sfdt/cli` vX.Y.Z" footer from `package.json`** so it can't drift (harness H-014). Needs the `SKILLS_PACK_TOKEN` fine-grained PAT and runs `continue-on-error` — a downstream distribution sync must never fail a published release. To sync by hand, run `sfdt skills export --target pack --out ../sfdt-skills` (the footer bump is in the command, not the CI job).

A prerelease version (`X.Y.Z-*`) on `main` **fails the job** by design — prereleases publish from `develop`.

### Beta release (push to `develop`)

A version change to a prerelease (`X.Y.Z-beta.N`) triggers `publish-beta`: tag, publish
flow-core/CLI/plugin under the `beta` dist-tag, GitHub Pre-Release. No Docker, no Homebrew,
no floating-tag move.

### PR beta channel

Label a PR `publish-beta` (`pr-publish.yml`; write-permission actors only): publishes
`X.Y.Z-pr.<N>.<n>` under dist-tag `pr-<N>` and comments install instructions on the PR.
The dist-tag is removed and the versions deprecated automatically when the PR closes.

### Extension and VS Code (push to `main`)

- `extension/package.json#version` changed → `extension.yml` tags `ext-vX.Y.Z`, attaches the zip to a GitHub Release, and uploads to the Chrome Web Store with `--auto-publish` (`CWS_*` secrets in the `extension-release` environment; validate them anytime with the manual `cws-verify` dispatch job — it uploads a **draft** only).
- `vscode/package.json#version` changed → `vscode-release.yml` runs `vsce publish` and `ovsx publish` (Open VSX, where VS Code forks such as Cursor, Windsurf and Agentforce Vibes IDE install from), tags `vscode-vX.Y.Z`, attaches the `.vsix`. Needs both `VSCE_PAT` and `OVSX_PAT`: the job checks them before publishing anything and fails when either is missing.

### Manual npm publish — RECOVERY ONLY

Only if CI is down or a publish job is unrecoverable. Replicate the job's exact order:

```bash
git checkout main && git pull --ff-only public main && npm ci
npm run build:gui
npm publish --workspace=@sfdt/flow-core --provenance --access public
npm publish --provenance --access public                      # @sfdt/cli
npm publish --workspace=@sfdt/plugin --provenance --access public
git tag vX.Y.Z && git push public vX.Y.Z
git tag -f v0 vX.Y.Z && git push -f public v0                 # floating action tag
gh release create vX.Y.Z --repo scoobydrew83/sfdt --generate-notes
```

> Everything published ships from the `public` remote — check `git remote -v`
> before pushing tags. Never `git push --tags`: it pushes every local tag, not
> just the release you meant.

Then bump the Homebrew tap manually (`shasum -a 256` of the npm tarball → update the tap repo)
and dispatch `docker-publish.yml` with the version. Prefer letting CI self-heal on the next
push to `main` over doing any of this by hand.

### Why `prepublishOnly` does not run the test suite

`prepublishOnly` is `npm run lint && npm run check:all-contracts` — deliberately **not**
`npm test`.

Both `publish` and `publish-beta` declare `needs: [test, gui-build]`, so the full suite is
already a hard gate that must pass before either job starts. Re-running all ~5,200 tests inside
`npm publish` added no new signal — it only added a second opportunity for an order-dependent
test to flake, at the worst possible moment: *after* the version-bump commit has merged to
`main`, where a failure leaves a tagged release with nothing on npm.

That is not hypothetical. The `test/lib/gui-server-*` suites are **a single flake class**, not
a fixed list of two or three files. Measured 2026-08-25 on a clean `develop`: six consecutive
`npx vitest run --project cli` runs produced **three failures**, each in a different file.
Confirmed members so far — `bridge-routes-extra`, `gui-server-routes`, `gui-server-routes3`,
`gui-server-routes6`, `gui-server-routes8`, `gui-server-run-endpoints` — and the list should be
read as "the gui-server route suites", not as an enumeration.

The symptoms vary, which is why this was previously mistaken for separate defects:

| Symptom | Example |
|---|---|
| Status assertion vs. a legitimate 403 | `bridge-routes-extra`, `gui-server-routes3` |
| `socket hang up` on an SSE route | `gui-server-routes8` — `POST /api/pull` |
| 5s timeout | `gui-server-routes` — `GET /api/audit` |
| Wrong snapshot state (`expected 404 to be 204`) | `gui-server-routes6` — `GET /api/flow/graph` |
| Whole-file cascade (8+ tests) | `gui-server-run-endpoints` |

Three things narrow the cause (sfdt-private#8):

- **It is not rate-limit bleed.** `apiLimiter` and `csrfLimiter` are created per-`createServer()`
  call (`src/lib/gui-server/index.js:148-149`), so limiter state cannot cross files.
- **It is not module or filesystem state.** Vitest isolates each test file in its own worker
  process, and a run of the gui-server suites leaves the working tree byte-identical.
- **It scales with concurrency.** `npx vitest run --project cli` fails *more often* (~50%) than
  the full `npm test` across all seven projects, because the cli project alone gets more
  workers. That points at shared state between gui-server suites running concurrently in the
  same pool — and the only resource they actually share is the loopback TCP stack.

Reproduce with:

```bash
for i in 1 2 3 4 5 6; do npx vitest run --project cli 2>&1 | grep -E '^ *(Test Files|Tests) '; done
```

The product fails *safe* in every observed case — these are test-isolation defects, not product
defects — but any of them could have failed a publish.

**Mitigated 2026-09-02** (`test/setup-supertest-origin.js`). Every symptom above is a transport
symptom, never a handler symptom, and the gui-server/bridge route suites are the only cli suites
that speak real TCP: supertest builds a fresh `http.Server` and listens it for *every*
`request(app)` call, then closes it. That was 477 listening-socket bind/close cycles per
`--project cli` run, on the one loopback ephemeral port range every concurrent worker shares.
The setup file now listens once per Express app, reuses that socket for the whole file, closes
it in `afterAll`, and sends `Connection: close` so no pooled socket can be written to as the
server retires it — 477 cycles down to 129, one per app instead of one per request. A failed
CSRF-token pre-fetch now rejects into the test that needed it instead of sending the request
unauthenticated and surfacing as a 403 somewhere else.

**Last residual mechanism closed 2026-10-19**, on the supertest 7.2.2 → 7.3.1 bump. The shared
socket was still bound with a wildcard `listen(0)` while the client connected to `127.0.0.1`;
supertest moved its *own* bind to `listen(0, '127.0.0.1')` in 7.3.x precisely because a wildcard
bind can share its port with another process's loopback listener, which is the "403 from a
different `createGuiApp` instance" row above. The patch now binds `127.0.0.1` too and defers the
URL until the port is known, the way 7.3.1 does. Two further traps went with it: an `EADDRINUSE`
from that bind had no `error` listener, so it took down the whole worker (the "whole-file
cascade" row) instead of failing one request with an attributable message; and the CSRF
pre-fetch reused the outer request's `Server`, which under 7.3.1's refcounted factory server
could close the socket out from under the request that asked for the token.

Still not reproduced on a 4-core container, in either direction: 38 pre-change runs green (8
`npm test`, 8 `--project cli`, 12 gui-server-only at `--maxWorkers=16` under 8× CPU contention,
10 `npm test` at `--maxWorkers=24` with the 32768-60999 ephemeral range held at ~30k TIME-WAIT),
then 16 post-change runs green. Green runs are therefore still necessary rather than sufficient.
Treat the list above as live until a release cycle passes without a member appearing.

What replaced it is deterministic and catches things the test job does not: `check:all-contracts`
fails on catalog drift (which would otherwise ship a `generated/` snapshot that disagrees with
the code), license-string inconsistency, Node-version claims, and package-internal path
resolution. `prepack` still runs `build:gui`, so the tarball contents are unaffected.

Do not "restore" `npm test` here without first fixing the flakes and explaining what new signal
the second run provides.

## 2. Pre-release gates

All on the release ref, before the release PR merges:

- [ ] `npm test` and `npm run lint` clean (root workspace covers CLI + flow-core + host; run `npm run test:all` when extension/vscode/plugin changed too).
- [ ] `npm run generate:catalogs` regenerated **from the release ref, AFTER the version bump** and committed. `generated/catalog-version.json` and `generated/packages.json` embed the package versions — bumping `package.json` without regenerating makes `check:catalogs` drift and fails the release CI. Run it as the last step before committing. The `generated/` catalogs (Commander command tree, Chrome features, GUI pages, MCP tools, parity matrix) are what the docs site and skills consume — never quote a hand-counted command number anywhere.
- [ ] `npm run check:all-contracts` clean — catalog drift + license-string + Node-version-claim + auth-docs consistency (also enforced in CI).
- [ ] **API-version registry current** — when Salesforce has shipped a new GA release since the last sfdt release, curate it in `src/lib/data/api-version-registry.json` (facts only from the official release notes; empty change lists are fine, wrong facts are not). `test/lib/api-version-registry.test.js` fails automatically when the registry falls behind the GA version. Re-check every Beta, developer-preview and pilot label against the newest release notes too: update its `labelChecks` entry (`status`, `confirmed`, `against`, `checked`), then raise `labelsCheckedThrough` to `maxVersion`; the same test fails while a label has no check or `labelsCheckedThrough` lags.
- [ ] `npm run build:gui`, `npm run build:ext`, `npm run build:plugin` succeed.
- [ ] Version-bump commit includes a synced lockfile: `npm install --package-lock-only`, stage `package-lock.json` — or CI's `npm ci` fails on the release commit.
- [ ] **`@sfdt/flow-core` bumped at its OWN semver level, not the CLI's.** flow-core has no standalone trigger (§1) — it rides the CLI's release commit — so a patch-level CLI release will silently republish it as a patch even when it gained public API. Diff `packages/flow-core/src/index.ts` against the last released tag: any **new export** is a MINOR bump for flow-core (independently of what the CLI is doing), a **changed or removed** export is MAJOR. Move every consumer range (root, `extension/`, `gui/`, `host/`, `vscode/`, `web/`, and any other workspace that declares it) to the new `^` range in the same commit. On 0.x a caret does not cross minors, so a missed consumer silently installs a stale registry copy. `npm run check:workspace-deps` (part of `check:all-contracts`) fails if any range differs from the root's.
- [ ] `/pre-release-cli-test` run — smoke-tests `--help` for every registered command, derived from the Commander tree (never a hardcoded list or count).
- [ ] `/pre-release-security` run if anything outside docs/tests changed.
- [ ] `/pre-release-ui-test` run if anything in `gui/` changed.
- [ ] `/validate-npm-paths` run — package-internal paths must resolve via `import.meta.url`.
- [ ] `CHANGELOG.md` updated (Keep a Changelog format; move `[Unreleased]` into `## [X.Y.Z] - YYYY-MM-DD`). If the bridge contract changed, call it out and reference the new `PROTOCOL_VERSION`.
- [ ] If `@modelcontextprotocol/sdk` was bumped past 1.29.x: manual smoke of `sfdt mcp start` (server side) — at minimum `tools/list` plus one `tools/call` round-trip.

The skills are user-invoked — they are not auto-runnable from CI.

## 3. Branch mechanics: develop → main

Releases promote `develop` to `main` **wholesale** — CLI, flow-core, plugin, extension,
VS Code together. Never cut a side release branch and never cherry-pick a subset; both
re-drift the branches.

Releases ship from the `public` remote (`scoobydrew83/sfdt`). A `pre-push` hook
rejects anything but `develop`, `main`, and `v*`/`ext-v*`/`vscode-v*` tags going
there, so there is no side release branch — `develop → main` is the only path
into `main`.

1. Land the version bump + CHANGELOG + lockfile sync on `develop`, then publish it:

   ```bash
   git pull --ff-only public develop
   git push public develop
   ```

2. Open the promote PR `develop → main` **on public**. Merge it with **Create a merge commit** — never squash or rebase. The same goes for any sync PR that merges `main` back into `develop`: a squashed sync drops `main` as a parent and fixes nothing. Squashing rewrites the commits, so `develop` and `main` permanently disagree and every later PR shows CONFLICTING.

   ```bash
   gh pr create --repo scoobydrew83/sfdt --base main --head develop
   ```

3. Fast-forward `develop` back onto `main` so both sit at the same commit:

   ```bash
   git checkout develop && git pull --ff-only public develop
   git merge --ff-only public/main
   git push public develop
   ```

4. Verify — against the `public` refs, which are the ones that shipped:

   ```bash
   git fetch public
   git rev-list --left-right --count public/main...public/develop   # must print: 0	0
   ```

**The release is not done until that check reads 0/0.** In v0.17.0 the promote step was
skipped after the develop-side work merged; `main` sat 134 commits behind for a day while
the "released" code existed only on `develop`, and reconciling it afterwards took a
drift-repair merge. Treat the 0/0 check as a release gate, not housekeeping.

**Hotfixes:** a CLI hotfix that doesn't touch the bridge contract is a normal patch through
the same develop→main flow. One that does must also bump `PROTOCOL_VERSION` — and if the
bump is major, hold it until the extension side is ready (§6).

## 4. Docs site (sfdt.dev)

The public site lives in the separate `scoobydrew83/sfdt-site` repo. Cloudflare
**Workers Builds auto-deploys `master`** — the GitHub workflow there is a build check only,
so merging to `master` is deploying.

- [ ] Run `/sync-docs-site` — version references, install commands, changelog highlights, staleness pass over commands/flags/config keys/MCP tools.
- [ ] Its **Step 2b catalog sync**: regenerate `generated/` catalogs **from the released ref (never develop)**, then in sfdt-site run `node scripts/sync-upstream-catalogs.mjs` and `--check` to confirm clean. Site counts render from these files, never by hand.
- [ ] Merge any **HELD draft docs PRs** for features shipping in this release (e.g. the args-json Action docs). Drafts are held so the site never documents unreleased behavior; releasing is what un-holds them.
- [ ] Verify the deploy landed: check the Workers Builds run for `master` and spot-check a changed page on https://sfdt.dev/.

## 5. Per-surface release notes

### Chrome extension (`@sfdt/extension`)

- Bump `extension/package.json#version` through the develop→main flow; `extension.yml` handles the CWS upload (auto-publish) and the `ext-vX.Y.Z` tag.
- Web Store **review takes days** — plan protocol-affecting releases so the CLI that speaks the new protocol is on npm *before or as* the extension clears review. Note the minimum `@sfdt/cli` version in the CHANGELOG entry.
- Do a full doc-staleness sweep, not just the CHANGELOG: README feature claims (sourced from the catalogs), `extension/PRIVACY.md` permissions vs the manifest, store listing, screenshots.

### VS Code extension (`sfdt.sfdt-devtools`)

- Bump `vscode/package.json#version` + `vscode/CHANGELOG.md` (+ README if features/settings changed — the Marketplace re-renders it on publish).
- Verify locally: `npm run lint -w vscode && npm run test:vscode && npm run build:vscode && npm run package:vscode`.
- On merge to `main`, `vscode-release.yml` publishes to the Marketplace and Open VSX. Workspace selection is by **path** (`-w vscode`), never package name — the manifest name is unscoped. `VSCE_PAT` or `OVSX_PAT` missing → the job fails before publishing anything; add the secret and re-run it (or, as a last resort, upload the `.vsix` by hand at the Marketplace publisher portal and with `npx ovsx publish <file>.vsix`).

### sf plugin (`@sfdt/plugin`)

- Nothing to do — published by the same `ci.yml` job **after** the CLI.
- Its oclif commands are code-generated from `createCli()`; never hand-edit them. Its `@sfdt/cli` dep is `>=0.14.1 <1.0.0`, not pinned, so the bump commit's `npm ci` never 404s. The coupled publish means installs resolve to the matching version, and the `<1.0.0` ceiling stops an old plugin from picking up a breaking 1.x CLI. `npm run check:workspace-deps` fails if the range stops accepting the CLI's own version. From a checkout, the plugin forwards to the repo's `bin/sfdt.js` (`monorepoEntrypoint` in `src/lib/forward.ts`), not the registry copy.

### flow-core / host

Nothing to do — flow-core is coupled to the CLI publish (and goes first); the host is bundled inside the CLI.

### First-release-only chores

- Make the GHCR package public (it's created private; `docker pull` 401s otherwise).
- Tick "Publish this Action to the GitHub Marketplace" on the Release once; it updates automatically afterwards.

## 6. Rollback playbook

npm versions are effectively immutable — **never unpublish** a release users may have
installed. Roll forward.

### npm published but docs/site failed or are stale

Do not touch npm. Fix the docs: re-run `/sync-docs-site`, merge to sfdt-site `master`,
verify the Workers Builds deploy. The package is fine; only the paper trail lagged.

### `@sfdt/cli` on npm but `@sfdt/flow-core` missing at the needed version

Should be impossible — the publish job orders flow-core first and fails the run otherwise.
If it somehow happens (e.g. a manual recovery publish done out of order): **stop everything**,
publish flow-core at the required version immediately, then verify
`npm install @sfdt/cli@X.Y.Z` resolves clean before doing anything else.

### Floating Action tag (`v0`) points at a broken release

```bash
git tag -f v0 vX.Y.(Z-1) && git push -f public v0    # back to last-good
```

Push to `public` — consumers resolve `v0` from the published repo, so moving the
tag anywhere else leaves the broken release live.

Leave the immutable `vX.Y.Z` tag alone. Ship a patch release; its publish job moves `v0`
forward again.

### Docs deployed claiming something stable that isn't

Revert or correct the sfdt-site page immediately (merging to `master` deploys). Then add
the offending phrase to the site's regression checks so the same claim can't ship silently
again.

### Protocol mismatch shipped

The CLI speaks a new major protocol; the store extension doesn't. Every user sees a
"major version mismatch" error until the extension clears review — this is the failure you
**prevent, not fix**: never merge a breaking-protocol CLI release until the matching
extension is through Web Store review. If it shipped anyway: patch the CLI to restore the
old protocol compatibility (roll forward) — don't wait days on the Store.

### Publish job failed mid-way

Nothing to unwind. Every publish step is idempotent, and the job re-runs until a published
GitHub Release `vX.Y.Z` exists. Fix the cause, push to `main`, and the job self-heals on that
run. If the release ended up as a draft, the next run publishes it on the existing tag.

## 7. Post-release

- [ ] Run `/post-release` — archives `pr-analysis/` gate artifacts into `released/`, confirms branch sync, enumerates cleanup items.
- [ ] Verify every distribution channel:
  - `npm view @sfdt/cli version` (and `@sfdt/flow-core`, `@sfdt/plugin`) shows the new version.
  - GHCR image tag present; Homebrew tap formula bumped; GitHub Release exists.
  - `v0` moved (stable releases only).
  - Marketplace / Web Store versions live (for VS Code / extension releases).
- [ ] `git rev-list --left-right --count main...develop` → `0	0` (§3 — the release isn't done until it is).
- [ ] Docs-site staleness pass done and deployed (§4).

## What this document does NOT cover

- Day-to-day commit hygiene.
- The `/release` skill — it wraps the version bump, CHANGELOG, and release-PR steps above into one interactive workflow.
- Branch protection and CODEOWNERS — see `.github/CODEOWNERS`.
