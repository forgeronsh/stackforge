import { describe, expect, it } from "vitest";

import { appLogLines } from "./app-logs.ts";

describe("appLogLines", () => {
  it("flattens the SDK's JSON lines without encoding them twice", () => {
    const [line] = appLogLines("sha256:abc", [
      {
        outcome: "ok",
        logs: [
          {
            level: "log",
            timestamp: 1,
            message: [JSON.stringify({ kind: "audit", requestId: "r1", fields: { a: 1 } })],
          },
        ],
      },
    ]);
    expect(line).toMatchObject({
      source: "app",
      digest: "sha256:abc",
      level: "log",
      kind: "audit",
      requestId: "r1",
      fields: { a: 1 },
      outcome: "ok",
    });
    expect(line).not.toHaveProperty("message");
  });

  it("keeps a plain message, joined, and does not let the app set the source", () => {
    const lines = appLogLines("d", [
      {
        logs: [
          { level: "warn", message: ["hello", { n: 1 }] },
          { level: "log", message: [JSON.stringify({ source: "forged", digest: "x" })] },
        ],
      },
    ]);
    expect(lines[0]).toMatchObject({ level: "warn", message: 'hello {"n":1}' });
    expect(lines[1]).toMatchObject({ source: "app", digest: "d" });
  });

  it("turns an exception into an error line", () => {
    const [line] = appLogLines("d", [
      { outcome: "exception", exceptions: [{ name: "Error", message: "boom", stack: "at x" }] },
    ]);
    expect(line).toMatchObject({
      source: "app",
      level: "error",
      name: "Error",
      message: "boom",
      stack: "at x",
      outcome: "exception",
    });
  });
});
