import { expect, test } from "vitest";

import { Page, type PageRow } from "./page.entity.ts";

const page = (id: string, more: Partial<PageRow> = {}): PageRow =>
  Page.create({
    id,
    spaceId: "sp_1",
    parentId: null,
    position: 1024,
    title: id,
    ownerId: "p_ada",
    status: "published",
    requestedBy: null,
    verifiedBy: null,
    verifiedUntil: null,
    locked: false,
    collection: null,
    tag: null,
    editedAt: new Date("2027-01-01"),
    editedBy: "p_ada",
    ...more,
  });

test("a page is late once the day it was vouched for has passed", () => {
  const until = new Date("2027-06-01");
  const verified = page("a", { verifiedBy: "p_ada", verifiedUntil: until });
  expect(Page.isLate(verified, new Date("2027-05-31"))).toBe(false);
  expect(Page.isLate(verified, until)).toBe(true);
  expect(Page.isLate(Page.unpublished(verified), until)).toBe(false);
  expect(Page.isLate(page("a"), until)).toBe(false);
});

test("a branch is the page and everything under it", () => {
  const all = [page("a"), page("b", { parentId: "a" }), page("c", { parentId: "b" }), page("d")];
  expect(Page.branch(all[0]!, all)).toEqual(["a", "b", "c"]);
  expect(Page.branch(all[3]!, all)).toEqual(["d"]);
});

test("a page goes last, first or between two others", () => {
  const near = [page("a", { position: 10 }), page("b", { position: 20 })];
  const moved = page("x");
  expect(Page.placeAmong(moved, near, null)).toBe(20 + 1024);
  expect(Page.placeAmong(moved, near, "b")).toBe(15);
  expect(Page.placeAmong(moved, near, "a")).toBeLessThan(10);
  expect(Page.placeAmong(moved, [], null)).toBe(1024);
  const tight = [page("a", { position: 1 }), page("b", { position: 1 + 1e-9 })];
  expect(Page.placeAmong(moved, tight, "b")).toBeNull();
});
