#!/bin/sh
# Installs the stackforge command: curl -fsSL https://github.com/forgeronsh/stackforge/releases/latest/download/install.sh | sh
#
# It picks the archive of this system (Linux or macOS, x64 or arm64), checks its sha256 and puts
# the binary in ~/.stackforge/bin. Settings, all optional:
#   STACKFORGE_VERSION       a release such as 0.1.0 (default: the latest)
#   STACKFORGE_INSTALL       where to install (default: ~/.stackforge), the binary goes in bin/
#   STACKFORGE_DOWNLOAD_URL  where the archives are (default: the GitHub release), for mirrors
set -eu

say() { printf '%s\n' "$*"; }
fail() { printf 'stackforge install: %s\n' "$*" >&2; exit 1; }

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "no build for $(uname -s); Linux and macOS only for now" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "no build for the processor $(uname -m); x64 and arm64 only" ;;
esac
# An x64 shell under Rosetta still runs on Apple silicon: take the native build.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64
fi
archive="stackforge-$os-$arch.tar.gz"

repo="https://github.com/forgeronsh/stackforge/releases"
if [ -n "${STACKFORGE_DOWNLOAD_URL:-}" ]; then
  base="$STACKFORGE_DOWNLOAD_URL"
elif [ -n "${STACKFORGE_VERSION:-}" ]; then
  base="$repo/download/v${STACKFORGE_VERSION#v}"
else
  base="$repo/latest/download"
fi
dest="${STACKFORGE_INSTALL:-$HOME/.stackforge}"

if command -v curl >/dev/null 2>&1; then
  fetch() { curl -fsSL --retry 3 -o "$2" "$1"; }
elif command -v wget >/dev/null 2>&1; then
  fetch() { wget -q -O "$2" "$1"; }
else
  fail "curl or wget is needed"
fi
if command -v sha256sum >/dev/null 2>&1; then
  digest() { sha256sum "$1" | cut -d ' ' -f 1; }
elif command -v shasum >/dev/null 2>&1; then
  digest() { shasum -a 256 "$1" | cut -d ' ' -f 1; }
else
  fail "sha256sum or shasum is needed to check the download"
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

say "Downloading $archive"
fetch "$base/$archive" "$tmp/$archive" || fail "cannot download $base/$archive"
fetch "$base/$archive.sha256" "$tmp/$archive.sha256" || fail "cannot download $base/$archive.sha256"
expected="$(cut -d ' ' -f 1 < "$tmp/$archive.sha256")"
actual="$(digest "$tmp/$archive")"
[ "$expected" = "$actual" ] || fail "the archive does not match its sha256 ($actual, expected $expected)"

tar -xzf "$tmp/$archive" -C "$tmp"
mkdir -p "$dest/bin"
mv -f "$tmp/stackforge" "$dest/bin/stackforge"
chmod 755 "$dest/bin/stackforge"
say "Installed $("$dest/bin/stackforge" --version) in $dest/bin"

case ":$PATH:" in
  *":$dest/bin:"*) ;;
  *)
    say ""
    say "Add it to your PATH, in ~/.zshrc or ~/.bashrc:"
    say "  export PATH=\"$dest/bin:\$PATH\""
    ;;
esac
