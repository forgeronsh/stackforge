import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  HostCall,
  HostError,
  HostReply,
  RecordingExchange,
  RecordingHeader,
  parseResult,
  type OpName,
} from "@stackforge/contracts/host-api";
import { describe, expect, it } from "vitest";

import { HostFake } from "./fake.ts";

const fixtures = fileURLToPath(new URL("../../../../fixtures/host-api/", import.meta.url));
const lines = (path: string) =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as unknown);

/** The message of an error is for people, not part of the contract: replies compare without it. */
const withoutMessage = (reply: HostReply) =>
  reply.ok ? reply : { ok: false, error: { ...reply.error, message: "" } };

const recordings = readdirSync(join(fixtures, "valid")).filter((name) => name.endsWith(".jsonl"));

describe("host-api/1 recordings replay against the in-memory host", () => {
  it("has a recording per contract of wave 1", () => {
    expect(recordings).toEqual(
      expect.arrayContaining([
        "database.jsonl",
        "kv.jsonl",
        "blob.jsonl",
        "queue-schedule.jsonl",
        "trust.jsonl",
        "hello.jsonl",
      ]),
    );
  });

  it.each(recordings)("%s", async (name) => {
    const [first, ...rest] = lines(join(fixtures, "valid", name));
    const host = new HostFake(RecordingHeader.parse(first));
    for (const [index, raw] of rest.entries()) {
      const exchange = RecordingExchange.parse(raw);
      const expected = HostReply.parse(exchange.reply);
      const before = host.audit.length;
      const reply = await host.call(exchange.call);
      expect(withoutMessage(reply), `${name}, exchange ${index + 1}`).toEqual(
        withoutMessage(expected),
      );
      const valid = expected.ok
        ? parseResult(exchange.call.op as OpName, expected)?.success
        : HostError.safeParse(expected.error).success;
      expect(valid, `${name}, exchange ${index + 1}: reply matches its schema`).toBe(true);
      const audit = host.audit.slice(before).map((event) => ({
        op: event.op,
        decision: event.decision,
        reason: event.reason,
        data_domain: event.data_domain,
        actor_id: event.actor.id,
      }));
      expect(audit, `${name}, exchange ${index + 1}: audit`).toEqual(exchange.audit);
    }
  });

  it("chains audit events by hash", async () => {
    const [first, ...rest] = lines(join(fixtures, "valid", "trust.jsonl"));
    const host = new HostFake(RecordingHeader.parse(first));
    for (const raw of rest) await host.call(RecordingExchange.parse(raw).call);
    expect(host.audit.length).toBeGreaterThan(2);
    for (const [index, event] of host.audit.entries()) {
      expect(event.prev_hash).toBe(index === 0 ? null : host.audit[index - 1]?.hash);
      expect(event.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
    expect(JSON.stringify(host.audit)).not.toContain("sk_test_fixture");
  });
});

describe("host-api/1 schema", () => {
  it.each(
    lines(join(fixtures, "invalid", "calls.jsonl")).map(
      (call, index) => [index + 1, call] as const,
    ),
  )("refuses invalid call %i", (_, call) => {
    expect(HostCall.safeParse(call).success).toBe(false);
  });
});
