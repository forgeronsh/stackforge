/** The tables of an app on Forgeron Cloud's hosts, in workerd: relations, and callers in conflict. */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const APP = `
import { action, app, exporter, importer, many, one, query, readSheet, table, writeSheet, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const crm = app({ id: "local.crm", name: "CRM", modules: ["deals"], permissions: { "jobs.background": {}, "guests.sign-in": { level: "sensitive", why: "Orders." } }, guests: { signUp: "invited", keep: "12 months" } });

const Company = z.object({ id: z.string(), name: z.string(), last: z.int() });
export const companies = table("companies", { row: Company, relations: { deals: many("deals", { by: "companyId" }) } });
export const deals = table("deals", {
  row: z.object({ id: z.string(), companyId: z.string(), number: z.int(), hot: z.boolean() }),
  unique: [["companyId", "number"]],
  relations: { company: one("companies", { by: "companyId" }) },
  history: true,
});
export const change = action(
  { name: "deals.change", description: "Changes a deal.", access: "write", input: z.object({ hot: z.boolean(), to: z.int().optional() }), output: z.any() },
  async ({ hot, to }, { deals }) => {
    const { id } = (await deals.list({ where: { number: 1 } }))[0];
    if (to === undefined) await deals.patch(id, { hot });
    else await deals.revert(id, { to });
    return deals.history(id);
  },
);

export const load = importer(
  { name: "companies.import", description: "Imports companies.", access: "write", into: "companies",
    row: z.object({ name: z.string().min(1), last: z.int() }), match: ["name"] },
  ({ name, last }, { companies }, { existing }) =>
    existing ? companies.patch(existing.id, { last }) : companies.insert({ id: "i-" + name, name, last }),
);
export const unload = exporter(
  { name: "companies.export", description: "Exports companies.", access: "read", from: "companies", filter: ["last"], columns: { Name: "name", Last: "last" } },
);
export const sheet = action(
  { name: "deals.sheet", description: "Puts an Excel file, or reads one.", access: "write", input: z.object({ key: z.string(), rows: z.int().optional() }), output: z.any() },
  async ({ key, rows }, { files }) => {
    const body = function* () { for (let n = 0; n < rows; n += 1) yield ["S" + n, n === 7 ? "x" : n, new Date(0)]; };
    if (rows !== undefined) return files.put(key, writeSheet({ name: "Companies", columns: ["Name", "Last", "Day"], rows: body() }));
    const seen = [];
    for await (const row of readSheet(await files.stream(key))) seen.push(row);
    return { count: seen.length, last: seen.at(-1) };
  },
);
export const add = action(
  { name: "deals.addCompany", description: "Adds a company.", access: "write", input: z.object({ id: z.string() }) },
  ({ id }, { companies }) => companies.insert({ id, name: "Café " + id, last: 0 }).then(() => undefined),
);
export const open = action(
  { name: "deals.open", description: "Opens the next deal.", access: "write", input: z.object({ companyId: z.string() }), output: z.int() },
  async ({ companyId }, { companies, deals, ids }) => {
    const { last } = await companies.get(companyId);
    await companies.patch(companyId, { last: last + 1 });
    await deals.insert({ id: ids.next("d"), companyId, number: last + 1, hot: last % 2 === 0 });
    return (await deals.get((await deals.list({ where: { companyId, number: last + 1 } }))[0].id, { with: { company: true } })).company.last;
  },
);
export const number = action(
  { name: "deals.number", description: "The next number.", access: "write", input: z.object({ fail: z.boolean() }), output: z.int() },
  async ({ fail }, { sequences }) => {
    const n = await sequences.next("invoice", { per: 2027 });
    if (fail) throw new Error("no");
    return n;
  },
);
export const lose = action(
  { name: "deals.dropCompany", description: "Deletes a company.", access: "write", input: z.object({ id: z.string() }) },
  ({ id }, { companies }) => companies.delete(id),
);
export const orphan = action(
  { name: "deals.orphan", description: "Points nowhere.", access: "write", input: z.object({}) },
  (_i, { deals }) => deals.insert({ id: "x", companyId: "nobody", number: 1, hot: false }).then(() => undefined),
);
export const notes = table("notes", { row: z.object({ id: z.string() }), trash: { days: 30 } });
export const places = table("places", { row: z.object({ id: z.string() }), customFields: true });
export const place = action(
  { name: "deals.place", description: "Adds a field and a place.", access: "write", input: z.object({ region: z.string() }), output: z.string() },
  async ({ region }, { places, ids }) => {
    const found = (await places.fields.list()).find((f) => f.label === "Region");
    const { id } = found ?? (await places.fields.define({ label: "Region", type: "choice", options: ["North", "1"], fast: true }));
    await places.insert({ id: ids.next("p"), custom: { [id]: region } });
    return id;
  },
);
export const placed = query(
  { name: "deals.places", description: "Places.", access: "read", input: z.object({ filter: places.filter(["custom"]) }), output: places.pageOf() },
  ({ filter }, { places }) => places.page({ where: filter }),
);
export const planned = query(
  { name: "deals.plan", description: "How a filter runs.", access: "read", input: z.object({ field: z.string() }), output: z.any() },
  async ({ field }, { db }) =>
    db.selectFrom("sqlite_master").select("sql").where("name", "=", "_sf_field_" + field).execute(),
);
export const note = action(
  { name: "deals.dropNote", description: "Writes a note and deletes it.", access: "write", input: z.object({ id: z.string() }) },
  async ({ id }, { notes }) => { await notes.insert({ id }); await notes.delete(id); },
);
export const visits = table("visits", { row: z.object({ id: z.string(), day: z.iso.date() }), retain: { days: 30, after: "day" } });
export const visit = action(
  { name: "deals.visit", description: "Writes a visit down.", access: "write", input: z.object({ id: z.string(), day: z.iso.date() }), output: z.any() },
  async (visit, { visits }) => { await visits.insert(visit); return (await visits.list()).map((v) => v.id); },
);
export const thrown = query(
  { name: "deals.trash", description: "The trash.", access: "read", input: z.object({}), output: z.any() },
  async (_i, { notes }) => ({ live: await notes.list(), trash: await notes.list({ trash: "only" }) }),
);
export const erase = action(
  { name: "deals.erase", description: "Erases a deal.", access: "write", input: z.object({ id: z.string() }) },
  ({ id }, { deals }) => deals.erase(id),
);
export const past = query(
  { name: "deals.past", description: "The history of a deal.", access: "read", input: z.object({ id: z.string() }), output: z.int() },
  async ({ id }, { deals }) => (await deals.history(id)).length,
);
export const guest = action(
  { name: "deals.guest", description: "Invites or removes a guest.", access: "write", input: z.object({ email: z.string().optional(), remove: z.string().optional() }), output: z.any() },
  async ({ email, remove }, { guests }) => {
    if (email !== undefined) await guests.invite({ email });
    if (remove !== undefined) await guests.remove(remove);
    return guests.list();
  },
);
export const list = query(
  { name: "deals.companies", description: "Lists.", access: "read", input: z.object({}), output: z.any() },
  (_i, { companies }) =>
    companies.list({
      where: { deals: { some: { hot: true } } },
      with: { deals: { where: { number: { lte: 2 } }, orderBy: { number: "desc" }, with: { company: true } } },
    }),
);
`;

const MIGRATION = `
CREATE TABLE "companies" ("id" TEXT PRIMARY KEY NOT NULL, "name" TEXT NOT NULL, "last" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL, "createdBy" TEXT);
CREATE TABLE "deals" ("id" TEXT PRIMARY KEY NOT NULL, "companyId" TEXT NOT NULL REFERENCES "companies" ("id"),
  "number" INTEGER NOT NULL, "hot" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL, "createdBy" TEXT);
CREATE UNIQUE INDEX "deals_companyId_number_unique" ON "deals" ("companyId", "number");
CREATE TABLE "notes" ("id" TEXT PRIMARY KEY NOT NULL,
  "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL, "createdBy" TEXT,
  "deletedAt" TEXT, "deletedBy" TEXT, "deletedWith" TEXT);
CREATE TABLE "visits" ("id" TEXT PRIMARY KEY NOT NULL, "day" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL, "createdBy" TEXT);
CREATE TABLE "places" ("id" TEXT PRIMARY KEY NOT NULL, "custom" TEXT NOT NULL DEFAULT '{}',
  "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL, "createdBy" TEXT);
`;

let worker: Workerd;
const appHost = async (method: string, ...args: unknown[]) => {
  const body = JSON.stringify({ method, args });
  const reply = await worker.fetch("/__test/app-host", { method: "POST", body });
  expect(reply.status).toBe(200);
  return ((await reply.json()) as { result: unknown }).result;
};
const run = async (name: string, input: unknown) => {
  const reply = await worker.fetch(`/api/${name}`, { method: "POST", body: JSON.stringify(input) });
  const { result, error } = (await reply.json()) as { result?: any; error?: unknown };
  return { status: reply.status, body: result, error };
};

const open = (now: string) =>
  worker.fetch("/__test/open", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "crm",
      description: "an app with relations and a trash",
      now,
      app: { id: "local.crm", version: "0.1.0" },
      resources: [
        {
          kind: "database",
          name: "main",
          migrations: [MIGRATION],
          history: { deals: {} },
          retain: { visits: { days: 30, after: "day" } },
        },
        { kind: "job", name: "_sf.nightly" },
        { kind: "job", name: "companies-import" },
        { kind: "job", name: "companies-export" },
        { kind: "blob", name: "main" },
      ],
      grants: ["guests.sign-in"],
      guests: { signUp: "invited", keep: "12 months" },
      crons: [{ name: "_sf.nightly", cron: "17 3 * * *", timezone: "UTC" }],
    }),
  });

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: { APP: await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": APP }) },
    loaders: ["LOADER"],
  });
  await open("2027-01-10T06:00:00Z");
}, 60_000);
afterAll(async () => {
  await worker?.dispose();
});

describe("the tables of an app in workerd", () => {
  it("lets sixty requests at once write the same row, each after the other", async () => {
    expect((await run("deals.addCompany", { id: "busy" })).status).toBe(200);
    const answers = await Promise.all(
      Array.from({ length: 60 }, () => run("deals.open", { companyId: "busy" })),
    );
    expect(answers.filter((a) => a.status !== 200)).toEqual([]);
    expect(answers.map((a) => a.body).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 60 }, (_, i) => i + 1),
    );
  }, 30_000);

  it("loads relations and filters on them", async () => {
    await run("deals.addCompany", { id: "idle" });
    const { body } = await run("deals.companies", {});
    expect(body).toMatchObject([
      {
        id: "busy",
        name: "Café busy",
        deals: [
          { number: 2, hot: false, company: { last: 60 } },
          { number: 1, hot: true, company: { id: "busy" } },
        ],
      },
    ]);
    expect(body).toHaveLength(1);
  });

  it("checks what a row points at", async () => {
    expect((await run("deals.dropCompany", { id: "busy" })).error).toMatchObject({
      code: "CONFLICT",
    });
    expect((await run("deals.dropCompany", { id: "idle" })).status).toBe(200);
    expect((await run("deals.orphan", {})).error).toMatchObject({
      code: "INVALID_INPUT",
      message: expect.stringContaining("does not exist"),
    });
  });

  it("keeps the history, also through a backup put back", async () => {
    const created = (await run("deals.change", { hot: false })).body;
    expect(created).toMatchObject([
      { kind: "update", action: "deals.change", changes: { hot: [true, false] } },
      { kind: "insert", action: "deals.open", changes: {} },
    ]);
    const saved = await appHost("exportData");
    await run("deals.change", { hot: true });
    await appHost("importData", saved);
    await open("2027-01-10T06:00:00Z");
    const back = (await run("deals.change", { hot: false, to: created[1].id })).body;
    expect(back).toHaveLength(3);
    expect(back[0].changes).toEqual({ hot: [false, true] });
  });

  it("does not bring back with a backup what was erased since", async () => {
    await run("deals.addCompany", { id: "erased" });
    await run("deals.open", { companyId: "erased" });
    await run("deals.open", { companyId: "erased" });
    const ids = async () => {
      const { databases } = (await appHost("exportData")) as any;
      const { columns, values } = databases.main.rows.deals;
      const [id, company] = ["id", "companyId"].map((c) => columns.indexOf(c)) as [number, number];
      return values.filter((v: string[]) => v[company] === "erased").map((v: string[]) => v[id]);
    };
    const [one, two] = await ids();
    const [bob] = (await run("deals.guest", { email: "bob@example.com" })).body;
    await run("deals.guest", { email: "eve@example.com" });
    const saved = await appHost("exportData");
    const point = await appHost("restorePoint", ["main"]);

    expect((await run("deals.erase", { id: one })).status).toBe(200);
    expect((await run("deals.guest", { remove: bob.id })).status).toBe(200);
    await appHost("restore", point);
    expect(await ids()).toEqual([two]);
    for (let time = 0; time < 2; time += 1) {
      await appHost("importData", saved);
      await open("2027-01-10T06:00:00Z");
      expect(await ids()).toEqual([two]);
      expect((await run("deals.past", { id: one })).body).toBe(0);
      expect((await run("deals.past", { id: two })).body).toBe(1);
      expect((await run("deals.guest", {})).body).toMatchObject([{ email: "eve@example.com" }]);
    }
  });

  it("erases a person for the host, and a backup does not bring them back", async () => {
    await run("deals.addCompany", { id: "theirs" });
    await run("deals.open", { companyId: "theirs" });
    const held = async () => {
      const { databases } = (await appHost("exportData")) as any;
      return JSON.stringify(databases.main.rows);
    };
    const { databases } = (await appHost("exportData")) as any;
    const { columns, values } = databases.main.rows.deals;
    const person = values.at(-1)[columns.indexOf("createdBy")] as string;
    const saved = await appHost("exportData");

    const plan = (await appHost("askPerson", person, "plan")) as any;
    expect(plan).toMatchObject({ state: "report", deleted: {}, kept: {} });
    expect(plan.replaced.deals).toBe(values.length);
    expect(await held()).toContain(`"${person}"`);
    const copy = (await appHost("askPerson", person, "export")) as any;
    expect(copy).toMatchObject({ state: "copy", about: {} });
    expect(copy.mentions.deals).toHaveLength(values.length);

    expect(await appHost("askPerson", person, "erase")).toEqual(plan);
    const left = async () => {
      const { databases: now } = (await appHost("exportData")) as any;
      const { _sf_erased: _register, ...rows } = now.main.rows;
      return JSON.stringify(rows);
    };
    expect(await left()).not.toContain(`"${person}"`);
    await appHost("importData", saved);
    await open("2027-01-10T06:00:00Z");
    expect(await left()).not.toContain(`"${person}"`);
    expect(await left()).toContain('"per_former"');
    expect((await run("deals.open", { companyId: "theirs" })).status).toBe(200);
  });

  it("filters on a custom field with its index, also through a backup put back", async () => {
    const field = (await run("deals.place", { region: "North" })).body;
    await run("deals.place", { region: "1" });
    const only = async (region: string) =>
      (await run("deals.places", { filter: { custom: { [field]: region } } })).body.rows;
    const index = async () => (await run("deals.plan", { field })).body;
    expect(await only("1")).toMatchObject([{ custom: { [field]: "1" } }]);
    expect(await index()).toHaveLength(1);
    await appHost("importData", await appHost("exportData"));
    await open("2027-01-10T06:00:00Z");
    expect(await only("North")).toHaveLength(1);
    expect(await index()).toHaveLength(1);
  });

  it("imports a file and exports it, in the background", async () => {
    const over = async (name: string, id: string) => {
      for (;;) {
        const { body, error } = await run(name, { do: "status", id });
        expect(error).toBeUndefined();
        if (body.state !== "running") return body;
        await worker.fetch("/__test/wake");
      }
    };
    const rows = Array.from({ length: 1200 }, (_, i) => `N${i};${i === 700 ? "x" : i}`);
    const text = `Name;Last\n${rows.join("\n")}\nN1;5000`;
    const { id } = (await run("companies.import", { do: "upload", text })).body;
    expect((await run("companies.import", { do: "start", id })).body.state).toBe("running");
    expect(await over("companies.import", id)).toMatchObject({
      ...{ state: "done", total: 1201, created: 1199, updated: 1, refused: 1 },
      reasons: [{ line: 702, reason: 'last: "x" is not a number.' }],
    });
    const out = await run("companies.export", { do: "start", where: { last: { gte: 1100 } } });
    expect(await over("companies.export", out.body.id)).toMatchObject({ state: "done", rows: 101 });
  }, 60_000);

  it("imports an Excel file and exports one", async () => {
    const over = async (name: string, id: string) => {
      for (;;) {
        const { body } = await run(name, { do: "status", id });
        if (body.state !== "running") return body;
        await worker.fetch("/__test/wake");
      }
    };
    // No address to send a file to in this test: the app puts the real one in its place.
    const { id } = (await run("companies.import", { do: "upload", text: "Name" })).body;
    await run("deals.sheet", { key: `imports/${id}/source`, rows: 1100 });
    expect((await run("companies.import", { do: "read", id })).body.sheets).toEqual(["Companies"]);
    await run("companies.import", { do: "start", id });
    expect(await over("companies.import", id)).toMatchObject({
      ...{ state: "done", total: 1100, created: 1099, refused: 1 },
      reasons: [{ line: 9, reason: 'last: "x" is not a number.' }],
    });
    const { cells } = (await run("deals.sheet", { key: `imports/${id}/refused.xlsx` })).body.last;
    expect(cells.slice(0, 4)).toEqual(["S7", "x", "1970-01-01T00:00:00.000Z", 9]);

    const out = await run("companies.export", {
      ...{ do: "start", format: "xlsx", where: { last: { in: [1098, 1099] } } },
    });
    await over("companies.export", out.body.id);
    const file = await run("deals.sheet", { key: `exports/${out.body.id}/file.xlsx` });
    expect(file.body).toMatchObject({ count: 5, last: { line: 5 } });
  }, 60_000);

  it("numbers without a hole", async () => {
    const answers = await Promise.all(
      Array.from({ length: 30 }, (_, i) => run("deals.number", { fail: i % 3 === 0 })),
    );
    const given = answers.filter((a) => a.status === 200).map((a) => a.body);
    expect(given.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  }, 30_000);

  it("empties the trash at night, once the days are over", async () => {
    const trash = async () => (await run("deals.trash", {})).body;
    const wake = async () => (await worker.fetch("/__test/wake")).json();
    expect((await run("deals.dropNote", { id: "n1" })).status).toBe(200);
    expect(await trash()).toMatchObject({ live: [], trash: [{ id: "n1" }] });
    await wake();
    await open("2027-02-08T06:00:00Z");
    // The night, and what deletes the files of the imports and of the exports.
    expect(await wake()).toMatchObject({ runs: 5 });
    expect((await trash()).trash).toHaveLength(1);
    await open("2027-02-10T06:00:00Z");
    expect(await wake()).toMatchObject({ runs: 1 });
    expect((await trash()).trash).toEqual([]);
  });

  it("erases at night the rows kept long enough, as an admin set it, also after a backup", async () => {
    const at = (day: string) => open(`${day}T06:00:00Z`);
    const wake = () => worker.fetch("/__test/wake");
    await at("2027-03-01");
    expect((await run("deals.visit", { id: "v1", day: "2027-03-01" })).body).toEqual(["v1"]);
    await wake();
    expect(await appHost("retention")).toEqual([
      { table: "visits", after: "day", declared: 30, days: 30, chosen: false, waiting: 0 },
    ]);
    const saved = await appHost("exportData");
    expect(await appHost("setRetention", "deals", 9, true)).toBeNull();
    expect(await appHost("setRetention", "visits", 90, false)).toBe(0);
    // The backup knew 30 days: the 90 stay.
    await appHost("importData", saved);
    await at("2027-04-20");
    await wake();
    expect((await run("deals.visit", { id: "v2", day: "2027-04-20" })).body).toEqual(["v1", "v2"]);
    expect(await appHost("setRetention", "visits", 45, false)).toBe(1);
    expect(await appHost("retention")).toMatchObject([{ days: 90, chosen: true }]);
    expect(await appHost("setRetention", "visits", 45, true)).toBe(1);
    await at("2027-04-22");
    await wake();
    expect((await run("deals.visit", { id: "v3", day: "2027-04-22" })).body).toEqual(["v2", "v3"]);
    await appHost("importData", saved);
    await at("2027-04-22");
    expect((await run("deals.visit", { id: "v4", day: "2027-04-22" })).body).toEqual(["v4"]);
  });
});
