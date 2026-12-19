import { describe, expect, it } from "vitest";

import { underBase } from "./assets.ts";

describe("an index.html under a path of the Organization's address", () => {
  it("moves its own paths under it and names it for the SDK", () => {
    const html =
      '<html><head><link rel="stylesheet" href="/_sf/pages/app.css" /><script type="module" src="/_sf/pages/app.js"></script><link href="//cdn.test/x" /></head></html>';
    expect(underBase(html, "/admin")).toBe(
      '<html><head><meta name="stackforge-base" content="/admin"><link rel="stylesheet" href="/admin/_sf/pages/app.css" /><script type="module" src="/admin/_sf/pages/app.js"></script><link href="//cdn.test/x" /></head></html>',
    );
  });
});
