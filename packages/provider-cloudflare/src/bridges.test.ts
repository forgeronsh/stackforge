/**
 * Bridges v1 on Forgeron Cloud, in workerd: two apps of one Organization, Tasks publishing
 * `file-issue` and Notes consuming it. Notes' App Host asks the Org Host where the call goes
 * (hashes compared), then runs Tasks' action as the person through Tasks' own host and ticket.
 * A Tasks version that would break Notes is refused.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

let worker: Workerd;

/**
 * The app of these tests: the same code serves as the provider (local.tasks) and as the
 * consumer (local.notes); each one's manifest says which bridges it publishes or consumes.
 */
const BRIDGE_APP = `
import { action, app, consume, domainError, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

const Input = z.object({ title: z.string().min(1) });
const Output = z.object({ key: z.string(), by: z.string() });

/** The provider's action, published as \`file-issue\`: it files as the person who asks. */
export const fileIssue = action(
  {
    name: "tasks.file",
    description: "File an issue (the bridge tests' provider).",
    access: "write",
    input: Input,
    output: Output,
  },
  async ({ title }, { person }) => {
    if (title === "refuse") throw domainError("NOT_FOUND", "No team SALES.");
    return { key: "OPS-1", by: person.id };
  },
);

/** The consumer's copy of the contract. */
export const filing = consume({
  name: "file-issue",
  app: "local.tasks",
  operation: "file-issue",
  major: 1,
  input: Input,
  output: Output,
});

/** The consumer's action, which calls the provider through the bridge. */
export const toTask = action(
  {
    name: "notes.toTask",
    description: "Turn a note into an issue (the bridge tests' consumer).",
    access: "write",
    input: Input,
    output: Output,
  },
  async (input, { bridges }) => bridges.call(filing, input),
);

export default app({
  id: "local.notes",
  name: "Bridge test",
  modules: [],
  permissions: { "bridges.consume": { level: "sensitive", why: "File issues in Tasks." } },
});
`;

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: {
      APP: await bundle({ "sf-entry": entryOf(["bridge-app"]), "bridge-app": BRIDGE_APP }),
    },
    loaders: ["LOADER"],
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const HASH = `sha256:${"a".repeat(64)}`;
const NOTES_TABLE: [string, string] = [
  "20261220000000_notes.sql",
  "CREATE TABLE notes (id TEXT PRIMARY KEY);",
];

const tasks = (version: string, hash = HASH) =>
  sealedBundle({
    org: "acme",
    app: "local.tasks",
    version,
    migrations: [NOTES_TABLE],
    bridges: {
      provides: { "file-issue": { action: "tasks.file", version: "1.0.0", hash } },
      consumes: {},
    },
  });
const notes = sealedBundle({
  org: "acme",
  app: "local.notes",
  version: "1.0.0",
  migrations: [NOTES_TABLE],
  permissions: { "bridges.consume": { level: "sensitive", why: "File issues in Tasks." } },
  bridges: {
    provides: {},
    consumes: {
      "file-issue": { app: "local.tasks", operation: "file-issue", major: 1, hash: HASH },
    },
  },
});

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

/** Signs Eve (admin) into Notes by the handshake; Notes' cookie and Eve's id. */
async function signedIn(): Promise<{ cookie: string; eve: string }> {
  const eve = (await org("addPerson", { name: "Eve", email: "eve@acme.test" })) as string;
  await org("addToTeam", eve, "admin");
  const { token } = (await org("startSession", eve, "passkey")) as { token: string };
  const handed = await at("https://acme.forgeron.test/?app=notes", {
    cookie: `__Host-sf_org=${token}`,
  });
  const traded = await at(handed.headers.get("location") ?? "");
  return { cookie: (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "", eve };
}

const toTask = async (cookie: string, title: string) =>
  (await (
    await at("https://notes-acme.forgeron.test/api/notes.toTask", {
      method: "POST",
      body: JSON.stringify({ title }),
      cookie,
    })
  ).json()) as { ok: boolean; result?: unknown; error?: { code: string; message: string } };

describe("bridges between the apps of an Organization", () => {
  it("runs the provider's action as the person, and refuses an update that breaks the consumer", async () => {
    await call("configureOrganization", { handle: "acme", root: trustRoot("acme") });
    expect(await install({ files: (await notes).files })).toMatchObject({ outcome: "live" });
    const { cookie, eve } = await signedIn();

    // Tasks is not installed yet: the call is unavailable.
    expect(await toTask(cookie, "Order boxes")).toMatchObject({
      ok: false,
      error: { code: "UNAVAILABLE" },
    });

    expect(await install({ files: (await tasks("1.0.0")).files })).toMatchObject({
      outcome: "live",
    });
    expect(await toTask(cookie, "Order boxes")).toEqual({
      ok: true,
      result: { key: "OPS-1", by: eve },
    });
    // Tasks' own refusal comes back with its code.
    expect(await toTask(cookie, "refuse")).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND", message: "No team SALES." },
    });

    // A Tasks version whose contract changed would break Notes: it does not install.
    expect(
      await install({ files: (await tasks("1.1.0", `sha256:${"b".repeat(64)}`)).files }),
    ).toMatchObject({
      ok: false,
      code: "SF7009",
      details: [expect.stringContaining("local.notes (file-issue)")],
    });
    expect(await toTask(cookie, "Still works")).toMatchObject({ ok: true });
  });
});
