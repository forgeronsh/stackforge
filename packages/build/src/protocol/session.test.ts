import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ShellMessage,
  WorkerMessage,
  WorkerRecordingHeader,
  WorkerRecordingLine,
  resultSchemas,
} from "@stackforge/contracts/worker";
import { describe, expect, it } from "vitest";

import { fixtureEngine } from "./fixture-engine.ts";
import { WorkerSession } from "./session.ts";

const fixtures = fileURLToPath(new URL("../../../../fixtures/worker/", import.meta.url));
const info = { worker_version: "0.0.0", runtime: { name: "bun" as const, version: "1.4.4" } };
const lines = (path: string) =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as unknown);
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i += 1) await tick();
}

const recordings = readdirSync(join(fixtures, "valid")).filter((name) => name.endsWith(".jsonl"));

describe("worker/1 recordings replay against the TS worker", () => {
  it("has the full build, cancellation and protocol errors", () => {
    expect(recordings).toEqual(
      expect.arrayContaining(["full-build.jsonl", "cancel.jsonl", "protocol-errors.jsonl"]),
    );
  });

  it.each(recordings)("%s", async (name) => {
    const [header, ...rest] = lines(join(fixtures, "valid", name));
    WorkerRecordingHeader.parse(header);
    const sent: unknown[] = [];
    const session = new WorkerSession(fixtureEngine, info, (message) => sent.push(message));
    const types = new Map<number, string>();
    let expected = 0;
    for (const raw of rest) {
      const line = WorkerRecordingLine.parse(raw);
      if ("to_worker" in line) {
        const shell = ShellMessage.safeParse(
          JSON.parse(line.to_worker.startsWith("{not") ? "{}" : line.to_worker),
        );
        if (shell.success && "id" in shell.data)
          types.set(shell.data.id as number, shell.data.type);
        session.receive(line.to_worker);
        await tick();
        continue;
      }
      await waitFor(() => sent.length > expected);
      const message = sent[expected];
      expect(message, `${name}, message ${expected + 1}`).toEqual(line.from_worker);
      const parsed = WorkerMessage.parse(message);
      const type =
        parsed.type === "result" ? (types.get(parsed.id) as keyof typeof resultSchemas) : null;
      const valid =
        parsed.type !== "result" ||
        (type !== null && resultSchemas[type].safeParse(parsed.result).success);
      expect(valid, `${name}: result matches the schema of ${type}`).toBe(true);
      expected += 1;
    }
    await session.idle();
    await tick();
    expect(sent.length, `${name}: no message beyond the recording`).toBe(expected);
  });
});

describe("worker/1 robustness", () => {
  it("answers any line with messages, never an exception", async () => {
    const junk = [
      "",
      "null",
      "[]",
      "42",
      '"hello"',
      '{"type":null}',
      '{"type":"hello","id":-1}',
      '{"type":"cancel"}',
      "\u0000",
      '{"type":"load","id":1e309}',
    ];
    const sent: unknown[] = [];
    const session = new WorkerSession(fixtureEngine, info, (message) => sent.push(message));
    for (const line of junk) expect(() => session.receive(line)).not.toThrow();
    await session.idle();
    for (const message of sent) expect(WorkerMessage.safeParse(message).success).toBe(true);
    expect(sent.length).toBe(junk.length);
  });

  it.each(
    lines(join(fixtures, "invalid", "messages.jsonl")).map(
      (message, index) => [index + 1, message] as const,
    ),
  )("refuses invalid message %i", (_, message) => {
    expect(ShellMessage.safeParse(message).success).toBe(false);
  });
});
