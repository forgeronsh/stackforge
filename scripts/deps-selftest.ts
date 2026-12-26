// Proves that each rule of .dependency-cruiser.cjs refuses what it must: for each case, writes a
// faulty file, runs depcruise on it, expects the rule among the violations, then removes the file.
// Every rule must have a case and every case a rule, or this script fails. (Method of
// reeplika/linear, scripts/deps-selftest.ts.)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const config = require("../.dependency-cruiser.cjs") as { forbidden: { name: string }[] };

interface Case {
  rule: string;
  /** Path relative to the root, then content. */
  files: Record<string, string>;
}

// Cases import packages by relative path: with Bun's isolated install an undeclared
// `@stackforge/x` import is already refused by no-unresolved, before the boundary rules.
const F = "__boundary_fixture";
const to = (pkg: string) => `../../${pkg}/src/index.ts`;
const cases: Case[] = [
  {
    rule: "no-cycles",
    files: {
      [`packages/sdk/src/${F}_a.ts`]: `import type {} from "./${F}_b.ts";\n`,
      [`packages/sdk/src/${F}_b.ts`]: `import type {} from "./${F}_a.ts";\n`,
    },
  },
  {
    rule: "no-unresolved",
    files: { [`packages/sdk/src/${F}.ts`]: `import "./does-not-exist.ts";\n` },
  },
  {
    rule: "packages-do-not-import-apps",
    files: {
      [`apps/${F}/src/index.ts`]: `export {};\n`,
      [`packages/sdk/src/${F}.ts`]: `import "../../../apps/${F}/src/index.ts";\n`,
    },
  },
  {
    rule: "apps-do-not-import-each-other",
    files: {
      [`apps/${F}_a/src/index.ts`]: `export {};\n`,
      [`apps/${F}_b/src/index.ts`]: `import "../../${F}_a/src/index.ts";\n`,
    },
  },
  {
    rule: "catalog-apps-use-only-the-sdk",
    files: { [`catalog/${F}/src/index.ts`]: `import "../../../packages/kernel/src/index.ts";\n` },
  },
  {
    rule: "contracts-is-a-leaf",
    files: { [`packages/contracts/src/${F}.ts`]: `import "${to("sdk")}";\n` },
  },
  {
    rule: "host-core-sees-only-contracts",
    files: { [`packages/host-core/src/${F}.ts`]: `import "${to("sdk")}";\n` },
  },
  {
    rule: "sdk-sees-contracts-and-blocks",
    files: { [`packages/sdk/src/${F}.ts`]: `import "${to("kernel")}";\n` },
  },
  {
    rule: "blocks-see-nothing",
    files: { [`packages/blocks/src/${F}.ts`]: `import "${to("contracts")}";\n` },
  },
  {
    rule: "testing-sees-contracts-and-host-core",
    files: { [`packages/testing/src/${F}.ts`]: `import "${to("sdk")}";\n` },
  },
  {
    rule: "bridges-see-only-contracts",
    files: { [`packages/bridges/src/${F}.ts`]: `import "${to("socle")}";\n` },
  },
  {
    rule: "providers-see-contracts-and-host-core",
    files: { [`packages/provider-host/src/${F}.ts`]: `import "${to("kernel")}";\n` },
  },
  {
    rule: "kernel-sees-sdk-and-contracts",
    files: { [`packages/kernel/src/${F}.ts`]: `import "${to("socle")}";\n` },
  },
  {
    rule: "socle-never-imports-a-provider",
    files: { [`packages/socle/src/${F}.ts`]: `import "${to("provider-cloudflare")}";\n` },
  },
  {
    rule: "build-reads-definitions-through-the-sdk",
    files: { [`packages/build/src/${F}.ts`]: `import "${to("kernel")}";\n` },
  },
  {
    rule: "rules-stand-alone",
    files: { [`packages/rules/src/${F}.ts`]: `import "${to("contracts")}";\n` },
  },
  {
    rule: "conformance-sees-contracts-and-testing",
    files: { [`packages/conformance/src/${F}.ts`]: `import "${to("socle")}";\n` },
  },
  {
    rule: "codemode-stands-alone",
    files: { [`packages/codemode/src/${F}.ts`]: `import "${to("sdk")}";\n` },
  },
  {
    rule: "app-kit-stands-alone",
    files: { [`packages/app-kit/src/${F}.ts`]: `import "${to("sdk")}";\n` },
  },
  {
    rule: "harness-has-no-code-imports",
    files: { [`packages/harness/src/${F}.ts`]: `import "${to("sdk")}";\n` },
  },
  {
    rule: "testing-only-in-tests",
    files: { [`packages/kernel/src/${F}.ts`]: `import "${to("testing")}";\n` },
  },
  {
    rule: "isolate-has-no-node-or-bun",
    files: { [`packages/kernel/src/${F}.ts`]: `import "node:fs";\n` },
  },
  {
    rule: "isolate-has-no-bun-modules",
    files: { [`packages/socle/src/${F}.ts`]: `import "bun:sqlite";\n` },
  },
];

const declared = config.forbidden.map((r) => r.name).sort();
const covered = [...new Set(cases.map((c) => c.rule))].sort();
if (JSON.stringify(declared) !== JSON.stringify(covered)) {
  console.error("deps-selftest: rules without a case, or cases without a rule:", {
    declared,
    covered,
  });
  process.exit(1);
}

let failures = 0;
for (const c of cases) {
  const paths = Object.keys(c.files);
  const created: string[] = [];
  try {
    for (const [path, content] of Object.entries(c.files)) {
      const dir = dirname(join(root, path));
      if (!existsSync(dir)) {
        const first = mkdirSync(dir, { recursive: true });
        if (first) created.push(first);
      }
      writeFileSync(join(root, path), content);
    }
    const run = spawnSync(
      join(root, "node_modules/.bin/depcruise"),
      [...paths, "--config", ".dependency-cruiser.cjs", "--output-type", "json"],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    const report = JSON.parse(run.stdout) as {
      summary: { violations: { rule: { name: string } }[] };
    };
    const rules = new Set(report.summary.violations.map((v) => v.rule.name));
    if (rules.has(c.rule)) {
      console.log(`ok    ${c.rule}`);
    } else {
      failures++;
      console.error(`FAIL  ${c.rule}: got ${JSON.stringify([...rules])}`);
    }
  } finally {
    for (const path of paths) rmSync(join(root, path), { force: true });
    for (const dir of created) rmSync(dir, { recursive: true, force: true });
  }
}

// Rust: sf-core does no I/O (crates/sf-core/clippy.toml). A module that reads a file, the
// environment and prints is added to sf-core for one clippy run, then removed.
const ioCase = (): boolean => {
  const lib = join(root, "crates/sf-core/src/lib.rs");
  const fixture = join(root, `crates/sf-core/src/${F}.rs`);
  const original = readFileSync(lib, "utf8");
  try {
    writeFileSync(
      fixture,
      `pub fn io() -> usize {\n    println!("hi");\n    std::fs::read_to_string("x").map_or(0, |s| s.len())\n        + std::env::var("HOME").map_or(0, |s| s.len())\n}\n`,
    );
    writeFileSync(lib, `${original}\npub mod ${F};\n`);
    const run = spawnSync(
      "cargo",
      [
        "clippy",
        "--quiet",
        "--package",
        "sf-core",
        "--message-format",
        "json",
        "--",
        "-D",
        "warnings",
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    const lints = new Set(
      run.stdout
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as { message?: { code?: { code?: string } } })
        .map((record) => record.message?.code?.code)
        .filter((code): code is string => code !== undefined),
    );
    const expected = ["clippy::disallowed_macros", "clippy::disallowed_methods"];
    const missing = expected.filter((lint) => !lints.has(lint));
    if (missing.length === 0) {
      console.log("ok    sf-core-does-no-io (clippy)");
      return true;
    }
    console.error(
      `FAIL  sf-core-does-no-io: missing ${JSON.stringify(missing)}, got ${JSON.stringify([...lints])}`,
    );
    return false;
  } finally {
    writeFileSync(lib, original);
    rmSync(fixture, { force: true });
  }
};
if (!process.argv.includes("--ts-only") && !ioCase()) failures++;

if (failures > 0) process.exit(1);
console.log(`deps-selftest: ${cases.length} import rules and the sf-core I/O rule bite.`);
