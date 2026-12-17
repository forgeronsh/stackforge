import { fileURLToPath } from "node:url";

import { loadGroups, runGuarantee, type Implementation } from "@stackforge/conformance";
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
