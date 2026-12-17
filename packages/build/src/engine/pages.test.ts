import { describe, expect, it } from "vitest";

import { iconOf, indexHtml, publicProblems } from "./pages.ts";

describe("public/", () => {
  it("goes in the bundle when C1 accepts its names", () => {
    expect(publicProblems(["favicon.svg", "img/logo@2x.png", "robots.txt"], true)).toEqual([]);
    expect(publicProblems(["index.html"], false)).toEqual([]);
  });

  it("is refused, SF3009, for a bad name, the runtime's /_sf, or an index.html beside pages", () => {
    const problems = publicProblems(["my file.png", "_sf/x.js", "index.html"], true);
    expect(problems.map((p) => [p.code, (p.location as { path?: string } | null)?.path])).toEqual([
      ["SF3009", "public/my file.png"],
      ["SF3009", "public/_sf/x.js"],
      ["SF3009", "public/index.html"],
    ]);
  });

  it("gives the tab its icon", () => {
    expect(iconOf(["a.png", "favicon.png"])).toBe("/favicon.png");
    expect(iconOf(["a.png"])).toBeUndefined();
  });
});

describe("index.html", () => {
  it("has the place of the shell, the root of the page, the module and the stylesheets", () => {
    const html = indexHtml({
      title: 'Deals & "CRM"',
      script: "/_sf/pages/app-1.js",
      styles: ["/_sf/pages/app-2.css"],
      icon: "/favicon.svg",
    });
    expect(html).toContain("<title>Deals &#38; &#34;CRM&#34;</title>");
    expect(html).toContain('<script type="module" src="/_sf/pages/app-1.js"></script>');
    expect(html).toContain('<link rel="stylesheet" href="/_sf/pages/app-2.css" />');
    expect(html).toContain('<link rel="icon" href="/favicon.svg" />');
    expect(html.indexOf('id="sf-shell"')).toBeLessThan(html.indexOf('id="sf-root"'));
  });
});
