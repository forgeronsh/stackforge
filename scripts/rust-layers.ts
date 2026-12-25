// The layers of the Rust workspace (P0-08), checked on `cargo metadata`: each crate of crates/
// has a layer, and a crate depends only on the layers below it. The same control as
// forgeronsh/codebase's four layers, extended to the host. Each rule has its failing case in
// scripts/rust-layers.test.ts. That sf-core does no I/O is checked by clippy
// (crates/sf-core/clippy.toml), with its failing case in scripts/deps-selftest.ts.
import { spawnSync } from "node:child_process";

export type Layer = "core" | "contract" | "cli-intention" | "host-intention" | "host" | "cli";

/** Every crate of the workspace, by package name. A new crate gets its line here. */
export const LAYERS: Readonly<Record<string, Layer>> = {
  "sf-core": "core",
  "sf-contract": "contract",
  "sf-diagnostics": "contract",
  // The migration rules: the build (sf-analyze) and the installers run the same check.
  "sf-migrate": "contract",
  // The bundle format (C1) is a contract: the CLI writes it, the runtime reads it (sf-install).
  "sf-bundle": "contract",
  // Pictures: bytes in, bytes out, for the host and for the module the cloud runs.
  "sf-image": "contract",
  "sf-image-wasm": "host-intention",
  // PDFs, the same way.
  "sf-pdf": "contract",
  "sf-pdf-wasm": "host-intention",
  // The boxes of compute(): Docker, and what a job leaves in its folder.
  "sf-compute": "host-intention",
  "sf-term": "cli-intention",
  "sf-analyze": "cli-intention",
  "sf-worker": "cli-intention",
  "sf-host": "host-intention",
  "sf-members": "host-intention",
  "sf-jobs": "host-intention",
  "sf-supervisor": "host-intention",
  "sf-front": "host-intention",
  "sf-ai": "host-intention",
  "sf-sql": "host-intention",
  "sf-install": "host-intention",
  "sf-identity": "cli-intention",
  // Confines the build worker, which runs the app's own code: in the cloud builder and locally.
  "sf-sandbox": "cli-intention",
  "sf-serve": "host",
  "sf-cli": "cli",
};

/** The external crates sf-core may use: pure data and errors, nothing that reaches the system. */
export const CORE_EXTERNALS: readonly string[] = ["serde", "serde_json", "thiserror"];

/** The workspace crates each layer may depend on, by layer. */
const MAY_USE: Readonly<Record<Layer, readonly Layer[]>> = {
  core: [],
  contract: ["core", "contract"],
  "cli-intention": ["core", "contract"],
  "host-intention": ["core", "contract"],
  host: ["core", "contract", "host-intention"],
  cli: ["core", "contract", "cli-intention", "host-intention", "host"],
};

export interface Crate {
  name: string;
  dependencies: { name: string; kind: string | null; path?: string }[];
}

export interface Violation {
  rule: string;
  from: string;
  to: string;
}

const RULE_BY_LAYER: Readonly<Record<Layer, string>> = {
  core: "core-depends-on-no-crate",
  contract: "contracts-use-only-core",
  "cli-intention": "intentions-do-not-use-each-other",
  "host-intention": "intentions-do-not-use-each-other",
  host: "host-does-not-use-cli-intentions",
  cli: "nothing-depends-on-the-cli",
};

/** The violations of the layers in a workspace, as `cargo metadata --no-deps` lists it. */
export function check(crates: readonly Crate[], layers = LAYERS): Violation[] {
  const violations: Violation[] = [];
  const members = new Set(crates.map((c) => c.name));
  for (const crate of crates) {
    const layer = layers[crate.name];
    if (layer === undefined) {
      violations.push({ rule: "every-crate-has-a-layer", from: crate.name, to: "-" });
      continue;
    }
    for (const dep of crate.dependencies) {
      if (dep.name === crate.name) continue;
      if (!members.has(dep.name)) {
        if (layer === "core" && dep.kind !== "dev" && !CORE_EXTERNALS.includes(dep.name)) {
          violations.push({
            rule: "core-uses-only-pure-externals",
            from: crate.name,
            to: dep.name,
          });
        }
        continue;
      }
      const target = layers[dep.name];
      if (target === undefined) continue; // reported on its own crate
      if (target === "cli") {
        violations.push({ rule: "nothing-depends-on-the-cli", from: crate.name, to: dep.name });
      } else if (!MAY_USE[layer].includes(target)) {
        violations.push({ rule: RULE_BY_LAYER[layer], from: crate.name, to: dep.name });
      } else if (layer === "contract" && crate.name === "sf-contract" && dep.name !== "sf-core") {
        // sf-diagnostics reads the generated types; the generated types read nothing of ours.
        violations.push({ rule: "contracts-use-only-core", from: crate.name, to: dep.name });
      }
    }
  }
  return violations;
}

/** The workspace's crates, from `cargo metadata`. */
export function readWorkspace(cwd: string): Crate[] {
  const run = spawnSync("cargo", ["metadata", "--format-version", "1", "--no-deps", "--locked"], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.status !== 0) throw new Error(`cargo metadata failed: ${run.stderr}`);
  const metadata = JSON.parse(run.stdout) as { packages: Crate[] };
  return metadata.packages;
}

if (import.meta.main) {
  const violations = check(readWorkspace(`${import.meta.dirname}/..`));
  for (const v of violations) console.error(`layers: ${v.rule}: ${v.from} -> ${v.to}`);
  if (violations.length > 0) process.exit(1);
  console.log("layers: ok");
}
