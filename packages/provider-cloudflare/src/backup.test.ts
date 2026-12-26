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

const bucketKeys = async (prefix: string) =>
  (await (await worker.fetch(`/__test/bucket?list=${prefix}`)).json()) as string[];

interface Rows {
  result: { rows: unknown[][] };
}
const sql = (text: string) =>
  appHost("call", {
    op: "database.query",
    resource: "main",
    args: { sql: text, params: [] },
    ctx: { request_id: "req_test" },
  }) as Promise<Rows>;

/** How many greetings answer a search, on the index the host keeps beside the app's tables. */
const found = async (text: string) => {
  const reply = (await appHost("call", {
    op: "database.search",
    resource: "main",
    args: { table: "greetings", fields: { name: 1 }, text },
    ctx: { request_id: "req_test" },
  })) as { result: { hits: unknown[] } };
  return reply.result.hits.length;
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
    expect(await found("ada")).toBe(1);

    await org("notify", "local.hello", {
      person: eve,
      title: "Hi",
      body: null,
      link: null,
      tag: null,
    });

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
    // Its size is the sealed bytes in the bucket, its pieces included, which show nothing either.
    let size = raw.length;
    for (const part of await bucketKeys("globex.parts/")) {
      const piece = atob(
        (await (await worker.fetch(`/__test/bucket?key=${part}`)).json()) as string,
      );
      expect(piece.startsWith("sfb1")).toBe(true);
      expect(piece).not.toContain("Ada");
      size += piece.length;
    }
    expect(size).toBeGreaterThan(raw.length);
    expect(hosting.backups[0]?.bytes).toBe(size);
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
    expect(await found("bob")).toBe(1);
    await org("addPerson", { name: "Zed", email: "zed@globex.test" });
    await org("putTeam", "sales", "Sales");

    // Its safeguards and its id are of today, whatever a backup says.
    await org("setIsolation", { on: true, allow: ["feature.voice"] });
    const instance = await org("instance");

    // The Organization as it was just before is kept too.
    const restored = (await org("restoreBackup", key)) as { before: string };
    expect(restored).toEqual({ ok: true, apps: 1, before: expect.any(String) });
    expect(await org("listBackups")).toEqual([key, restored.before]);
    expect(await org("isolation")).toEqual({ on: true, allow: ["feature.voice"] });
    expect(await org("instance")).toBe(instance);
    // Every session ended: the app's cookie no longer lets anyone in.
    expect((await say(cookie, "Cy")).status).toBe(401);
    const again = await signIn(eve);
    expect(await names(again)).toEqual(["Ada"]);
    // The search index is not in the backup: it is made again from the rows put back.
    expect([await found("ada"), await found("bob")]).toEqual([1, 0]);
    expect(await org("inboxOf", eve, null)).toMatchObject({
      unread: 1,
      entries: [{ title: "Hi" }],
    });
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
    expect(await bucketKeys("globex.parts/")).toEqual([]);
    const left = (await appHost("exportData")) as { host: { rows: Record<string, unknown> } };
    expect(
      Object.values(left.host.rows).every((t) => (t as { values: [] }).values.length === 0),
    ).toBe(true);
    expect((await at(`${APP}/`)).status).toBe(404);
  });

  it("backs up and restores an app too big for one call, or leaves it as it is", async () => {
    await org("configureOrganization", { handle: "globex", root: trustRoot("globex") });
    // Rows that reference rows after them, and a table without a rowid.
    const tree = `CREATE TABLE node (id TEXT PRIMARY KEY NOT NULL, parent TEXT REFERENCES node (id));
      CREATE TABLE code (id TEXT PRIMARY KEY NOT NULL, bytes BLOB) WITHOUT ROWID;`;
    const v1 = await sealedBundle({
      org: "globex",
      app: "local.hello",
      version: "1.0.0",
      migrations: [GREETINGS, ["20261218000000_tree.sql", tree]],
    });
    expect(
      await post("/__test/install?org=globex", { files: v1.files, update: { seq: 1 } }),
    ).toMatchObject({ ok: true, outcome: "live" });
    // 40 MB, more than one call between two Durable Objects carries.
    await sql(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000)
      INSERT INTO greetings SELECT 'g' || i, 'n' || i, hex(randomblob(5000)), 'a', 'b', 'c', NULL
      FROM n`);
    await sql("INSERT INTO node VALUES ('a', NULL), ('b', 'a'), ('c', 'b')");
    await sql("UPDATE node SET parent = 'c' WHERE id = 'a'");
    await sql("INSERT INTO code VALUES ('x', x'00ff'), ('y', NULL)");
    const facts = async () =>
      (
        await sql(`SELECT (SELECT count(*) || ' ' || sum(length(message)) || ' ' ||
          sum(unicode(message) * rowid) FROM greetings), (SELECT group_concat(id || '>' || parent) FROM node),
          (SELECT group_concat(id || hex(bytes)) FROM code)`)
      ).result.rows;
    const before = await facts();
    expect(before[0]?.slice(1)).toEqual(["a>c,b>a,c>b", "x00FF,y"]);

    // A write while the backup is read waits for its end; the app goes on reading.
    const [taken] = await Promise.all([
      org("backup") as Promise<{ key: string }>,
      ...Array.from({ length: 20 }, (_, i) =>
        sql(`INSERT INTO greetings VALUES ('late${i}', 'x', 'x', 'a', 'b', 'c', NULL)`),
      ),
    ]);
    const parts = await bucketKeys("globex.parts/");
    expect(parts.length).toBeGreaterThan(8);
    await sql("DELETE FROM greetings");
    await sql("DELETE FROM code");

    expect(await org("restoreBackup", taken.key, { withoutBackup: true })).toMatchObject({
      ok: true,
      apps: 1,
    });
    await sql("DELETE FROM greetings WHERE id LIKE 'late%'");
    expect(await facts()).toEqual(before);

    // A piece is lost: the restore says so, and nothing changed.
    await sql("DELETE FROM greetings WHERE id <> 'g1'");
    const now = await facts();
    await worker.fetch(`/__test/bucket?key=${parts.at(-2)}`, { method: "DELETE" });
    expect(await org("restoreBackup", taken.key, { withoutBackup: true })).toEqual({
      ok: false,
      reason: "damaged_backup",
    });
    expect(await facts()).toEqual(now);

    // Deleted while a backup is under way: that backup leaves nothing behind.
    await worker.fetch("/__test/bucket?slow=400");
    const late = org("backup");
    await new Promise((resolve) => setTimeout(resolve, 200));
    await org("destroy");
    await late;
    for (const kept of ["/", ".parts/", ".meta/", ".files-refs/"])
      expect(await bucketKeys(`globex${kept}`)).toEqual([]);
  }, 30_000);

  it("removes an app, puts it back, and never brings back one that was erased", async () => {
    await org("configureOrganization", { handle: "globex", root: trustRoot("globex") });
    const v1 = await sealedBundle({
      org: "globex",
      app: "local.hello",
      version: "1.0.0",
      migrations: [GREETINGS],
    });
    const install = () =>
      post("/__test/install?org=globex", { files: v1.files, update: { seq: 1 } });
    expect(await install()).toMatchObject({ ok: true });
    const eve = (await org("addPerson", { name: "Eve", email: "eve@globex.test" })) as string;
    await org("addToTeam", eve, "admin");
    const cookie = await signIn(eve);
    expect((await say(cookie, "Ada")).status).toBe(200);
    const { key } = (await org("backup")) as { key: string };

    // Its own mail server leaves with it, and comes back with it.
    const sender = { host: "smtp.globex.test", port: 465, email: "app@globex.test", user: "app" };
    await org("setMailSender", "hello", { ...sender, password: "not-a-secret" }, "acc");

    // Removed: its address closes, nothing of it runs, and its place is kept.
    const day = 86_400_000;
    const removed = (await org("removeApp", "local.hello", { days: 30, force: false }, "acc")) as {
      removed: { slug: string; at: string; until: string };
    };
    expect(removed.removed.slug).toBe("hello");
    const wait = Date.parse(removed.removed.until) - Date.parse(removed.removed.at);
    expect(wait).toBe(30 * day);
    expect((await at(`${APP}/`, cookie)).status).toBe(404);
    expect(await appHost("pauseFacts")).toMatchObject({ paused: true });
    expect(((await org("hosting")) as { apps: unknown[] }).apps).toEqual([]);
    expect(await install()).toMatchObject({ ok: false, code: "SF7009" });

    // A restore leaves it removed, with the data it had when it was.
    expect(await org("restoreBackup", key, { withoutBackup: true })).toMatchObject({
      ok: true,
      apps: 0,
    });
    expect((await at(`${APP}/`)).status).toBe(404);
    expect(await appHost("pauseFacts")).toMatchObject({ paused: true });

    // Put back, it goes on where it was.
    expect(await org("putBackApp", "local.hello", "acc")).toMatchObject({ removed: null });
    expect(await org("mailSender", "hello")).toEqual(sender);
    expect(await names(await signIn(eve))).toEqual(["Ada"]);
    expect(await org("putBackApp", "local.hello", "acc")).toBeNull();

    // Erased at once: the backup taken before still holds it, and its restore leaves it out.
    expect(await org("removeApp", "local.hello", { days: 0, force: false }, "acc")).toMatchObject({
      removed: null,
    });
    expect(await org("removedApps")).toEqual([]);
    expect(await bucketKeys("globex.erased/")).toHaveLength(1);
    expect(await org("restoreBackup", key, { withoutBackup: true })).toMatchObject({
      ok: true,
      apps: 0,
    });
    expect((await at(`${APP}/`)).status).toBe(404);
    const left = (await appHost("exportData")) as {
      host: { rows: Record<string, { values: unknown[] }> };
    };
    expect(Object.values(left.host.rows).every((t) => t.values.length === 0)).toBe(true);

    // Installed again it starts empty, and backups made from then on hold it.
    expect(await install()).toMatchObject({ ok: true });
    expect(await names(await signIn(eve))).toEqual([]);
    expect(await org("mailSender", "hello")).toBeNull();
    const { key: later } = (await org("backup")) as { key: string };
    expect(await org("restoreBackup", later, { withoutBackup: true })).toMatchObject({ apps: 1 });

    // Each night, those whose time is over go.
    await org("removeApp", "local.hello", { days: 1e-9, force: false }, "acc");
    expect(await org("removedApps")).toHaveLength(1);
    await org("removeApp", "local.hello", { days: 90, force: false }, "acc");
    await org("night");
    expect(await org("removedApps")).toHaveLength(1);
    await org("removeApp", "local.hello", { days: 1e-9, force: false }, "acc");
    await org("night");
    expect(await org("removedApps")).toEqual([]);
    expect(await install()).toMatchObject({ ok: true });

    // The register goes with the Organization, and so does an app that waited.
    await org("removeApp", "local.hello", { days: 30, force: false }, "acc");
    await org("destroy");
    expect(await bucketKeys("globex.erased/")).toEqual([]);
    expect(await org("removedApps")).toEqual([]);
  }, 60_000);

  it("erases a person from the apps and the Organization, and no backup brings them back", async () => {
    await org("configureOrganization", { handle: "globex", root: trustRoot("globex") });
    const v1 = await sealedBundle({
      org: "globex",
      app: "local.hello",
      version: "1.0.0",
      migrations: [GREETINGS],
    });
    const installed = await post("/__test/install?org=globex", {
      files: v1.files,
      update: { seq: 1 },
    });
    expect(installed).toMatchObject({ ok: true });
    const add = async (name: string) => {
      const id = (await org("addPerson", { name, email: `${name}@globex.test` })) as string;
      await org("addToTeam", id, "admin");
      return id;
    };
    const eve = await add("eve");
    const erase = (who: string, how = {}) => org("erasePerson", who, how) as Promise<any>;
    expect(await erase(eve)).toMatchObject({ refused: expect.stringContaining("only admin") });
    expect(await erase("nobody@globex.test")).toBeNull();
    const ann = await add("ann");
    expect((await say(await signIn(ann), "Hi")).status).toBe(200);
    const sent = await org("invite", "zoe@globex.test", [], ann);
    expect(sent).toMatchObject({ email: "zoe@globex.test" });
    await org("chooseMail", ann, { app: null, message: null, mail: "never" });
    await org("choosePush", ann, { app: null, message: null, push: "off" });
    const { key } = (await org("backup")) as { key: string };

    const mails = [{ app: "", message: "", mail: "never" }];
    expect(await org("exportPerson", "Ann@globex.test")).toMatchObject({
      person: {
        id: ann,
        email: "ann@globex.test",
        teams: expect.arrayContaining(["admin"]),
        mails,
        pushes: [{ app: "", message: "", push: "off" }],
        devices: [],
      },
      apps: { "local.hello": { about: {}, mentions: { greetings: [expect.any(String)] } } },
      unable: [],
    });
    const apps = { "local.hello": { deleted: {}, replaced: { greetings: 1 }, kept: {} } };
    // Nothing erases who is held, nor a row, and a backup put back does not end a hold.
    const row = async (id: string, why: string | null) =>
      (await org("setHold", { app: "hello", table: "greetings", row: id }, why, "acc")) as any;
    const { apps: found } = (await org("exportPerson", ann)) as any;
    const greeting = found["local.hello"].mentions.greetings[0] as string;
    // The audit log is kept without end, unless the owner says how long; whole while a row is held.
    // Less than no day: what was just written is old.
    const audited = async () => ((await appHost("audit")) as { op: string }[]).map((e) => e.op);
    for (const op of ["one", "two", "three"]) await appHost("note", op, null, ann);
    const whole = await audited();
    expect(whole).toEqual(["one", "two", "three"]);
    expect(await org("auditDays")).toBeNull();
    expect(await org("setAuditDays", -2, false)).toEqual({ days: null, gone: 2 });
    expect(await org("setAuditDays", -2, true)).toMatchObject({ days: -2 });
    expect(await row("none", "a dispute")).toBeNull();
    expect(await row(greeting, "a dispute")).toMatchObject({
      rows: [{ app: "local.hello", table: "greetings", row: greeting, why: "a dispute" }],
    });
    await org("night");
    expect(await audited()).toEqual(whole);
    expect(await org("setHold", { person: "ann@globex.test" }, "a claim", "acc")).toMatchObject({
      people: [{ person: ann, email: "ann@globex.test", why: "a claim" }],
    });
    expect(await erase(ann)).toMatchObject({ refused: expect.stringContaining("a claim") });
    const now = { days: 0, force: true };
    expect(await org("removeApp", "local.hello", now, "acc")).toMatchObject({
      refused: expect.stringContaining("held"),
    });
    expect(await org("restoreBackup", key, { withoutBackup: true })).toMatchObject({ ok: true });
    expect(await org("setHold", { person: ann }, null, "acc")).toMatchObject({
      people: [],
      rows: [{ row: greeting }],
    });
    expect(await org("removeApp", "local.hello", now, "acc")).toMatchObject({
      refused: expect.stringContaining("1 of its rows"),
    });
    expect(await row(greeting, null)).toEqual({ people: [], rows: [] });
    await org("night");
    expect(await audited()).toEqual(["three", "audit.cut"]);
    expect(await org("setAuditDays", null, false)).toEqual({ days: null, gone: 0 });

    const plan = { person: { id: ann }, apps, unable: [], erased: false };
    expect(await erase("ann@globex.test", { plan: true })).toMatchObject(plan);
    expect(await org("person", ann)).toMatchObject({ disabled: false });

    // While an app cannot, they are shut out, and it can be asked again.
    await org("setAppPause", "local.hello", { paused: true, message: null }, "acc");
    const unable = [{ app: "local.hello", why: "it is paused" }];
    expect(await erase(ann)).toMatchObject({ apps: {}, unable, erased: false });
    expect(await org("person", ann)).toMatchObject({ disabled: true });
    await org("setAppPause", "local.hello", { paused: false, message: null }, "acc");
    expect(await erase(ann)).toMatchObject({ apps, unable: [], erased: true });
    expect(await org("person", ann)).toBeNull();

    expect(await org("restoreBackup", key, { withoutBackup: true })).toMatchObject({ ok: true });
    expect(await org("person", ann)).toBeNull();
    expect(await org("mailChoices", ann)).toMatchObject({ choices: [] });
    expect(await org("pushChoices", ann)).toMatchObject({ choices: [] });
    const { databases } = (await appHost("exportData")) as {
      databases: { main: { rows: Record<string, unknown> } };
    };
    expect(JSON.stringify(databases.main.rows["greetings"])).toContain('"per_former"');
    expect(await names(await signIn(eve))).toEqual(["Hi"]);

    // An app that never answers does not hold the rest for ever.
    const bob = await add("bob");
    await org("setAppPause", "local.hello", { paused: true, message: null }, "acc");
    expect(await erase(bob, { force: true })).toMatchObject({ unable, erased: true });
    expect(await org("person", bob)).toBeNull();
    await org("destroy");
  }, 60_000);
});
