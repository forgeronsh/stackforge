/**
 * The Vault of an Organization (vault.ts, the Org Host): values sealed under the Organization's
 * own key and opened for their row only; in workerd, an admin sets an app's secret through
 * Administration, a person their own, and the App Host reads each for its app.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";
import { openSecret, sealSecret, vaultKey } from "./vault.ts";

const ROOT = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

describe("sealing a value", () => {
  it("opens for its own row and Organization only", async () => {
    const key = await vaultKey(ROOT, "acme");
    const row = { org: "acme", app: "local.crm", person: "", name: "INSEE_KEY" };
    const sealed = await sealSecret(key, row, "k-123");
    expect(new TextDecoder().decode(sealed)).not.toContain("k-123");
    expect(await openSecret(key, row, sealed)).toBe("k-123");
    await expect(openSecret(key, { ...row, person: "per_ana" }, sealed)).rejects.toThrow(
      /does not open/,
    );
    await expect(openSecret(await vaultKey(ROOT, "globex"), row, sealed)).rejects.toThrow(
      /does not open/,
    );
  });
});

const hello = join(root, "examples/hello");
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
    },
    text: { APP: await bundle({ "sf-entry": entryOf(files) }), SF_BACKUP_KEY: ROOT },
    loaders: ["LOADER"],
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const call = async (method: string, ...args: unknown[]) =>
  (await (
    await worker.fetch("/__test/install?org=acme", {
      method: "POST",
      body: JSON.stringify({ call: { method, args } }),
    })
  ).json()) as any;

describe("the Vault of an Organization", () => {
  it("keeps an app's secret and each person's own, write only", async () => {
    await call("configureOrganization", { handle: "acme", root: trustRoot("acme") });
    const v1 = await sealedBundle({
      org: "acme",
      app: "local.hello",
      version: "1.0.0",
      migrations: [],
      connectors: { erp: { type: "http", mode: "application", why: "Reads the orders." } },
      resources: {
        secrets: { NOTES_KEY: { why: "Reads the notes service." } },
        personSecrets: { ODOO_KEY: { label: "Odoo API key", why: "Your own leads." } },
      },
    });
    const installed = await worker.fetch("/__test/install?org=acme", {
      method: "POST",
      body: JSON.stringify({ files: v1.files, update: { seq: 1 } }),
    });
    expect(await installed.json()).toMatchObject({ ok: true, outcome: "live" });
    const eve = await call("addPerson", { name: "Eve", email: "eve@acme.test" });
    await call("addToTeam", eve, "admin");
    const ana = await call("addPerson", { name: "Ana", email: "ana@acme.test" });

    const admin = (op: string, args: unknown, by: string = eve) =>
      call("admin", op, args, by, "local.admin");
    expect(await admin("admin.secrets.list", { app: "hello" })).toEqual({
      ok: true,
      value: {
        secrets: [
          {
            name: "NOTES_KEY",
            why: "Reads the notes service.",
            set: false,
            updated_at: null,
            updated_by: null,
          },
        ],
      },
    });
    expect(
      await admin("admin.secrets.set", { app: "hello", name: "NOTES_KEY", value: "k-123" }),
    ).toMatchObject({ ok: true });
    const listed = await admin("admin.secrets.list", { app: "hello" });
    expect(listed.value.secrets[0]).toMatchObject({ set: true, updated_by: eve });
    expect(JSON.stringify(listed)).not.toContain("k-123");
    // A person secret is not an app secret; a member without `apps.secrets` is refused.
    expect(
      await admin("admin.secrets.set", { app: "hello", name: "ODOO_KEY", value: "x" }),
    ).toMatchObject({ ok: false, kind: "precondition_failed" });
    expect(
      await admin("admin.secrets.set", { app: "hello", name: "NOTES_KEY", value: "x" }, ana),
    ).toMatchObject({ ok: false, kind: "permission_denied" });

    // The App Host reads the app's value; each person's value is theirs alone.
    expect(await call("secretValue", "local.hello", "NOTES_KEY", null)).toBe("k-123");
    await call("setSecret", "local.hello", ana, "ODOO_KEY", "ana-odoo", ana);
    expect(await call("secretValue", "local.hello", "ODOO_KEY", ana)).toBe("ana-odoo");
    expect(await call("secretValue", "local.hello", "ODOO_KEY", eve)).toBeNull();
    expect(await admin("admin.secrets.delete", { app: "hello", name: "NOTES_KEY" })).toEqual({
      ok: true,
      value: { deleted: true },
    });
    expect(await call("secretValue", "local.hello", "NOTES_KEY", null)).toBeNull();

    // A connector: an admin reads where it leads, never what proves who calls.
    const erp = { app: "hello", name: "erp" };
    const auth = { kind: "bearer", token: "t-123" };
    const url = "https://erp.example.com:8443/api";
    expect(await admin("admin.connectors.set", { ...erp, url, auth })).toMatchObject({ ok: true });
    const connectors = await admin("admin.connectors.list", { app: "hello" });
    expect(connectors.value.connectors).toEqual([
      {
        name: "erp",
        type: "http",
        why: "Reads the orders.",
        connected: true,
        url,
        auth: "bearer",
        mode: "application",
        write: false,
        account: null,
        updated_at: expect.any(String),
        updated_by: eve,
      },
    ]);
    expect(JSON.parse(await call("secretValue", "local.hello", "connector/erp", null))).toEqual({
      url,
      auth,
    });
    for (const [given, by, kind] of [
      [{ ...erp, url: "https://10.0.0.8", auth }, eve, "precondition_failed"],
      [{ ...erp, name: "crm", url, auth }, eve, "precondition_failed"],
      [{ ...erp, url, auth }, ana, "permission_denied"],
    ] as const)
      expect(await admin("admin.connectors.set", given, by)).toMatchObject({ ok: false, kind });
    expect(await admin("admin.connectors.delete", erp)).toMatchObject({ value: { deleted: true } });
  });
});
