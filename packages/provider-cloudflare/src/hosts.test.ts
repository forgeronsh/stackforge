import { fileURLToPath } from "node:url";

import {
  loadGroups,
  loadRealtimeSuite,
  runGuarantee,
  runRealtimeGuarantee,
  type Implementation,
} from "@stackforge/conformance";
import type { AuditEvent, HostReply } from "@stackforge/contracts/host-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startWorkerd, type Workerd } from "./testing.ts";

const entry = fileURLToPath(new URL("../test/worker.ts", import.meta.url).href);

let worker: Workerd;
const post = async <T>(path: string, body: unknown): Promise<T> => {
  const response = await worker.fetch(path, {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
};

beforeAll(async () => {
  worker = await startWorkerd({
    entry,
    durableObjects: { SF_APP_HOST: "AppHostObject", SF_DATABASE: "DatabaseObject" },
    loaders: ["SF_LOADER"],
  });
}, 60_000);
afterAll(async () => {
  await worker?.dispose();
});

const durableObjects: Implementation = {
  name: "Durable Objects",
  async open(header) {
    const { name } = await post<{ name: string }>("/open", { header });
    return {
      call: (call) => post<HostReply>("/call", { name, call }),
      audit: () => post<AuditEvent[]>("/audit", { name }),
    };
  },
};

describe("host-api/1 conformance against the Durable Objects of Forgeron Cloud", () => {
  const cases = loadGroups().flatMap((group) =>
    group.guarantees.map((guarantee) => ({
      name: `${guarantee.id} ${guarantee.title}`,
      group,
      guarantee,
    })),
  );
  it.each(cases)("$name", async ({ group, guarantee }) => {
    const outcome = await runGuarantee(durableObjects, group, guarantee);
    expect(outcome.failures).toEqual([]);
  });
});

describe("the capability an app gets for one request", () => {
  const header = {
    recording: "host-api/1",
    name: "capability",
    description: "a kv of a data domain, which needs a ticket",
    now: "2026-12-17T09:00:00Z",
    app: { id: "moreau.people", version: "1.0.0" },
    resources: [
      { kind: "kv", name: "main", data_domain: "people", data_mode: "write" },
      { kind: "database", name: "db", migrations: ["CREATE TABLE t (n INTEGER)"] },
    ],
    agreements: ["people"],
    tickets: { "tkt-ada": { kind: "user", id: "ada" } },
  };
  const get = { op: "kv.get", resource: "main", args: { key: "k" } };

  it("carries the platform's ticket, never one the app writes", async () => {
    const { name } = await post<{ name: string }>("/open", { header });
    const forged = await post<HostReply>("/capability", {
      name,
      call: { ...get, ctx: { request_id: "r1", ticket: "tkt-ada" } },
    });
    expect(forged.ok ? null : forged.error.kind).toBe("ticket_invalid");
    const granted = await post<HostReply>("/capability", { name, ticket: "tkt-ada", call: get });
    expect(granted.ok).toBe(true);
    const audit = await post<AuditEvent[]>("/audit", { name });
    expect(audit.map((e) => [e.decision, e.actor.id])).toEqual([
      ["deny", null],
      ["allow", "ada"],
    ]);
  });

  it("checks the signed tickets it issues, and only its own", async () => {
    const person = "per_01JF0000000000000000000ADA";
    const actor = {
      kind: "user",
      person,
      session: "ses_01JF0000000000000000000ADA",
      access: ["read"],
      assurance: { method: "passkey", at: Math.floor(Date.now() / 1000) },
    };
    const { name } = await post<{ name: string }>("/open", { header });
    const { name: other } = await post<{ name: string }>("/open", { header });
    const { ticket } = await post<{ ticket: string }>("/issue", { name, actor });
    expect(ticket).toMatch(/^sft1\./);
    const { ticket: foreign } = await post<{ ticket: string }>("/issue", { name: other, actor });
    const tampered = `${ticket.slice(0, -2)}${ticket.endsWith("AA") ? "BB" : "AA"}`;

    const kinds = [];
    for (const t of [ticket, foreign, tampered]) {
      const reply = await post<HostReply>("/capability", { name, ticket: t, call: get });
      kinds.push(reply.ok ? "ok" : reply.error.kind);
    }
    expect(kinds).toEqual(["ok", "ticket_invalid", "ticket_invalid"]);
    const audit = await post<AuditEvent[]>("/audit", { name });
    expect(audit.map((e) => [e.decision, e.actor.kind, e.actor.id])).toEqual([
      ["allow", "user", person],
      ["deny", "none", null],
      ["deny", "none", null],
    ]);
  });

  it("refuses an integer it cannot read exactly", async () => {
    const { name } = await post<{ name: string }>("/open", { header });
    const reply = await post<HostReply>("/call", {
      name,
      call: { op: "database.query", resource: "db", args: { sql: "SELECT 9007199254740993" } },
    });
    expect(reply.ok ? null : reply.error.kind).toBe("sql_error");
    const safe = await post<HostReply>("/call", {
      name,
      call: { op: "database.query", resource: "db", args: { sql: "SELECT 9007199254740991 AS n" } },
    });
    expect(safe).toMatchObject({ ok: true, result: { rows: [[9007199254740991]] } });
  });
});

describe("realtime on the App Host (WebSockets that sleep)", () => {
  const header = {
    recording: "host-api/1",
    name: "realtime",
    description: "a list that updates and the presence on one issue",
    now: "2026-12-17T09:00:00Z",
    app: { id: "forgeron.tasks", version: "1.0.0" },
    resources: [
      { kind: "realtime", name: "issues" },
      { kind: "realtime", name: "issue" },
    ],
    people: {
      ada: { email: "ada@moreau.fr", name: "Ada", teams: [], kind: "member", disabled: false },
      bob: { email: "bob@moreau.fr", name: "Bob", teams: [], kind: "member", disabled: false },
    },
  };
  const realtime = {
    issues: { access: "read", presence: false },
    issue: { access: "read", presence: true, send: "write" },
  };

  /** A page's socket, with the frames it got. */
  const open = async (name: string, id: string, levels: string[]) => {
    const person = JSON.stringify({
      id,
      levels,
      session: "ses_01JF0000000000000000000ADA",
      assurance: { method: "passkey", at: 0 },
    });
    const url = `${worker.url.replace(/^http/, "ws")}/socket?name=${name}&person=${encodeURIComponent(person)}`;
    const socket = new WebSocket(url);
    const got: Array<Record<string, unknown>> = [];
    socket.addEventListener("message", (e) => got.push(JSON.parse(String(e.data))));
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve);
      socket.addEventListener("error", reject);
    });
    const next = async (count: number) => {
      for (let i = 0; i < 100 && got.length < count; i += 1)
        await new Promise((r) => setTimeout(r, 20));
      return got;
    };
    const close = () =>
      new Promise((resolve) => {
        socket.addEventListener("close", resolve);
        socket.close();
      });
    return {
      socket,
      got,
      next,
      close,
      say: (frame: unknown) => socket.send(JSON.stringify(frame)),
    };
  };

  it("hands an app's message to the pages that joined, and shows who is present", async () => {
    const { name } = await post<{ name: string }>("/open", { header, realtime });
    const ada = await open(name, "ada", ["read"]);
    const bob = await open(name, "bob", ["read", "write"]);
    ada.say({ t: "join", ch: "issues" });
    expect((await ada.next(1))[0]).toEqual({ t: "joined", ch: "issues" });

    const published = await post<HostReply>("/call", {
      name,
      call: {
        op: "realtime.publish",
        resource: "issues",
        args: { event: "changed", data: { key: "OPS-1" } },
      },
    });
    expect(published).toEqual({ ok: true, result: { delivered: 1 } });
    expect((await ada.next(2))[1]).toEqual({
      t: "message",
      ch: "issues",
      event: "changed",
      data: { key: "OPS-1" },
      from: null,
    });

    ada.say({ t: "join", ch: "issue", key: "OPS-1", presence: { typing: false } });
    await ada.next(3);
    bob.say({ t: "join", ch: "issue", key: "OPS-1" });
    const joined = (await bob.next(1))[0];
    expect(joined).toEqual({
      t: "joined",
      ch: "issue",
      key: "OPS-1",
      members: [
        { id: "ada", name: "Ada", state: { typing: false } },
        { id: "bob", name: "Bob", state: {} },
      ],
    });
    bob.say({ t: "send", ch: "issue", key: "OPS-1", event: "typing", data: true });
    const seen = await ada.next(5);
    expect(seen[4]).toEqual({
      t: "message",
      ch: "issue",
      key: "OPS-1",
      event: "typing",
      data: true,
      from: { id: "bob", name: "Bob" },
    });
    // Ada may only read: she cannot send.
    ada.say({ t: "send", ch: "issue", key: "OPS-1", event: "typing", data: true });
    expect((await ada.next(6))[5]).toMatchObject({ t: "error", code: "forbidden" });

    // Bob leaves: Ada sees it.
    await bob.close();
    const after = await ada.next(7);
    expect(after[6]).toEqual({
      t: "presence",
      ch: "issue",
      key: "OPS-1",
      members: [{ id: "ada", name: "Ada", state: { typing: false } }],
    });
    await ada.close();
  });

  const suite = loadRealtimeSuite();
  // The ids of a real directory, which the tickets of `authorize` hold.
  const ids: Record<string, string> = {
    ada: "per_01JF0000000000000000000ADA",
    bob: "per_01JF0000000000000000000B0B",
  };
  it.each(suite.guarantees)("$id $title", async (guarantee) => {
    const people = Object.entries(guarantee.peers).map(([peer, { name }]) => [
      ids[peer.split("#")[0]!],
      {
        email: `${peer.split("#")[0]}@moreau.fr`,
        name,
        teams: [],
        kind: "member",
        disabled: false,
      },
    ]);
    const { name } = await post<{ name: string }>("/open", {
      header: {
        ...header,
        people: Object.fromEntries(people),
        resources: Object.keys(suite.channels).map((ch) => ({ kind: "realtime", name: ch })),
      },
      realtime: suite.channels,
      authorize: suite.authorize,
    });
    const peers = new Map<string, Awaited<ReturnType<typeof open>>>();
    const failures = await runRealtimeGuarantee(
      {
        connect: async (peer, person) =>
          void peers.set(peer, await open(name, ids[person.id]!, person.levels)),
        say: (peer, text) => peers.get(peer)!.socket.send(text),
        publish: async (ch, key, event, data) => {
          const reply = await post<HostReply>("/call", {
            name,
            call: { op: "realtime.publish", resource: ch, args: { key, event, data } },
          });
          return reply.ok ? (reply.result as { delivered: number }).delivered : -1;
        },
        close: async (peer) => void (await peers.get(peer)!.close()),
        take: async (peer, count) => {
          const { next, got } = peers.get(peer)!;
          await next(count);
          await new Promise((r) => setTimeout(r, 15));
          const frames = JSON.stringify(got.splice(0));
          return JSON.parse(
            Object.entries(ids).reduce((text, [id, real]) => text.replaceAll(real, id), frames),
          ) as unknown[];
        },
      },
      guarantee,
    );
    for (const { socket } of peers.values()) socket.close();
    expect(failures).toEqual([]);
  });

  it("refuses a channel the manifest does not declare", async () => {
    const { name } = await post<{ name: string }>("/open", { header, realtime });
    const reply = await post<HostReply>("/call", {
      name,
      call: { op: "realtime.publish", resource: "nope", args: { event: "changed" } },
    });
    expect(reply.ok ? null : reply.error.kind).toBe("resource_not_declared");
  });
});
