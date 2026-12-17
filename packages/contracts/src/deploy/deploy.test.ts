import { describe, expect, it } from "vitest";

import { CONTRACT_SCHEMAS } from "../registry.ts";
import { jsonCases } from "../testing.ts";
import {
  DEPLOY_TRANSITIONS,
  bundleMigrations,
  canMove,
  deployRequestProblems,
  migrationsDigest,
} from "./rules.ts";
import { DeployRequestSchema, DeployStateSchema } from "./schema.ts";

const DEPLOY = [
  "deploy-request",
  "deploy",
  "deploy-event",
  "deploy-seal",
  "deploy-confirm",
  "rollback-request",
  "install-package",
  "api-error",
];

describe.each(DEPLOY)("C7 %s fixtures through Zod", (name) => {
  const schema = CONTRACT_SCHEMAS[name]!;
  it.each(jsonCases(`${name}/valid`))("accepts valid/%s", (_, value) => {
    expect(schema.safeParse(value).error?.issues ?? []).toEqual([]);
  });
  it.each(jsonCases(`${name}/invalid`))("refuses invalid/%s", (_, value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});

describe("deploy request rules", () => {
  it("finds no problem in the valid requests", () => {
    for (const [, value] of jsonCases("deploy-request/valid"))
      expect(deployRequestProblems(DeployRequestSchema.parse(value))).toEqual([]);
  });
  it.each([
    ["files-not-sorted", "files_not_sorted"],
    ["lockfile-not-listed", "lockfile_not_listed"],
  ])("invalid-rules/%s gives %s", (file, problem) => {
    const value = Object.fromEntries(jsonCases("deploy-request/invalid-rules"))[file];
    expect(deployRequestProblems(DeployRequestSchema.parse(value))).toContain(problem);
  });
});

describe("deploy states", () => {
  it("lists every state, and final states go nowhere", () => {
    expect(Object.keys(DEPLOY_TRANSITIONS).sort()).toEqual([...DeployStateSchema.options].sort());
    for (const state of ["failed", "cancelled", "superseded"] as const)
      expect(DEPLOY_TRANSITIONS[state]).toEqual([]);
  });
  it("goes live only through installing", () => {
    const intoLive = Object.entries(DEPLOY_TRANSITIONS)
      .filter(([, targets]) => targets.includes("live"))
      .map(([from]) => from);
    expect(intoLive).toEqual(["installing"]);
    expect(canMove("waiting-seal", "live")).toBe(false);
  });
});

describe("migrations digest", () => {
  it("is the same as the server's (sf-install, release.rs)", async () => {
    const migrations = bundleMigrations([
      { path: "manifest.json", digest: "sha256:" + "1".repeat(64) },
      { path: "migrations/20261201090000_notes.sql", digest: "sha256:" + "0".repeat(64) },
    ]);
    expect(migrations).toEqual([
      { name: "20261201090000_notes.sql", digest: "sha256:" + "0".repeat(64) },
    ]);
    expect(await migrationsDigest(migrations)).toBe(
      "sha256:93104ee8f20da9ebf5338860ad2ff1780c76f87acd1fc436520f87d08a1e9a20",
    );
  });
});
