// Import rules between the projects of the monorepo (P0-08). A new rule says why in a comment,
// and has its failing case in scripts/deps-selftest.ts, which fails while a rule has none.
//
// The layers, from the bottom: contracts (the Zod source of every contract), then host-core
// (host-api/1 in TypeScript), then sdk, testing, bridges and the providers, then kernel, then
// socle. build reads definitions through the sdk;
// rules and codemode stand alone. Rust and TypeScript never import each other: they meet in schemas/ and
// fixtures/ only. A package's own tests may import more (`testing`, `node:*`) than its code.

// What runs in the isolate (workerd, Cloudflare): no Node or Bun module there.
const ISOLATE =
  "^packages/(app-kit|contracts|host-core|sdk|blocks|kernel|socle|bridges|codemode|provider-[^/]+)/src/";
// A test file, or a package's test helpers (`src/testing.ts` and the folder beside it),
// which only its tests import.
const TEST = "\\.test\\.ts$|/src/testing(\\.ts$|/)";

/** A rule that lets the files of `pkg` import, among the packages, only `allowed`. */
function importsOnly(name, pkg, allowed, why) {
  const keep = [pkg, ...allowed].join("|");
  return {
    name,
    comment: why,
    severity: "error",
    from: { path: `^packages/${pkg}/`, pathNot: TEST },
    to: { path: `^packages/(?!(${keep})/)` },
  };
}

module.exports = {
  forbidden: [
    { name: "no-cycles", severity: "error", from: {}, to: { circular: true } },
    {
      // `cloudflare:*` modules are given by workerd itself.
      name: "no-unresolved",
      severity: "error",
      from: {},
      to: { couldNotResolve: true, pathNot: "^cloudflare:" },
    },
    {
      // A package is a library: it never reaches into a deployable.
      name: "packages-do-not-import-apps",
      severity: "error",
      from: { path: "^packages/" },
      to: { path: "^apps/" },
    },
    {
      // An app is deployed alone: what two apps share moves to a package.
      name: "apps-do-not-import-each-other",
      severity: "error",
      from: { path: "^apps/([^/]+)/" },
      to: { path: "^apps/([^/]+)/", pathNot: "^apps/$1/" },
    },
    {
      // A catalog app or an example is what an app author writes: it sees the SDK, the kit
      // (@stackforge/ui, the installed copy of the Forgeron components) and the pure helpers the
      // apps share (@stackforge/app-kit), and nothing of the engine.
      name: "catalog-apps-use-only-the-sdk",
      severity: "error",
      from: { path: "^(catalog|examples)/" },
      to: { path: "^packages/(?!(sdk|ui|app-kit)/)" },
    },
    importsOnly(
      "contracts-is-a-leaf",
      "contracts",
      [],
      "Every part reads the contracts; they read nothing of ours, so a contract never drags a part along.",
    ),
    importsOnly(
      "host-core-sees-only-contracts",
      "host-core",
      ["contracts"],
      "The host code that the fake and the cloud share stands on the contracts alone.",
    ),
    importsOnly(
      "sdk-sees-contracts-and-blocks",
      "sdk",
      ["contracts", "blocks"],
      "The author's API stays thin; blocks/1 is the one other package it re-exports.",
    ),
    importsOnly(
      "blocks-see-nothing",
      "blocks",
      [],
      "blocks/1 is a format: the phone, the preview and the SDK read it, it reads no part.",
    ),
    importsOnly(
      "testing-sees-contracts-and-host-core",
      "testing",
      ["contracts", "host-core"],
      "Fakes stand on the contracts and on the host code the cloud runs.",
    ),
    importsOnly(
      "bridges-see-only-contracts",
      "bridges",
      ["contracts"],
      "Bridges are contracts between apps.",
    ),
    importsOnly(
      "providers-see-contracts-and-host-core",
      "provider-[^/]+",
      ["contracts", "host-core", "codemode", "ui"],
      "A provider translates a contract to one infrastructure, nothing more; code mode only runs scripts; the cloud's console pages are drawn with the kit (packages/ui).",
    ),
    importsOnly(
      "kernel-sees-sdk-and-contracts",
      "kernel",
      ["sdk", "contracts"],
      "The kernel runs what the sdk describes.",
    ),
    importsOnly(
      "socle-never-imports-a-provider",
      "socle",
      ["kernel", "sdk", "contracts"],
      "The socle runs the same on every target: the provider is given to it, never imported.",
    ),
    importsOnly(
      "build-reads-definitions-through-the-sdk",
      "build",
      ["sdk", "contracts"],
      "The build worker reads definitions; it never runs the kernel or the socle.",
    ),
    importsOnly("rules-stand-alone", "rules", [], "Oxlint plugins load alone, in the linter."),
    importsOnly(
      "conformance-sees-contracts-and-testing",
      "conformance",
      ["contracts", "testing"],
      "A conformance suite tests a provider through the contract only.",
    ),
    importsOnly(
      "codemode-stands-alone",
      "codemode",
      [],
      "Code mode reads app tool lists as plain MCP data, so every host can run it: the Rust server through its runner, the cloud in a Worker.",
    ),
    importsOnly(
      "app-kit-stands-alone",
      "app-kit",
      [],
      "Pure helpers for the code of apps: hours and conditions, no table and no screen.",
    ),
    importsOnly("harness-has-no-code-imports", "harness", [], "The harness ships text, not code."),
    {
      // Fakes in production code would run in production.
      name: "testing-only-in-tests",
      severity: "error",
      from: {
        path: "^(packages|apps|catalog)/",
        pathNot: `${TEST}|^packages/(testing|conformance)/`,
      },
      to: { path: "^packages/testing/" },
    },
    {
      // Code that runs in the isolate cannot load Node or Bun modules (workerd has neither).
      name: "isolate-has-no-node-or-bun",
      severity: "error",
      from: { path: ISOLATE, pathNot: TEST },
      to: { dependencyTypes: ["core"] },
    },
    {
      // Bun's own modules (`bun:sqlite`, `bun:test`) are not core modules to the resolver.
      name: "isolate-has-no-bun-modules",
      severity: "error",
      from: { path: ISOLATE, pathNot: TEST },
      to: { path: "^bun:" },
    },
  ],
  options: {
    doNotFollow: { path: "(^|/)(node_modules|dist)/" },
    // packages/*/fixtures/ are sample projects that tests copy and build (the build worker's
    // stand-in apps): their imports resolve inside the copy, not in this repository.
    exclude: "(^|/)(node_modules|dist|\\.wrangler)/|^packages/[^/]+/fixtures/",
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "types", "default"],
    },
  },
};
