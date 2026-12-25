import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { compareRoutePaths, matchRoutePath, ROUTE_PATH, routePathsMeet } from "./index.ts";

const cases = JSON.parse(
  readFileSync(new URL("../../../../fixtures/route-paths.json", import.meta.url), "utf8"),
) as { path: string; pathname: string; params: Record<string, string> | null }[];

describe("the paths of routes", () => {
  it.each(cases)("$path takes $pathname: $params", ({ path, pathname, params }) => {
    expect(path).toMatch(ROUTE_PATH);
    expect(matchRoutePath(path, pathname)).toEqual(params);
  });

  it("refuses what is not a path", () => {
    for (const path of ["", "deals", "/deals/", "/a//b", "/*/a", "/:1", "/a b", "/a?b", "/:id-x"])
      expect(path).not.toMatch(ROUTE_PATH);
  });

  it("puts the most precise path first", () => {
    const paths = ["/deals/*", "/deals/:id", "/deals/:id.csv", "/deals/export", "/deals"];
    expect(paths.toSorted(compareRoutePaths)).toEqual([
      "/deals/export",
      "/deals/:id.csv",
      "/deals/:id",
      "/deals/*",
      "/deals",
    ]);
  });

  it("says when two paths answer the same address", () => {
    expect(routePathsMeet("/deals/:id", "/deals/export")).toBe(true);
    expect(routePathsMeet("/deals/:id.csv", "/deals/export")).toBe(false);
    expect(routePathsMeet("/deals/:id.csv", "/deals/:key.txt")).toBe(false);
    expect(routePathsMeet("/deals/:id/x", "/deals/:id")).toBe(false);
    expect(routePathsMeet("/deals/*", "/deals/a/b")).toBe(true);
  });
});
