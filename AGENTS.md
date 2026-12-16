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

- `docs/`, once there is something to put in it: user documentation only, what ships with the product, so that the README stays short. Every record of the work (research, decisions, plans, product, architecture) is a Linear document of team `SF`, never a file here.
- `.prototools` the pinned versions of the tools (proto); `scripts/setup` installs them and the git hooks.
- `scripts/lint`, `scripts/test`, `scripts/build` the steps of the CI; `scripts/check` runs them all (the heavy tier). The CI runs a light tier on a pull request into a delivery branch (`delivery/*`) or a draft: `CHECK_TIER=light CHECK_BASE=<base branch> ./scripts/lint` and `./scripts/test` check the same locally; `scripts/banner.py` redraws `assets/banner.svg` and `assets/banner.png`.
- `.copier-answers.yml` the answers this repository was made from (`forgeronsh/template`, Copier). `copier update` brings the template's later versions; never edit the file by hand (skill `template`).

## TypeScript

- Bun is the package manager and runs the scripts; moon runs the tasks of each project (`moon.yml`). Versions are pinned in `.prototools` and the root `package.json`, exactly, with no `^` or `~`.
- `packages/*` are libraries, never compiled: `exports` points at `src/*.ts`.
- A new package: a `package.json` (`"private": true`, `workspace:*` for the packages it imports), a `moon.yml`, a `tsconfig.json` that extends `@stackforge/tsconfig/base.json`, and its line in the team's `Architecture` document in Linear.
- A package imports only what its `package.json` declares (Bun's isolated install enforces it). Import rules are in `.dependency-cruiser.cjs`.
- Tests sit next to the code: `src/**/*.test.ts`, run by vitest.
- After a change: `bun run format` (oxfmt). `bun run check` is the whole check: types, lint, format, tests, knip, import rules.

## Rust

- A Cargo workspace: one crate per folder of `crates/`, the toolchain pinned in `rust-toolchain.toml` (rustup reads it), dependencies pinned exactly (`=1.2.3`) in `[workspace.dependencies]`.
- No `unsafe`, `unwrap`, `expect`, `panic` or indexing in library code: the workspace lints say so (tests are allowed them in `clippy.toml`). `#[expect(lint, reason = "...")]`, never `#[allow]`.
- `crates/core` holds the domain and does no I/O; `crates/cli` is the binary. One crate depends on another through `[workspace.dependencies]` (`path`).
- Libraries use thiserror, binaries anyhow.
- `cargo fmt` what you touched; `scripts/lint` runs `cargo fmt --check` and `cargo clippy -- -D warnings`, and `cargo deny check` (licences, sources) when cargo-deny is installed.

## Work method: Nanofactory

The work of this repository lives in Linear with the Nanofactory method, from the Claude Code plugin `nanofactory@nanofactory` (`forgeronsh/nanofactory`).

- Linear: workspace `forgeronsh`, team `SF`.
- Git holds only code: every record of the work (research, reports, decisions, plans, product, architecture) is a Linear document or issue of the team, never a file in this repository.
- Use the plugin's skills: `nf-run` to work a ticket, `nf-next`, `nf-plan`, `nf-decide`, `nf-bench`, `nf-review`, `nf-orchestrate`, `nf-audit`, `nf-setup`, `nf-migrate`. Without the plugin, read `plugin/reference/METHOD.md` of `forgeronsh/nanofactory` before any work.
