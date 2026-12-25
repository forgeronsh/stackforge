import { describe, expect, it } from "vitest";

import { mismatches } from "./match.ts";
import { loadGroups } from "./run.ts";

describe("the host-api/1 suite", () => {
  const groups = loadGroups();
  const ids = groups.flatMap((g) => g.guarantees.map((x) => x.id));

  it("covers every area of host-api/1", () => {
    expect(groups.map((g) => g.group).sort()).toEqual([
      "ai",
      "audit",
      "base",
      "blob",
      "bridges",
      "chat",
      "connectors",
      "database",
      "email",
      "enclave",
      "guests",
      "http",
      "kv",
      "notification",
      "people",
      "queue-schedule",
      "quotas",
      "rate",
      "realtime",
      "search",
      "secrets",
      "settings",
      "sms",
      "steps",
      "telemetry",
      "trust",
      "webhook",
      "work",
    ]);
  });

  it("gives every guarantee an id of its own, numbered in order within its area", () => {
    expect(new Set(ids).size).toBe(ids.length);
    const byArea = new Map<string, number[]>();
    for (const id of ids) {
      const [, area, n] = id.split("-");
      byArea.set(area ?? "", [...(byArea.get(area ?? "") ?? []), Number(n)]);
    }
    for (const numbers of byArea.values()) expect(numbers).toEqual(numbers.map((_, i) => i + 1));
  });
});

describe("mismatches", () => {
  it("matches a subset of an object, arrays in full", () => {
    expect(mismatches({ a: 1 }, { a: 1, b: 2 })).toEqual([]);
    expect(mismatches({ a: [1] }, { a: [1, 2] })).toEqual(["/a: expected 1 items, got [1,2]"]);
    expect(mismatches({ a: { b: null } }, { a: { b: 0 } })).toEqual(["/a/b: expected null, got 0"]);
  });

  it("knows placeholders and saved values", () => {
    expect(mismatches({ id: "<string>", x: "<any>" }, { id: "msg_1", x: null })).toEqual([]);
    expect(mismatches({ id: "<string>" }, { id: 1 })).toEqual(["/id: not a string"]);
    expect(mismatches({ id: "$first" }, { id: "msg_1" }, { first: "msg_1" })).toEqual([]);
    expect(mismatches({ x: "<any>" }, {})).toEqual(["/x: missing"]);
  });
});
