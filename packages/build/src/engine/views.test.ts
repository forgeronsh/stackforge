import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { sealedView, viewIndex } from "./views.ts";

describe("sealed views", () => {
  it("lists the views sorted by name, with a format", () => {
    const text = viewIndex([
      { name: "b-panel", kind: "panel", title: "B", description: "b", access: "read" },
      { name: "a-card", kind: "card", title: "A", description: "a", access: "read" },
    ]);
    const index = JSON.parse(text) as { format: string; views: { name: string }[] };
    expect(index.format).toBe("stackforge.views/1");
    expect(index.views.map((v) => v.name)).toEqual(["a-card", "b-panel"]);
  });

  it("holds script, styles and fonts in one file, and never ends an element early", async () => {
    const dir = await mkdtemp(join(tmpdir(), "view-"));
    await writeFile(join(dir, "view.js"), 'document.write("</script><b>");');
    await writeFile(
      join(dir, "app.css"),
      '@font-face { src: url("./f-1.woff2"); } a::after { content: "</style>"; }',
    );
    await writeFile(join(dir, "f-1.woff2"), "FONT");
    const html = await sealedView(dir, ["view.js", "app.css", "f-1.woff2"], "My <view>");
    expect(html).toContain("<title>My &#60;view&#62;</title>");
    expect(html).toContain(`url("data:font/woff2;base64,${btoa("FONT")}")`);
    expect(html).not.toContain("./f-1.woff2");
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(html.match(/<\/style>/g)).toHaveLength(1);
    expect(html).not.toMatch(/src="|href="/);
  });
});
