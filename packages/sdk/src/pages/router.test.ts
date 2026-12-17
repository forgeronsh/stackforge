import { describe, expect, it } from "vitest";

import { compile, href, match } from "./router.ts";

const routes = compile(
  ["/", "/notes", "/notes/:id", "/notes/new", "/files/*", "/a/:x/b"].map((path) => ({
    path,
    value: path,
  })),
);
const open = (pathname: string) => {
  const found = match(routes, pathname);
  return found && { page: found.route.value, params: found.params };
};

describe("the router of the pages", () => {
  it("opens the most specific page, whatever the order of the declarations", () => {
    expect(open("/")).toEqual({ page: "/", params: {} });
    expect(open("/notes/")).toEqual({ page: "/notes", params: {} });
    expect(open("/notes/new")).toEqual({ page: "/notes/new", params: {} });
    expect(open("/notes/n%201")).toEqual({ page: "/notes/:id", params: { id: "n 1" } });
    expect(open("/a/1/b")).toEqual({ page: "/a/:x/b", params: { x: "1" } });
  });

  it("gives the rest of the path to a final *", () => {
    expect(open("/files/a/b%20c.txt")).toEqual({ page: "/files/*", params: { "*": "a/b c.txt" } });
    expect(open("/files")).toEqual({ page: "/files/*", params: { "*": "" } });
  });

  it("opens nothing for a path no page declares", () => {
    expect(open("/notes/1/edit")).toBeUndefined();
    expect(open("/a/1")).toBeUndefined();
  });

  it("fills a path with its params", () => {
    expect(href("/notes/:id", { id: "n 1" })).toBe("/notes/n%201");
    expect(href("/")).toBe("/");
    expect(href("/files/*", { "*": "a/b" })).toBe("/files/a/b");
    expect(() => href("/notes/:id")).toThrow(/no value for :id/);
  });
});
