import { describe, expect, it } from "vitest";

import { check, type Crate, LAYERS } from "./rust-layers.ts";

// A workspace that keeps every rule; each case adds one faulty dependency to it.
const clean: Crate[] = Object.keys(LAYERS).map((name) => ({ name, dependencies: [] }));
clean
  .find((c) => c.name === "sf-diagnostics")
  ?.dependencies.push({ name: "sf-contract", kind: null });
clean.find((c) => c.name === "sf-serve")?.dependencies.push({ name: "sf-host", kind: null });
clean.find((c) => c.name === "sf-cli")?.dependencies.push({ name: "sf-serve", kind: null });
clean.find((c) => c.name === "sf-core")?.dependencies.push({ name: "thiserror", kind: null });

function withDependency(from: string, to: string, kind: string | null = null): Crate[] {
  return clean.map((c) =>
    c.name === from ? { ...c, dependencies: [...c.dependencies, { name: to, kind }] } : c,
  );
}

// Every rule of check(), with the dependency that must trip it.
const cases: [rule: string, workspace: Crate[]][] = [
  ["every-crate-has-a-layer", [...clean, { name: "sf-new", dependencies: [] }]],
  ["core-depends-on-no-crate", withDependency("sf-core", "sf-contract")],
  ["core-uses-only-pure-externals", withDependency("sf-core", "tokio")],
  ["contracts-use-only-core", withDependency("sf-contract", "sf-diagnostics")],
  ["intentions-do-not-use-each-other", withDependency("sf-worker", "sf-term")],
  ["host-does-not-use-cli-intentions", withDependency("sf-serve", "sf-worker")],
  ["nothing-depends-on-the-cli", withDependency("sf-host", "sf-cli")],
  ["nothing-depends-on-tools", withDependency("sf-contract", "sf-codegen", "dev")],
  ["tools-stand-alone", withDependency("sf-codegen", "sf-contract")],
];

describe("Rust layers", () => {
  it("accepts a workspace that keeps them", () => {
    expect(check(clean)).toEqual([]);
  });

  it.each(cases)("%s bites", (rule, workspace) => {
    expect(check(workspace).map((v) => v.rule)).toEqual([rule]);
  });

  it("lets sf-core's tests use any crate", () => {
    expect(check(withDependency("sf-core", "insta", "dev"))).toEqual([]);
  });
});
