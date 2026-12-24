/**
 * The instances of an Organization in workerd: the one it had before it could have several opens
 * its secrets and its backups as before, and another keeps its own apart.
 *
 * `organization-before-instances.json` is the backup bucket of an Organization `moreau` made by
 * the code of before (5af130d): an app with a secret and two rows, then one backup. Never made
 * again: it stands for the Organizations of then.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const before = JSON.parse(
  readFileSync(
    new URL("../test/fixtures/organization-before-instances.json", import.meta.url),
    "utf8",
  ),
) as { backup: string; person: string; bucket: Record<string, string> };

const hello = join(root, "examples/hello");
const LYON = "inst_01KD9ZJ7Q8F3V5W2X4Y6Z8A0BC";
let worker: Workerd;

beforeAll(async () => {
  const files = [
    join(hello, "app.ts"),
    ...readdirSync(join(hello, "modules"), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.includes("/ui/"))
      .map((f) => join(hello, "modules", f)),
  ];
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
      SF_BACKUP_BUCKET: "BackupBucket",
    },
    text: {
      APP: await bundle({ "sf-entry": entryOf(files) }),
      SF_BACKUP_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
    },
    loaders: ["LOADER"],
  });
  for (const [key, bytes] of Object.entries(before.bucket))
    await worker.fetch(`/__test/bucket?key=${key}`, { method: "PUT", body: bytes });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const post = async (path: string, body: unknown) =>
  (await (await worker.fetch(path, { method: "POST", body: JSON.stringify(body) })).json()) as {
    result?: unknown;
  } & Record<string, unknown>;
const org = async (storage: string, method: string, ...args: unknown[]) =>
  (await post(`/__test/org?org=${storage}`, { method, args })).result;
const bucketKeys = async (prefix: string) =>
  (await (await worker.fetch(`/__test/bucket?list=${prefix}`)).json()) as string[];
const names = async (storage: string) => {
  const { result } = await post(`/__test/app-host?host=${storage}/local.hello`, {
    method: "call",
    args: [
      {
        op: "database.query",
        resource: "main",
        args: { sql: "SELECT name FROM greetings", params: [] },
        ctx: { request_id: "req_test" },
      },
    ],
  });
  return (result as { result: { rows: unknown[][] } }).result.rows.map(([name]) => name);
};

const helloBundle = (app = "local.hello") =>
  sealedBundle({
    org: "moreau",
    app,
    version: "1.0.0",
    migrations: [
      [
        "20261217000000_greetings.sql",
        readFileSync(join(hello, "migrations/20261217000000_greetings.sql"), "utf8"),
      ],
    ],
    resources: { database: {}, secrets: { NOTES_KEY: { why: "Reads the notes service." } } },
  });

describe("the instances of an Organization", () => {
  it("opens what an Organization kept before it could have several", async () => {
    await org("moreau", "configureOrganization", { handle: "moreau", root: trustRoot("moreau") });
    expect(await org("moreau", "listBackups")).toEqual([before.backup]);
    expect(await org("moreau", "restoreBackup", before.backup, { withoutBackup: true })).toEqual({
      ok: true,
      apps: 1,
      before: null,
    });
    expect(await org("moreau", "secretValue", "local.hello", "NOTES_KEY", null)).toBe(
      "k-of-before",
    );
    expect(await names("moreau")).toEqual(["Ada", "Ada"]);
    expect(await org("moreau", "people")).toMatchObject([
      { id: before.person, email: "lea@moreau.test" },
    ]);
    // It goes on being named, sealed and kept under the Organization's name.
    const { key } = (await org("moreau", "backup")) as { key: string };
    expect(key).toMatch(/^moreau\/.*\.sfb$/);
  });

  it("keeps another instance apart, and takes the Organization's sealed versions", async () => {
    await org(LYON, "configureOrganization", {
      handle: "moreau",
      address: "moreau--lyon",
      storage: LYON,
      instance: LYON,
      root: trustRoot("moreau"),
    });
    expect(await org(LYON, "instance")).toBe(LYON);
    // Nothing of the main one is here, not even its backups.
    expect(await org(LYON, "people")).toEqual([]);
    expect(await org(LYON, "restoreBackup", before.backup)).toEqual({
      ok: false,
      reason: "unknown_backup",
    });
    const { files } = await helloBundle();
    expect(await post(`/__test/install?org=${LYON}`, { files, update: { seq: 1 } })).toMatchObject({
      ok: true,
      outcome: "live",
    });
    expect(await names(LYON)).toEqual([]);
    await org(LYON, "setSecret", "local.hello", "", "NOTES_KEY", "k-of-lyon", "per_x");
    expect(await org(LYON, "secretValue", "local.hello", "NOTES_KEY", null)).toBe("k-of-lyon");

    const main = await bucketKeys("moreau");
    const { key } = (await org(LYON, "backup")) as { key: string };
    expect(key.startsWith(`${LYON}/`)).toBe(true);
    expect(await bucketKeys("moreau")).toEqual(main);
    // Erased, it takes nothing of the main one along.
    await org(LYON, "destroy");
    expect(await bucketKeys("inst_")).toEqual([]);
    expect(await bucketKeys("moreau")).toEqual(main);
    expect(await names("moreau")).toEqual(["Ada", "Ada"]);
  });

  it("refuses an app whose address would not fit in a label", async () => {
    const long = "o".repeat(39);
    await org(long, "configureOrganization", {
      handle: "moreau",
      address: long,
      storage: long,
      root: trustRoot("moreau"),
    });
    const { files } = await helloBundle(`local.${"a".repeat(24)}`);
    expect(await post(`/__test/install?org=${long}`, { files, update: { seq: 1 } })).toMatchObject({
      ok: false,
      code: "SF7009",
      message: expect.stringContaining("63 characters"),
    });
  });
});
