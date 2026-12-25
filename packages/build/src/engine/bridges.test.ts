import { resolveBridge } from "@stackforge/contracts/manifest";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { convertSchemas, schemaEntries, type FoundDefinition } from "./definitions.ts";
import { buildManifest } from "./manifest.ts";

const define = (
  kind: string,
  name: string,
  options: Record<string, unknown>,
  schemas: Record<string, unknown> = {},
): FoundDefinition => ({
  kind,
  name,
  options,
  schemas,
  file: "x.ts",
  exportName: "x",
  value: {},
  module: kind === "event" || kind === "bridge_handler" ? "m" : "app",
});

/** The manifest of an app that declares these. */
async function manifestOf(id: string, ...declared: FoundDefinition[]) {
  const permissions = {
    "bridges.consume": { level: "sensitive", why: "Follow the issues." },
    "bridges.unattended": { level: "sensitive", why: "File issues alone." },
  };
  const definitions = [...declared, define("app", id, { id, modules: ["m"], permissions })];
  const { entries, refs } = schemaEntries(definitions);
  const { schemas } = convertSchemas(entries, z.toJSONSchema as never);
  const built = await buildManifest({
    staticPart: undefined,
    definitions,
    schemas,
    refs,
    version: "1.0.0",
  });
  expect(built.diagnostics).toEqual([]);
  return built.manifest!;
}

describe("the bridges of a manifest", () => {
  it("an event published by one app is the one another consumes", async () => {
    const payload = z.object({ issue: z.string().describe("Its key.") });
    const own = z.object({ issue: z.string() });
    const tasks = await manifestOf(
      "acme.tasks",
      define("event", "issue.closed", {}, { payload }),
      define("bridge", "bridge", {
        major: 2,
        provides: { issueClosed: { event: "issue.closed", version: "2.1.0" } },
      }),
    );
    const from = { app: "acme.tasks", major: 2 };
    const notes = await manifestOf(
      "acme.notes",
      define("consume", "issue-closed", { ...from, event: "issueClosed" }, { payload: own }),
      define(
        "consume",
        "file",
        { ...from, operation: "file", unattended: true },
        { input: own, output: own },
      ),
      define("bridge_handler", "on-closed", { on: "issue-closed" }),
    );
    const { consumes, handlers } = notes.bridges;
    expect(consumes["issue-closed"]).toMatchObject({ operation: "issue-closed", event: true });
    expect(resolveBridge(consumes["issue-closed"]!, tasks.bridges.provides)).toMatchObject({
      ok: true,
    });
    expect(consumes["file"]).toMatchObject({ operation: "file", unattended: true });
    expect(handlers).toEqual({ "on-closed": { module: "m", on: "issue-closed" } });
  });
});
