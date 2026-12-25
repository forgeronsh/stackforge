import { describe, expect, it } from "vitest";

import { searchAnswerOf, searchLimits } from "./index.ts";

describe("the answer of an app's search", () => {
  it("keeps a result as given, and cuts what is too long", () => {
    const hit = { title: "Label printer", path: "/issues/OPS-142", detail: "OPS-142" };
    expect(searchAnswerOf({ hits: [hit] })).toEqual({ hits: [hit], more: false });
    const long = searchAnswerOf({
      hits: Array.from({ length: 30 }, () => ({ title: "a".repeat(900), path: "/" })),
    });
    expect(long?.hits).toHaveLength(searchLimits.hits);
    expect(long?.hits[0]?.title).toHaveLength(searchLimits.title);
    expect(long?.more).toBe(true);
  });

  it("refuses an address outside the app", () => {
    for (const path of ["https://evil.test", "//evil.test", "/\\evil.test", "issues", ""])
      expect(searchAnswerOf({ hits: [{ title: "x", path }] }), path).toBeNull();
  });

  it("refuses anything that is not a search answer", () => {
    for (const other of [null, "text", [], { rows: [] }]) expect(searchAnswerOf(other)).toBeNull();
  });
});
