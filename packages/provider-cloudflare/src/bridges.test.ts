/**
 * Bridges on Forgeron Cloud, in workerd: two apps of one Organization, Tasks publishing
 * `file-issue` and Notes consuming it. Notes' App Host asks the Org Host where the call goes
 * (hashes compared), then runs Tasks' action as the person through Tasks' own host and ticket.
 * A Tasks version that would break Notes is refused. Tasks also publishes `issue-filed`: Notes
 * reacts to it in a run of its own, and may file an issue by itself, without a person.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { AuditEvent } from "@stackforge/contracts/host-api";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

let worker: Workerd;

/**
 * The app of these tests: the same code serves as the provider (local.tasks) and as the
 * consumer (local.notes); each one's manifest says which bridges it publishes or consumes.
 */
const BRIDGE_APP = `
import { action, app, bridge, consume, domainError, event, on, trigger, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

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
    emits: ["issue.filed"],
  },
  async ({ title }, { person, events }) => {
    if (title === "refuse") throw domainError("NOT_FOUND", "No team SALES.");
    events.emit("issue.filed", { title });
    return { key: "OPS-1", by: person.id };
  },
);

export const issueFiled = event({ name: "issue.filed", payload: Input });
export const open = bridge({
  major: 1,
  provides: {
    fileIssue: { action: "tasks.file", version: "1.0.0", unattended: true },
    issueFiled: { event: "issue.filed", version: "1.0.0" },
  },
});

/** The consumer's copy of the contract. */
export const filing = consume({
  name: "file-issue",
  app: "local.tasks",
  operation: "file-issue",
  major: 1,
  input: Input,
  output: Output,
  unattended: true,
});
export const filed = consume({
  name: "issue-filed",
  app: "local.tasks",
  event: "issue-filed",
  major: 1,
  payload: Input,
});

/** The consumer reacts to each issue; to a title that asks for it, by filing another one. */
export const followUp = trigger({ name: "follow-up", on: on.bridge(filed) }, async ({ data }, { bridges }) => {
  if (data.title.startsWith("again")) await bridges.call(filing, data);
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
  permissions: {
    "bridges.consume": { level: "sensitive", why: "File issues in Tasks." },
    "bridges.unattended": { level: "sensitive", why: "Follow up on issues." },
  },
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

const EVENT_HASH = `sha256:${"e".repeat(64)}`;
const tasks = (version: string, { hash = HASH, owner = "acme", unproven = false } = {}) =>
  sealedBundle({
    org: "acme",
    owner,
    unproven,
    app: "local.tasks",
    version,
    migrations: [NOTES_TABLE],
    actions: { "tasks.file": { access: "write" } },
    bridges: {
      provides: {
        "file-issue": { action: "tasks.file", version: "1.0.0", hash, unattended: true },
        "issue-filed": { event: "issue.filed", version: "1.0.0", hash: EVENT_HASH },
      },
      consumes: {},
    },
  });
const WHY = { level: "sensitive", why: "File issues in Tasks." };
const notes = (version: string) =>
  sealedBundle({
    org: "acme",
    app: "local.notes",
    version,
    migrations: [NOTES_TABLE],
    permissions: { "bridges.consume": WHY, "bridges.unattended": WHY },
    bridges: {
      provides: {},
      consumes: {
        "file-issue": {
          app: "local.tasks",
          operation: "file-issue",
          major: 1,
          hash: HASH,
          unattended: true,
        },
        "issue-filed": {
          app: "local.tasks",
          operation: "issue-filed",
          major: 1,
          hash: EVENT_HASH,
          event: true,
        },
      },
      handlers: { "follow-up": { module: "notes", on: "issue-filed" } },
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
async function signedIn(name = "eve"): Promise<{ cookie: string; eve: string }> {
  const eve = (await org("addPerson", { name, email: `${name}@acme.test` })) as string;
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
    expect(await install({ files: (await notes("1.0.0")).files })).toMatchObject({
      outcome: "live",
    });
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
      await install({ files: (await tasks("1.1.0", { hash: `sha256:${"b".repeat(64)}` })).files }),
    ).toMatchObject({
      ok: false,
      code: "SF7009",
      details: [expect.stringContaining("local.notes (file-issue)")],
    });
    expect(await toTask(cookie, "Still works")).toMatchObject({ ok: true });
  });

  /** The apps an event of Tasks goes to now. */
  const subscribers = async () =>
    ((await org("bridgeSubscribers", "local.tasks", "issue-filed")) as { subscribers: unknown[] })
      .subscribers;

  /** What Tasks' host kept of the calls and Notes' host of the events, by who. */
  const heard = async (app: string, op: string) =>
    ((await (await worker.fetch(`/__test/audit?host=acme/${app}`)).json()) as AuditEvent[]).filter(
      (e) => e.op === op,
    );
  const settled = (app: string, op: string, count: number) =>
    vi.waitFor(async () => expect(await heard(app, op)).toHaveLength(count), {
      timeout: 20_000,
      interval: 100,
    });

  it("tells the other app of an event, and lets it answer by itself until it has gone too far", async () => {
    const { cookie } = await signedIn("ada");
    const before = (await heard("local.notes", "bridge.event")).length;
    expect(await toTask(cookie, "again and again")).toMatchObject({ ok: true });
    // The person's issue, then those Notes files by itself: 1 app led to the first, 3 to the
    // second, 5, 7; at 8 Notes is refused.
    await settled("local.tasks", "bridge.serve", 3);
    await settled("local.notes", "bridge.event", before + 4);
    expect((await heard("local.tasks", "bridge.serve"))[0]).toMatchObject({
      resource: "tasks.file",
      actor: { kind: "app", id: "local.notes" },
    });
    await vi.waitFor(async () =>
      expect((await heard("local.notes", "bridge.call")).at(-1)).toMatchObject({
        decision: "deny",
        reason: "precondition_failed",
        actor: { kind: "job", id: "follow-up" },
      }),
    );
    expect(await heard("local.tasks", "bridge.serve")).toHaveLength(3);
  }, 60_000);

  it("stops at an app of another developer, until an admin approves the bridge again", async () => {
    const { cookie } = await signedIn("lea");
    expect(
      await install({ files: (await tasks("1.2.0", { owner: "other" })).files }),
    ).toMatchObject({ outcome: "live" });
    expect(await toTask(cookie, "To a stranger")).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("another developer") },
    });
    // An update of Notes changes nothing by itself: only an approval does.
    expect(await install({ files: (await notes("1.1.0")).files })).toMatchObject({
      outcome: "live",
    });
    expect(await toTask(cookie, "Still a stranger")).toMatchObject({ ok: false });
    expect(
      await install({ files: (await notes("1.2.0")).files, update: { approval: "eve" } }),
    ).toMatchObject({ outcome: "live" });
    expect(await toTask(cookie, "Approved")).toMatchObject({ ok: true });
  }, 60_000);

  it("stops at an app whose developer no seal proves any more, calls and events", async () => {
    const { cookie } = await signedIn("zoe");
    expect(await toTask(cookie, "Known")).toMatchObject({ ok: true });
    expect(await subscribers()).toHaveLength(1);
    expect(
      await install({ files: (await tasks("1.3.0", { unproven: true })).files }),
    ).toMatchObject({ outcome: "live" });
    expect(await toTask(cookie, "To nobody known")).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("no seal proves") },
    });
    expect(await subscribers()).toEqual([]);
    expect(
      await install({ files: (await notes("1.3.0")).files, update: { approval: "eve" } }),
    ).toMatchObject({ outcome: "live" });
    expect(await toTask(cookie, "Approved")).toMatchObject({ ok: true });
    expect(await subscribers()).toHaveLength(1);
  }, 60_000);
});
