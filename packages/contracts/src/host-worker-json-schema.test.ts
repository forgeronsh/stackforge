import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

import { FIXTURES } from "./testing.ts";

// The recordings of C4 and C5, read through the committed JSON Schemas alone: what the Rust host
// and the Rust shell will check them with.

const ajv = new Ajv2020({ strict: true, validateFormats: false, allErrors: true });
const compile = (name: string) =>
  ajv.compile(
    JSON.parse(
      readFileSync(join(FIXTURES, "..", "schemas", `${name}.schema.json`), "utf8"),
    ) as object,
  );

const recordingLines = (dir: string) =>
  readdirSync(join(FIXTURES, dir))
    .filter((file) => file.endsWith(".jsonl"))
    .flatMap((file) =>
      readFileSync(join(FIXTURES, dir, file), "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line, index) => [`${file}:${index + 1}`, JSON.parse(line) as unknown] as const),
    );

describe("C4 and C5 recordings match the committed JSON Schemas", () => {
  const hostRecording = compile("host-api-recording");
  const hostReply = compile("host-api-reply");
  const workerRecording = compile("worker-recording");
  const workerMessage = compile("worker-message");

  const check = (validate: ReturnType<typeof compile>, value: unknown) => ({
    valid: validate(value),
    errors: validate.errors ?? null,
  });
  const pass = { valid: true, errors: null };

  it.each(recordingLines("host-api/valid"))("host-api %s", (_, line) => {
    const reply = (line as { reply?: unknown }).reply ?? { ok: true, result: null };
    expect(check(hostRecording, line)).toEqual(pass);
    expect(check(hostReply, reply)).toEqual(pass);
  });

  it.each(recordingLines("worker/valid"))("worker %s", (_, line) => {
    const message = (line as { from_worker?: unknown }).from_worker ?? {
      type: "result",
      id: 1,
      result: null,
    };
    expect(check(workerRecording, line)).toEqual(pass);
    expect(check(workerMessage, message)).toEqual(pass);
  });
});
