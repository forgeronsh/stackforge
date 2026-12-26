/**
 * Installing versions in the Organization Host (C7 on Forgeron Cloud), in workerd: the hello app
 * installed from sealed bundles, served by the front door at the digest the Org Host chose,
 * updated, rolled back by code switch with its rows kept, and over a destructive migration by its
 * restore point.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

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
    text: { APP: await bundle({ "sf-entry": entryOf(files) }) },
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
const MOOD: [string, string] = [
  "20261217100000_mood.sql",
  'ALTER TABLE "greetings" ADD COLUMN "mood" TEXT;',
];
const DROP_MOOD: [string, string] = [
  "20261217110000_drop_mood.sql",
  '-- stackforge: destructive mood moved to reactions\nALTER TABLE "greetings" DROP COLUMN "mood";',
];

const version = (v: string, migrations: [string, string][]) =>
  sealedBundle({ org: "acme", app: "local.hello", version: v, migrations });

const install = async (body: unknown) =>
  (await (
    await worker.fetch("/__test/install?org=acme", { method: "POST", body: JSON.stringify(body) })
  ).json()) as unknown;
const call = (method: string, ...args: unknown[]) => install({ call: { method, args } });

const org = async (method: string, ...args: unknown[]) => {
  const reply = await worker.fetch("/__test/org?org=acme", {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return ((await reply.json()) as { result: unknown }).result;
};

const at = (url: string, init: RequestInit & { cookie?: string } = {}) =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: {
      ...(init.headers as Record<string, string>),
      "x-test-url": url,
      ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
    },
  });

const APP = "https://hello-acme.forgeron.test";

/** Signs Eve (admin) into hello by the handshake; the app's cookie. */
async function signedIn(): Promise<string> {
  const eve = (await org("addPerson", {
    name: "Eve",
    email: `eve${Math.random()}@acme.test`,
  })) as string;
  await org("addToTeam", eve, "admin");
  const { token } = (await org("startSession", eve, "passkey")) as { token: string };
  const handed = await at("https://acme.forgeron.test/?app=hello", {
    cookie: `__Host-sf_org=${token}`,
  });
  const traded = await at(handed.headers.get("location") ?? "");
  return (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

const say = (cookie: string, name: string) =>
  at(`${APP}/api/greetings.sayHello`, { method: "POST", body: JSON.stringify({ name }), cookie });
const count = async (cookie: string) => {
  const list = await at(
    `${APP}/api/greetings.list?input=${encodeURIComponent(JSON.stringify({ limit: 100 }))}`,
    { cookie },
  );
  return ((await list.json()) as { result: unknown[] }).result.length;
};
const served = async () => (await (await worker.fetch("/__test/served")).json()) as string[];

describe("installing versions in the Organization Host", () => {
  it("installs, updates, rolls back by code switch and over a destructive migration", async () => {
    // Nothing installs before Forgeron Cloud tells the Org Host who it is.
    const v1 = await version("1.0.0", [GREETINGS]);
    expect(await install({ files: v1.files })).toMatchObject({ ok: false, code: "SF7009" });
    await call("configureOrganization", { handle: "acme", root: trustRoot("acme") });

    // An altered bundle never installs.
    const altered = { ...v1.files, "worker/index.js": btoa("export default { evil: 1 }") };
    expect(await install({ files: altered })).toMatchObject({ ok: false, code: "SF6003" });

    expect(await install({ files: v1.files, update: { seq: 1 } })).toEqual({
      ok: true,
      app: "local.hello",
      outcome: "live",
      version: "1.0.0",
      migrated: [GREETINGS[0]],
    });
    expect(await install({ files: v1.files, update: { seq: 1 } })).toMatchObject({
      outcome: "skipped",
    });

    const cookie = await signedIn();
    expect((await say(cookie, "Ada")).status).toBe(200);
    await served();

    // An update that adds a column, then a rollback that only switches code: rows stay.
    const v11 = await version("1.1.0", [GREETINGS, MOOD]);
    expect(await install({ files: v11.files, update: { seq: 2 } })).toMatchObject({
      outcome: "live",
      migrated: [MOOD[0]],
    });
    expect((await say(cookie, "Bob")).status).toBe(200);
    expect(await served()).toEqual([v11.digest]);
    expect(await call("rollbackInstall", "local.hello", "1.0.0")).toMatchObject({
      ok: true,
      outcome: "live",
      version: "1.0.0",
    });
    expect(await count(cookie)).toBe(2);
    expect((await served()).at(-1)).toBe(v1.digest);

    // A destructive migration waits for its confirmation; going back over it needs the
    // restore point, and what was written since is gone.
    const v2 = await version("2.0.0", [GREETINGS, MOOD, DROP_MOOD]);
    expect(await install({ files: v2.files })).toMatchObject({ ok: false, code: "SF7006" });
    expect(await install({ files: v2.files, update: { confirmed: [DROP_MOOD[0]] } })).toMatchObject(
      { outcome: "live", migrated: [DROP_MOOD[0]] },
    );
    expect((await say(cookie, "Cy")).status).toBe(200);
    expect(await count(cookie)).toBe(3);
    expect(await call("rollbackInstall", "local.hello", "1.1.0")).toMatchObject({
      ok: false,
      code: "SF7008",
    });
    expect(await call("rollbackInstall", "local.hello", "1.1.0", "before-migration")).toMatchObject(
      {
        ok: true,
        version: "1.1.0",
      },
    );
    expect(await count(cookie)).toBe(2);

    const state = (await call("installState", "local.hello")) as {
      current: { version: string };
      applied: { name: string }[];
    };
    expect(state.current.version).toBe("1.1.0");
    expect(state.applied.map((m) => m.name)).toEqual([GREETINGS[0], MOOD[0]]);
    const history = (await call("installHistory", "local.hello")) as { action: string }[];
    expect(history.map((h) => h.action)).toEqual(["live", "live", "rollback", "live", "rollback"]);
  });

  it("keeps a version asking for email.send waiting for an admin", async () => {
    const v3 = await version("3.0.0", [GREETINGS, MOOD]);
    const asks = await sealedBundle({
      org: "acme",
      app: "local.hello",
      version: "3.1.0",
      migrations: [GREETINGS, MOOD],
      permissions: { "email.send": { level: "sensitive" } },
    });
    expect(await install({ files: v3.files })).toMatchObject({ outcome: "live" });
    expect(await install({ files: asks.files })).toMatchObject({
      outcome: "waiting-approval",
      added: ["email.send"],
    });
    expect((await call("installState", "local.hello")) as object).toMatchObject({
      current: { version: "3.0.0" },
      pending: { release: { version: "3.1.0" } },
    });
    expect(
      await call("approveInstall", "local.hello", "acct_01JFXAAAAAAAAAAAAAAAAAAAAA"),
    ).toMatchObject({
      outcome: "live",
      version: "3.1.0",
    });
  });

  it("refuses an app with a compute, which Forgeron Cloud does not run", async () => {
    const heavy = await sealedBundle({
      org: "acme",
      app: "local.hello",
      version: "3.2.0",
      migrations: [GREETINGS, MOOD],
      resources: {
        database: {},
        computes: {
          "sales.forecast": {
            tools: "python",
            script: "worker/compute/forecast.py",
            size: "small",
            timeoutSeconds: 60,
            outputs: [],
          },
        },
      },
    });
    expect(await install({ files: heavy.files })).toMatchObject({ ok: false, code: "SF7009" });
    expect((await call("installState", "local.hello")) as object).toMatchObject({
      current: { version: "3.1.0" },
    });
  });

  it("accepts migrations sealed by Forgeron's official key, like Tasks from the Marketplace", async () => {
    const v1 = await sealedBundle({
      org: "beta",
      app: "local.hello",
      version: "1.0.0",
      migrations: [GREETINGS],
    });
    const send = async (body: unknown) =>
      (await (
        await worker.fetch("/__test/install?org=beta", {
          method: "POST",
          body: JSON.stringify(body),
        })
      ).json()) as unknown;
    await send({
      call: {
        method: "configureOrganization",
        args: [{ handle: "beta", root: trustRoot("beta", "official") }],
      },
    });
    expect(await send({ files: v1.files, update: { seq: 1 } })).toMatchObject({
      ok: true,
      outcome: "live",
      migrated: [GREETINGS[0]],
    });
  });
});
