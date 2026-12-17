#!/usr/bin/env node
// The `stackforge` command of the npm package: it runs the native binary that npm installed
// with the platform's own package (an optional dependency, the way esbuild and Biome do), and
// exits with its code. No download at install time, no postinstall script.
"use strict";

const { spawnSync } = require("node:child_process");
const { join } = require("node:path");

const own = require("../package.json");
const scope = own.name.includes("/") ? `${own.name.split("/")[0]}/` : "";
const platform = `${process.platform}-${process.arch}`;
const name = `${scope}cli-${platform}`;

let binary;
try {
  binary = join(require.resolve(`${name}/package.json`), "..", "bin", "stackforge");
} catch {
  const known = Object.keys(own.optionalDependencies || {})
    .map((d) => d.split("cli-")[1])
    .join(", ");
  process.stderr.write(
    `stackforge: no binary for ${platform} (the package ${name} is not installed).\n` +
      `Builds exist for: ${known}.\n` +
      "If you installed with --no-optional or --omit=optional, install again without it.\n" +
      "Or use the script: curl -fsSL https://github.com/forgeronsh/stackforge/releases/latest/download/install.sh | sh\n",
  );
  process.exit(1);
}

const result = spawnSync(binary, process.argv.slice(2), { stdio: "inherit" });
if (result.error) {
  process.stderr.write(`stackforge: cannot run ${binary}: ${result.error.message}\n`);
  process.exit(1);
}
if (result.signal) process.kill(process.pid, result.signal);
process.exit(result.status ?? 1);
