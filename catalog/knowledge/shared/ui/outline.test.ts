import { expect, test } from "vitest";

import { outline, type Line } from "./outline.ts";

const page = (id: string, more: Partial<Line> = {}): Line => ({
  ...{ id, title: id, spaceId: "sp", parentId: null, position: 0, ownerId: "ada" },
  ...more,
});
const ids = (pages: Line[]) => pages.map((p) => p.id);

test("the menu holds each page once, in order", () => {
  const all = [
    page("b", { position: 2 }),
    page("a", { position: 1 }),
    page("a1", { parentId: "a" }),
    page("mine", { spaceId: null }),
    page("given", { spaceId: null, ownerId: "bob" }),
    page("closed", { spaceId: "other", ownerId: "bob" }),
    page("orphan", { parentId: "a draft of someone", position: 3 }),
  ];
  const tree = outline(all, new Set(["sp"]), "ada");
  expect(ids(tree.top("sp"))).toEqual(["a", "b", "orphan"]);
  expect(ids(tree.under("a"))).toEqual(["a1"]);
  expect(ids(tree.own)).toEqual(["mine"]);
  expect(ids(tree.shared)).toEqual(["given", "closed"]);
  expect(ids(tree.above("a1"))).toEqual(["a"]);
});
