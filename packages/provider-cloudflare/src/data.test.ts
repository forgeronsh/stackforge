/** The tables of an app on Forgeron Cloud's hosts, in workerd: relations, and callers in conflict. */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const APP = `
import { action, app, many, one, query, table, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const crm = app({ id: "local.crm", name: "CRM", modules: ["deals"], permissions: {} });

const Company = z.object({ id: z.string(), name: z.string(), last: z.int() });
export const companies = table("companies", { row: Company, relations: { deals: many("deals", { by: "companyId" }) } });
export const deals = table("deals", {
  row: z.object({ id: z.string(), companyId: z.string(), number: z.int(), hot: z.boolean() }),
  unique: [["companyId", "number"]],
  relations: { company: one("companies", { by: "companyId" }) },
});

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
export const lose = action(
  { name: "deals.dropCompany", description: "Deletes a company.", access: "write", input: z.object({ id: z.string() }) },
  ({ id }, { companies }) => companies.delete(id),
);
export const orphan = action(
  { name: "deals.orphan", description: "Points nowhere.", access: "write", input: z.object({}) },
  (_i, { deals }) => deals.insert({ id: "x", companyId: "nobody", number: 1, hot: false }).then(() => undefined),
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
`;

let worker: Workerd;
const run = async (name: string, input: unknown) => {
  const reply = await worker.fetch(`/api/${name}`, { method: "POST", body: JSON.stringify(input) });
  const { result, error } = (await reply.json()) as { result?: any; error?: unknown };
  return { status: reply.status, body: result, error };
};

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
  await worker.fetch("/__test/open", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "crm",
      description: "an app with relations",
      now: "2027-01-10T06:00:00Z",
      app: { id: "local.crm", version: "0.1.0" },
      resources: [{ kind: "database", name: "main", migrations: [MIGRATION] }],
    }),
  });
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
});
