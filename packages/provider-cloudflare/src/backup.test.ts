/**
 * Backups of an Organization in workerd: taken sealed, restored with its people, apps and data
 * as they were (every session ended), and gone with everything else when it is deleted.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { nextBackupAt, openBackup, sealBackup } from "./backup.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const hello = join(root, "examples/hello");
const SECRET = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7 + 1)));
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
    text: { APP: await bundle({ "sf-entry": entryOf(files) }), SF_BACKUP_KEY: SECRET },
    loaders: ["LOADER"],
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const GREETINGS: [string, string] = [
  "20261217000000_greetings.sql",
  readFileSync(join(hello, "migrations/20261217000000_greetings.sql"), "utf8"),
];

const post = async (path: string, body: unknown) =>
  (await (await worker.fetch(path, { method: "POST", body: JSON.stringify(body) })).json()) as {
    result?: unknown;
  } & Record<string, unknown>;
const org = async (method: string, ...args: unknown[]) =>
  (await post("/__test/org?org=globex", { method, args })).result;
const appHost = async (method: string, ...args: unknown[]) =>
  (await post("/__test/app-host?host=globex/local.hello", { method, args })).result;

const at = (url: string, cookie?: string, init: RequestInit = {}) =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: { "x-test-url": url, ...(cookie === undefined ? {} : { cookie }) },
  });

const APP = "https://hello-globex.forgeron.test";

async function signIn(person: string): Promise<string> {
  const { token } = (await org("startSession", person, "passkey")) as { token: string };
  const handed = await at("https://globex.forgeron.test/?app=hello", `__Host-sf_org=${token}`);
  const traded = await at(handed.headers.get("location") ?? "");
  return (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

const say = (cookie: string, name: string) =>
  at(`${APP}/api/greetings.sayHello`, cookie, { method: "POST", body: JSON.stringify({ name }) });
const names = async (cookie: string) => {
  const list = await at(
    `${APP}/api/greetings.list?input=${encodeURIComponent(JSON.stringify({ limit: 100 }))}`,
    cookie,
  );
  return ((await list.json()) as { result: { name: string }[] }).result.map((g) => g.name).sort();
};

describe("backups of an Organization", () => {
  it("seals a backup for one Organization alone", async () => {
    const sealed = await sealBackup(SECRET, "globex", { hello: "world" });
    expect(await openBackup(SECRET, "globex", sealed)).toEqual({ hello: "world" });
    await expect(openBackup(SECRET, "initech", sealed)).rejects.toThrow(/operation/i);
    const changed = sealed.slice();
    changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 1;
    await expect(openBackup(SECRET, "globex", changed)).rejects.toThrow(/operation/i);
  });

  it("plans the nightly backup between 01:00 and 04:00 UTC", () => {
    const now = Date.UTC(2026, 11, 17, 12, 0);
    const next = nextBackupAt("globex", now);
    expect(next).toBeGreaterThan(now);
    expect(next - Date.UTC(2026, 11, 18, 1, 0)).toBeLessThan(3 * 3_600_000);
    expect(nextBackupAt("globex", Date.UTC(2026, 11, 17, 0, 30))).toBeLessThan(now);
  });

  it("takes, restores and deletes an Organization", async () => {
    await org("configureOrganization", { handle: "globex", root: trustRoot("globex") });
    const v1 = await sealedBundle({
      org: "globex",
      app: "local.hello",
      version: "1.0.0",
      migrations: [GREETINGS],
    });
    expect(
      await post("/__test/install?org=globex", { files: v1.files, update: { seq: 1 } }),
    ).toMatchObject({ ok: true, outcome: "live" });
    const eve = (await org("addPerson", { name: "Eve", email: "eve@globex.test" })) as string;
    await org("addToTeam", eve, "admin");
    const cookie = await signIn(eve);
    expect((await say(cookie, "Ada")).status).toBe(200);

    const { key, apps } = (await org("backup")) as { key: string; apps: number };
    expect(apps).toBe(1);
    expect(key).toMatch(/^globex\/\d{4}-\d\d-\d\dT[\d-]+Z\.sfb$/);
    expect(await org("listBackups")).toEqual([key]);
    // The bucket holds ciphertext: neither a name nor an address shows.
    const raw = atob((await (await worker.fetch(`/__test/bucket?key=${key}`)).json()) as string);
    expect(raw.startsWith("sfb1")).toBe(true);
    expect(raw).not.toContain("eve@globex.test");

    // What the console lists: the backup with its size, its apps and files, and the app's detail.
    const hosting = (await org("hosting")) as {
      server: number;
      apps: { app: string; slug: string; database: number | null; paths: string[] }[];
      backups: {
        key: string;
        at: number;
        bytes: number | null;
        apps: string[] | null;
        files: number | null;
      }[];
      history: { app: string; action: string; version: string; first: boolean }[];
    };
    expect(hosting.backups).toHaveLength(1);
    expect(hosting.backups[0]).toMatchObject({ key, apps: ["local.hello"], files: 0 });
    // Its size is the sealed bytes in the bucket.
    expect(hosting.backups[0]?.bytes).toBe(raw.length);
    expect(hosting.backups[0]?.at).toBeGreaterThan(Date.now() - 60_000);
    expect(hosting.server).toBeGreaterThan(0);
    expect(hosting.apps).toEqual([
      expect.objectContaining({ app: "local.hello", slug: "hello", paths: [] }),
    ]);
    expect(hosting.apps[0]?.database).toBeGreaterThan(0);
    expect(hosting.history).toEqual([
      { app: "local.hello", at: expect.any(String), action: "live", version: "1.0.0", first: true },
    ]);
    const detail = (await org("appFacts", "hello")) as {
      live: { version: string; outline: { actions: unknown[] } | null };
      versions: { version: string; live: boolean }[];
      sizes: { database: number } | null;
    };
    expect(detail.live?.version).toBe("1.0.0");
    // The test bundle's manifest declares no action: the outline is kept, and empty.
    expect(detail.live?.outline).toMatchObject({ actions: [], pages: [], views: [] });
    expect(detail.versions).toEqual([expect.objectContaining({ version: "1.0.0", live: true })]);
    expect(detail.sizes?.database).toBeGreaterThan(0);
    expect(await org("appFacts", "nothing")).toBeNull();

    // After the backup: another greeting, another person, a new team.
    expect((await say(cookie, "Bob")).status).toBe(200);
    await org("addPerson", { name: "Zed", email: "zed@globex.test" });
    await org("putTeam", "sales", "Sales");

    // The Organization as it was just before is kept too.
    const restored = (await org("restoreBackup", key)) as { before: string };
    expect(restored).toEqual({ ok: true, apps: 1, before: expect.any(String) });
    expect(await org("listBackups")).toEqual([key, restored.before]);
    // Every session ended: the app's cookie no longer lets anyone in.
    expect((await say(cookie, "Cy")).status).toBe(401);
    const again = await signIn(eve);
    expect(await names(again)).toEqual(["Ada"]);
    const people = (await org("people")) as { email: string }[];
    expect(people.map((p) => p.email)).toEqual(["eve@globex.test"]);
    const teams = (await org("teams")) as { id: string }[];
    expect(teams.map((t) => t.id)).not.toContain("sales");
    // A backup of another Organization does not open here.
    expect(await org("restoreBackup", "initech/x.sfb")).toEqual({
      ok: false,
      reason: "unknown_backup",
    });

    // The wrong day: what the restore undid comes back from the backup it took.
    expect(await org("restoreBackup", restored.before, { withoutBackup: true })).toEqual({
      ok: true,
      apps: 1,
      before: null,
    });
    expect(await names(await signIn(eve))).toEqual(["Ada", "Bob"]);
    expect((await org("people")) as unknown[]).toHaveLength(2);

    await org("destroy");
    expect(await org("people")).toEqual([]);
    expect(((await org("teams")) as { id: string }[]).map((t) => t.id).sort()).toEqual([
      "admin",
      "developer",
    ]);
    expect(await (await worker.fetch(`/__test/bucket?key=${key}`)).json()).toBeNull();
    const metaKey = `${key.replace("globex/", "globex.meta/")}.json`;
    expect(await (await worker.fetch(`/__test/bucket?key=${metaKey}`)).json()).toBeNull();
    const left = (await appHost("exportData")) as { host: { rows: Record<string, unknown> } };
    expect(
      Object.values(left.host.rows).every((t) => (t as { values: [] }).values.length === 0),
    ).toBe(true);
    expect((await at(`${APP}/`)).status).toBe(404);
  });
});
