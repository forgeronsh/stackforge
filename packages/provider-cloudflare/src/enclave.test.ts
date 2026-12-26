/**
 * The Enclave fields of an app installed in an Organization, in workerd: nothing opens before an
 * agreement, an end counts at once, and a restore does not bring an agreement back.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const APP = `
import { action, app, sealed, table, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};
export default app({
  id: "local.pay", name: "Pay", modules: ["pay"],
  data: [{ domain: "local.payroll", mode: "write", fields: ["staff.iban"], why: "Pays the salaries." }],
});
export const staff = table("staff", {
  row: z.object({ id: z.string(), iban: sealed(z.string(), { show: "last4" }).nullable() }),
});
const text = z.object({ id: z.string(), iban: z.string() });
export const add = action(
  { name: "pay.add", description: "Adds.", access: "write", input: text, output: z.any() },
  async ({ id, iban }, { staff: rows, enclave }) => rows.insert({ id, ...(await enclave.seal(staff, { iban })) }),
);
export const open = action(
  { name: "pay.open", description: "Opens.", access: "write", input: z.object({ id: z.string() }), output: z.any() },
  ({ id }, { enclave }) => enclave.open(staff, id, ["iban"], { why: "Pays June" }),
);
`;
const TABLE = `CREATE TABLE "staff" ("id" TEXT PRIMARY KEY NOT NULL, "iban" TEXT,
  "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL, "createdBy" TEXT);`;
const DATA = {
  domain: "local.payroll",
  mode: "write",
  fields: ["staff.iban"],
  why: "Pays the salaries.",
};

let worker: Workerd;
beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
      SF_BACKUP_BUCKET: "BackupBucket",
    },
    text: {
      APP: await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": APP }),
      SF_BACKUP_KEY: btoa("k".repeat(32)),
    },
    loaders: ["LOADER"],
  });
}, 60_000);
afterAll(async () => {
  await worker?.dispose();
});

const post = async (path: string, body: unknown): Promise<any> =>
  (await worker.fetch(path, { method: "POST", body: JSON.stringify(body) })).json();
const org = async (method: string, ...args: unknown[]) =>
  (await post("/__test/org?org=globex", { method, args })).result;
const appHost = async (method: string, ...args: unknown[]) =>
  (await post("/__test/app-host?host=globex/local.pay", { method, args })).result;
const at = (url: string, cookie: string, init: RequestInit = {}) =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: { "x-test-url": url, cookie },
  });
const IBAN = "FR7630006000011234564521";

it("opens a field for who may, as long as the Organization agrees", async () => {
  await org("configureOrganization", { handle: "globex", root: trustRoot("globex") });
  const { files } = await sealedBundle({
    org: "globex",
    app: "local.pay",
    version: "1.0.0",
    migrations: [["20261225000000_staff.sql", TABLE]],
    data: [DATA],
  });
  expect(await post("/__test/install?org=globex", { files, update: { seq: 1 } })).toMatchObject({
    ok: true,
  });
  const eve = await org("addPerson", { name: "Eve", email: "eve@globex.test" });
  await org("addToTeam", eve, "admin");
  const signIn = async () => {
    const { token } = await org("startSession", eve, "passkey");
    const handed = await at("https://globex.forgeron.test/?app=pay", `__Host-sf_org=${token}`);
    const traded = await at(handed.headers.get("location") ?? "", "");
    return (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  };
  let cookie = await signIn();
  const call = async (name: string, input: object) => {
    const url = `https://pay-globex.forgeron.test/api/${name}`;
    const reply = await at(url, cookie, { method: "POST", body: JSON.stringify(input) });
    return { status: reply.status, body: (await reply.json()) as any };
  };

  const asked = { ...DATA, app: "local.pay", agreement: null };
  expect(await org("agreements")).toEqual([asked]);
  expect((await call("pay.add", { id: "ada", iban: IBAN })).status).toBe(403);

  const agree = (terms: object | null, domain = DATA.domain) =>
    org("setAgreement", "pay", domain, terms, "acct_owner");
  expect(await agree({ days: null, perDay: null }, "local.other")).toBeNull();
  expect(await agree({ days: 30, perDay: 2 })).toMatchObject([
    { agreement: { by: "acct_owner", per_day: 2, until: expect.any(String) } },
  ]);
  const { body } = await call("pay.add", { id: "ada", iban: IBAN });
  expect(body.result.iban.masked).toBe("•••• 4521");
  expect(JSON.stringify(body)).not.toContain(IBAN);
  expect((await call("pay.open", { id: "ada" })).body.result).toEqual({ iban: IBAN });
  const trail = ((await appHost("audit")) as any[]).filter((e) => e.op === "enclave.open");
  expect(trail).toHaveLength(1);
  expect(JSON.stringify(trail)).toContain("Pays June");
  expect(JSON.stringify(trail)).not.toContain(IBAN);

  // Two rows a day at most.
  expect((await call("pay.open", { id: "ada" })).status).toBe(200);
  expect((await call("pay.open", { id: "ada" })).status).toBe(429);

  // An end counts at once, and a backup taken while it was agreed does not agree again.
  await agree({ days: null, perDay: null });
  expect((await call("pay.open", { id: "ada" })).status).toBe(200);
  const { key } = await org("backup");
  expect(await agree(null)).toEqual([asked]);
  expect((await call("pay.open", { id: "ada" })).status).toBe(403);
  expect(await org("restoreBackup", key, { withoutBackup: true })).toMatchObject({ ok: true });
  cookie = await signIn();
  expect((await call("pay.open", { id: "ada" })).status).toBe(403);
  // Its key did not change: what was closed before opens again.
  await agree({ days: null, perDay: null });
  expect((await call("pay.open", { id: "ada" })).body.result).toEqual({ iban: IBAN });
  expect((await org("installHistory", "local.pay")).map((e: any) => e.action)).toContain(
    "agreement-ended",
  );
}, 60_000);
