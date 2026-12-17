<p align="center">
  <img src="assets/banner.svg" alt="stackforge" width="100%" />
</p>

<p align="center">
  <strong>An open source framework for internal business apps</strong><br />
  <sub>A second, smaller sentence: for whom, and what makes it different.</sub>
</p>

<p align="center">
  <a href="https://github.com/forgeronsh/stackforge/actions/workflows/ci.yml"><img src="https://github.com/forgeronsh/stackforge/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/forgeronsh/stackforge/releases"><img src="https://img.shields.io/github/v/release/forgeronsh/stackforge?style=flat-square&labelColor=0a0a0a&color=2e2e2e&label=version" alt="Version" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/forgeronsh/stackforge?style=flat-square&labelColor=0a0a0a&color=2e2e2e" alt="License" /></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/forgeronsh/stackforge"><img src="https://img.shields.io/ossf-scorecard/github.com/forgeronsh/stackforge?style=flat-square&labelColor=0a0a0a&color=2e2e2e&label=openssf+scorecard" alt="OpenSSF Scorecard" /></a>
</p>

<p align="center">
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="SECURITY.md">Security</a>
</p>

## About

One paragraph: what stackforge is, who it is for, and what it does not do.

Status: design. The product, the architecture and the plan are kept outside this repository: it holds only code.

## Install the CLI

Not published yet: the first release will offer

```bash
curl -fsSL https://github.com/forgeronsh/stackforge/releases/latest/download/install.sh | sh
npm install --global <scope>/stackforge   # the scope is being chosen
brew install forgeronsh/tap/stackforge
```

on Linux and macOS, x64 and arm64. The Release workflow builds the binaries and publishes
each channel once its token is set (see `.github/workflows/release.yml`).

## Getting started

```bash
./scripts/setup   # the tools of .prototools (proto), the packages (bun install) and the git hooks (pre-commit)
./scripts/check   # what the CI checks
```

Prerequisites, conventions and the full check are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Contributing

Contributions go through pull requests to `main`. Read the [contributing guide](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md) first.

## Security

Found a vulnerability? Do not open a public issue: report it privately as the [security policy](SECURITY.md) explains.

## License

Apache-2.0. See [LICENSE](LICENSE).
