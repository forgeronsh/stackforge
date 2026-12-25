import { describe, expect, it } from "vitest";

import { servePublicPage, underBase } from "./assets.ts";

describe("an index.html under a path of the Organization's address", () => {
  it("moves its own paths under it and names it for the SDK", () => {
    const html =
      '<html><head><link rel="stylesheet" href="/_sf/pages/app.css" /><script type="module" src="/_sf/pages/app.js"></script><link href="//cdn.test/x" /></head></html>';
    expect(underBase(html, "/admin")).toBe(
      '<html><head><meta name="stackforge-base" content="/admin"><link rel="stylesheet" href="/admin/_sf/pages/app.css" /><script type="module" src="/admin/_sf/pages/app.js"></script><link href="//cdn.test/x" /></head></html>',
    );
  });
});

describe("the pages open to anyone, at the public address", () => {
  const files: Record<string, string> = {
    "index.html": "members",
    "_sf/pages/app-1.js": "members' code",
    "_sf/public/index.html": "public",
    "_sf/public/pages/app-2.js": "public code",
    "logo.svg": "logo",
  };
  const reader = {
    index: async () => Object.fromEntries(Object.keys(files).map((path) => [path, "sha256:00"])),
    file: async (_digest: string, path: string) => new TextEncoder().encode(files[path]),
  };
  const get = async (path: string, method = "GET") => {
    const request = new Request(`https://site-public-acme.test${path}`, { method });
    return servePublicPage(request, path, "sha256:d", ["/book/:day", "site.send"], reader);
  };

  it("are served with their own module", async () => {
    const page = await get("/book/monday");
    expect(await page?.text()).toBe("public");
    expect(page?.headers.get("cache-control")).toBe("no-cache");
    const module = await get("/_sf/public/pages/app-2.js");
    expect(await module?.text()).toBe("public code");
    expect(module?.headers.get("cache-control")).toContain("immutable");
  });

  it("show in a frame of the sites listed, when declared so", async () => {
    const open = ["/book/:day", "/book/form", "embed:/book/form"];
    const policy = async (path: string, sites: string[], headers = {}) => {
      const request = new Request(`https://site-public-acme.test${path}`, { headers });
      const page = await servePublicPage(request, path, "sha256:d", open, reader, sites);
      return [page?.status, page?.headers.get("content-security-policy")];
    };
    const shop = ["https://shop.example"];
    const own = "frame-ancestors 'self'";
    expect(await policy("/book/form", shop)).toEqual([200, `${own} https://shop.example`]);
    expect(await policy("/book/form", [])).toEqual([200, own]);
    expect(await policy("/book/monday", shop)).toEqual([200, own]);
    // A list that changed reaches the browsers that keep the page.
    expect(await policy("/book/form", shop, { "if-none-match": '"00"' })).toEqual([
      304,
      `${own} https://shop.example`,
    ]);
  });

  it("are the only ones there", async () => {
    for (const path of [
      "/",
      "/book",
      "/index.html",
      "/logo.svg",
      "/_sf/pages/app-1.js",
      "/_sf/public/none.js",
      "/_sf/public/%2e%2e/pages/app-1.js",
      "/_sf/public/..%2Fpages/app-1.js",
    ])
      expect([path, await get(path)]).toEqual([path, null]);
    expect(await get("/book/monday", "POST")).toBeNull();
  });
});
