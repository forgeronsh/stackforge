import { describe, expect, it } from "vitest";

import { jsonCases } from "../testing.ts";
import {
  ManifestSchema,
  ManifestShapeSchema,
  PERMISSIONS,
  bridgeOperationHash,
  permissionLevel,
  resolveBridge,
  staleBridgeHashes,
  type Manifest,
} from "./index.ts";

const valid = jsonCases("manifest/valid");

describe("manifest", () => {
  it("has the reference manifests", () => {
    expect(valid.map(([name]) => name)).toEqual([
      "crm",
      "guests",
      "invoices",
      "notes",
      "public",
      "routes",
      "settings",
      "views",
    ]);
  });

  it.each(valid)("accepts %s", async (_, value) => {
    const result = ManifestSchema.safeParse(value);
    expect(result.error?.issues ?? []).toEqual([]);
    expect(await staleBridgeHashes(ManifestShapeSchema.parse(value))).toEqual([]);
  });

  it.each(jsonCases("manifest/invalid"))("refuses the shape of %s", (_, value) => {
    expect(ManifestShapeSchema.safeParse(value).success).toBe(false);
  });

  const expected: Record<string, string> = {
    "bridge-handler-of-an-operation": '"crm" is not an event of bridges.consumes',
    "bridge-with-action-and-event": "an action or an event: one of the two",
    "duplicate-page-path": 'already used by "pipeline"',
    "duplicate-route-path": 'route "note.a" answer the same addresses',
    "email-channel-without-permission": 'needs the permission "email.send"',
    "mail-address-twice": 'Two triggers receive the mails of "support"',
    "mail-without-permission": 'needs the permission "email.receive"',
    "mcp-without-permission": '"mcp.expose"',
    "embed-for-members": '"embed" goes with an "audience"',
    "guests-target-missing": '"guests.sign-in" lists what the app opens',
    "guests-without-permission": 'needs the permission "guests.sign-in"',
    "network-without-targets": "needs targets",
    "outside-read-without-columns": '"read" and "columns" go together',
    "public-target-missing": "lists what the app opens, no more and no less",
    "public-without-permission": 'needs the permission "public.expose"',
    "public-without-rate-limit": 'give it a "rateLimit"',
    "reserved-page-path": "reserved path",
    "reserved-route-path": "reserved path",
    "route-hides-page": 'hides the page "detail"',
    "sensitive-without-why": "say why",
    "setting-and-flag-of-one-name": "is both a setting and a flag",
    "setting-was-still-used": "is still the name of another setting or flag",
    "unattended-event": "An event is not called",
    "unattended-without-permission": 'needs the permission "bridges.unattended"',
    "unknown-access-level": 'Access level "exporter"',
    "unknown-permission": 'Unknown permission "files.everything"',
    "unknown-schema-ref": 'Schema "DealView"',
    "unknown-view-access": 'Access level "nope"',
    "wrong-level": '"email.send" is sensitive, not standard',
  };

  it("covers every case of invalid-rules", () => {
    expect(jsonCases("manifest/invalid-rules").map(([name]) => name)).toEqual(
      Object.keys(expected).sort(),
    );
  });

  it.each(jsonCases("manifest/invalid-rules"))("refuses %s by its rules", (name, value) => {
    expect(ManifestShapeSchema.safeParse(value).success).toBe(true);
    const result = ManifestSchema.safeParse(value);
    expect(result.success).toBe(false);
    const messages = result.success ? [] : result.error.issues.map((i) => i.message);
    expect(messages.join("\n")).toContain(expected[name]);
  });

  it("detects a bridge whose schemas changed without a new hash", async () => {
    const crm = structuredClone(valid.find(([n]) => n === "crm")?.[1]) as Manifest;
    const deal = crm.schemas.Deal as { properties: Record<string, unknown> };
    deal.properties.currency = { type: "string" };
    expect(await staleBridgeHashes(crm)).toEqual(["deal-get", "deal-moved"]);
  });

  it("stops an app that calls by itself once the provider closes that", () => {
    const consumed = (valid.find(([n]) => n === "invoices")![1] as Manifest).bridges.consumes.crm!;
    const provides = structuredClone(
      (valid.find(([n]) => n === "crm")![1] as Manifest).bridges.provides,
    );
    // The fixtures were built from two copies of the contract that differ.
    consumed.hash = provides["deal-get"]!.hash;
    expect(resolveBridge(consumed, provides)).toEqual({ ok: true, action: "deal.get" });
    delete provides["deal-get"]!.unattended;
    expect(resolveBridge(consumed, provides)).toMatchObject({
      ok: false,
      kind: "precondition_failed",
    });
  });

  it("keeps a bridge hash when only a description changes", async () => {
    const input = { type: "object", properties: { id: { type: "string" } } };
    expect(await bridgeOperationHash(input, undefined, 1)).toBe(
      await bridgeOperationHash(
        { properties: { id: { type: "string" } }, type: "object" },
        null,
        1,
      ),
    );
    expect(await bridgeOperationHash(input, undefined, 2)).not.toBe(
      await bridgeOperationHash(input, undefined, 1),
    );
  });
});

describe("permissions", () => {
  it("gives every catalog entry a level", () => {
    for (const id of Object.keys(PERMISSIONS)) expect(permissionLevel(id)).toBeDefined();
  });

  it("puts every system.* permission at the system level", () => {
    for (const id of Object.keys(PERMISSIONS).filter((p) => p.startsWith("system."))) {
      expect(permissionLevel(id)).toBe("system");
    }
  });

  it("treats Forgeron features as a Clearance", () => {
    expect(permissionLevel("feature.ai-early-agents")).toBe("system");
    expect(permissionLevel("feature.")).toBeUndefined();
    expect(permissionLevel("files.everything")).toBeUndefined();
  });
});
