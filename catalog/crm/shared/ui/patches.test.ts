import { expect, test } from "vitest";

import { patched } from "./patches.ts";

const rows = ["a", "b", "c"].map((id) => ({ id, stage: 1 }));
const ids = (list: { id: string }[]) => list.map((r) => r.id).join("");

test("moves a row above another one, or to the end, with its new fields", () => {
  const up = patched(rows, [{ ids: new Set(["c"]), set: { stage: 2 }, before: "a" }]);
  expect(ids(up)).toBe("cab");
  expect(up[0]).toEqual({ id: "c", stage: 2 });
  expect(ids(patched(rows, [{ ids: new Set(["a"]), before: null }]))).toBe("bca");
});

test("several patches follow each other, and one about other rows changes nothing", () => {
  const patches = [
    { ids: new Set(["b"]), gone: true },
    { ids: new Set(["a"]), set: { stage: 3 } },
    { ids: new Set(["x"]), gone: true },
  ];
  expect(patched(rows, patches)).toEqual([
    { id: "a", stage: 3 },
    { id: "c", stage: 1 },
  ]);
});
