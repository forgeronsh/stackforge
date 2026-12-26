# stackforge: instructions for agents

An open source framework for internal business apps

Run `./scripts/check` before every commit: the CI runs the same script, and the git hooks
(`pre-commit install`) run it before a push.

- Everything is in English: code, comments, documentation.
- Commit messages and pull request titles are Conventional Commits: they tell what a release holds and which number it takes.
- Never commit a secret. Pin exact versions and commit the lockfile.
- No GPL, AGPL or LGPL dependency: the dependency review of a pull request refuses them.
- `CLAUDE.md` is one line, `@AGENTS.md`: edit this file, not that one.

## Where things are

- `docs/`, once there is something to put in it: user documentation only, what ships with the product, so that the README stays short. Every record of the work (research, decisions, plans, product, architecture, missions) lives outside this repository, in the project's shared folder: never a file here.
- `.prototools` the pinned versions of the tools (proto); `scripts/setup` installs them and the git hooks.
- `scripts/lint`, `scripts/test`, `scripts/build` the steps of the CI; `scripts/check` runs them all (the heavy tier). The CI runs a light tier on a pull request into a delivery branch (`delivery/*`) or a draft: `CHECK_TIER=light CHECK_BASE=<base branch> ./scripts/lint` and `./scripts/test` check the same locally; `scripts/banner.py` redraws `assets/banner.svg` and `assets/banner.png`.
- `.copier-answers.yml` the answers this repository was made from (`forgeronsh/template`, Copier). `copier update` brings the template's later versions; never edit the file by hand (skill `template`).

## TypeScript

- Bun is the package manager and runs the scripts; moon runs the tasks of each project (`moon.yml`). Versions are pinned in `.prototools` and the root `package.json`, exactly, with no `^` or `~`.
- `packages/*` are libraries, never compiled, named `@stackforge/<folder>`: `exports` points at `src/*.ts`. `packages/contracts` is the source of every contract (Zod): the JSON Schemas and the Rust types of `sf-contract` are generated from it.
- A new package: a `package.json` (`"private": true`, `workspace:*` for the packages it imports), a `moon.yml`, a `tsconfig.json` that extends `@stackforge/tsconfig/base.json`.
- A package imports only what its `package.json` declares (Bun's isolated install enforces it). Import rules are in `.dependency-cruiser.cjs`; each has its failing case in `scripts/deps-selftest.ts` (`bun run deps:selftest`), which fails while a rule has none.
- A contract changes in Zod (`packages/contracts`), then `bun run contracts:schemas` (the JSON Schemas of `schemas/`) and `bun run contracts:rust` (the Rust types of `crates/sf-contract/src/generated/`, by the pinned tool cargo-typify 0.11.0: `cargo install cargo-typify --version 0.11.0 --locked`, about 4 minutes in a fresh cloud container, so start it in the background at the beginning of a session that changes a contract): CI fails when either is stale. Its fixtures go in `fixtures/<contract>/{valid,invalid}/`; both languages read them.
- Diagnostics follow `stackforge.diagnostics/1` (`packages/contracts/src/diagnostics`); a new code goes in its `codes.ts` with the producer that emits it.
- Tests sit next to the code: `src/**/*.test.ts`, run by vitest.
- After a change: `bun run format` (oxfmt). `bun run check` is the whole check: types, lint, format, tests, knip, import rules.

## Interface (the Forgeron kit)

- Every screen is drawn with the components of the Forgeron kit (`forgeronsh/ui`, Trame): never hand-written markup or CSS for something the kit has (cards, lists, checks, steppers, dialogs, empty states, the app frame, onboarding blocks).
- The kit is installed in our code, like shadcn: `packages/ui` (`@stackforge/ui`) holds the source of every component under `src/components/forgeron/`, installed from the registry <https://ui.forgeron.sh/r/> (`components.json` of that package, namespace `@forgeron`). Import from it (`@stackforge/ui/button`, `@stackforge/ui/styles.css`).
- Before you draw a screen: list what exists (`ls packages/ui/src/components/forgeron`, `bunx shadcn@latest view @forgeron/<item>`, the gallery on <https://ui.forgeron.sh>), then **read the source of the components you use** (their props, their parts) and of the closest block (workspace shell, onboarding, settings, members, sign-in). Do not guess a prop.
- The frame of an app's page is `AppFrame` (`@stackforge/ui/frame`, in `packages/ui/src/components/frame/`, ours and not installed): the switcher between apps, the search, the account and the bell, wired to the front door. An app gives its places, its title and its body; it never draws those parts itself.
- A component or an update missing here: `cd packages/ui && bunx shadcn@latest add @forgeron/<item> --overwrite` (`forgeron` installs everything), then `bun run format`. Never edit an installed file to change the look: change the kit in `forgeronsh/ui`, release it, install again.
- Fonts: Stackforge uses only the faces of `@forgeron/font` (Forgeron Text, Forgeron Pixel, Forgeron Pixel Mono) through the kit's tokens (`--font-text`, `--font-pixel`, `--font-code`); `scripts/fonts.test.ts` fails on any other family (Geist, Inter, ...) in `packages/`, `catalog/`, `apps/` or the CSS embedded by `crates/`. After a kit update, `bun run sign-in-css` redraws the stylesheets of the server-rendered pages.
- The catalog apps (`catalog/*`) still import the package `@forgeron/ui` (a release tarball); a screen moves to `@stackforge/ui` when it is touched. The cloud's server-rendered pages (console, account, sign-in, in `packages/provider-cloudflare`: `console-page.tsx`, `account-page.tsx`, `sign-in-page.tsx`) are drawn by the kit's components from `@stackforge/ui`, rendered with `react-dom/server` and no script of their own; their stylesheet is the kit's, built by `bun run sign-in-css`. Never write their markup as strings.

## Rust

- A Cargo workspace: one crate per folder of `crates/`, the toolchain pinned in `rust-toolchain.toml` (rustup reads it), dependencies pinned exactly (`=1.2.3`) in `[workspace.dependencies]`.
- No `unsafe`, `unwrap`, `expect`, `panic` or indexing in library code: the workspace lints say so (tests are allowed them in `clippy.toml`). `#[expect(lint, reason = "...")]`, never `#[allow]`.
- A crate's folder is its package name: `crates/sf-<role>` (`sf-core` the domain, no I/O; `sf-cli` the binary `stackforge`, no logic of its own). One crate depends on another through `[workspace.dependencies]` (`path`). Crates are not published (`publish = false`).
- The layers of the crates are in `scripts/rust-layers.ts` (`bun run layers`): a new crate gets its line there. `sf-core` does no I/O: `crates/sf-core/clippy.toml` refuses files, network, processes, environment, clock and printing.
- Libraries use thiserror, binaries anyhow.
- `cargo fmt` what you touched; `scripts/lint` runs `cargo fmt --check` and `cargo clippy -- -D warnings`, and `cargo deny check` (licences, sources) when cargo-deny is installed.

## Forgeron Cloud (production)

- A pull request that touches what runs in production (`packages/provider-cloudflare`, `packages/host-core`, `packages/contracts`, `catalog/*` system apps) is not finished when it is merged: it is finished when production answers well. After the deploy, check that the smoke test of `deploy-cloud.yml` is green (`scripts/smoke-cloud.ts`: page, `/admin/api`, `/mcp` on the test Organization `smokeci`); if it rolled the deploy back, the change is not done, fix it before anything else.
- Batch deploys: each merge to `main` that changes the cloud deploys at 100%. Group related changes in one pull request, and do not merge several cloud pull requests one after the other without waiting for the smoke test of the previous one.
- A fix to a bug seen in production comes with a test that fails without it, on the real thing (workerd, the real `AppLogTail` and loader, big fixtures such as `platform.test.ts` "a big bundle"), never only on a fake of the platform.
- The 5xx alert (`alert-cloud.yml`) opens the issue `Forgeron Cloud: server errors`; an open one is looked at before new work.
- The Builds and Seal Workers are not deployed by a merge. The Builds service: run the workflow `deploy-builds.yml` (it builds an app with the new image before it deploys), after a merge that changes `builder/`, `src/builds.ts`, `src/build.ts` or the CLI's build and analysis. An older service refuses what is newer than it. By hand: `scripts/builder-context.ts`, `scripts/smoke-builder.ts`, then `wrangler deploy -c wrangler.builds.jsonc`.
- Never deploy Builds before Seal: the Seal Worker refuses a statement newer than it, so no build could be sealed. Run `deploy-seal.yml` first, and wait until it is green. `deploy-builds.yml` puts the new Worker in production before it updates the container: a run that fails there still changed production, so put the previous version of `forgeron-builds` back.
- Hub, Administration and Tasks are built by the Builds service in production: they use a new form of the SDK (`trigger()`, `workflow()`) only once a Builds service that knows it is deployed.
