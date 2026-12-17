import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { bundleOnce } from "./rolldown.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("inlines a stylesheet's @import and copies the files its url() points at", async () => {
  const root = mkdtempSync(join(tmpdir(), "sf-css-"));
  dirs.push(root);
  mkdirSync(join(root, "kit/fonts"), { recursive: true });
  writeFileSync(join(root, "kit/fonts/Sans.otf"), "font bytes");
  writeFileSync(
    join(root, "kit/tokens.css"),
    '@font-face { font-family: Sans; src: url("./fonts/Sans.otf"); }\n:root { --ink: #111; }',
  );
  writeFileSync(
    join(root, "kit/styles.css"),
    '@import "./tokens.css";\n@import "./tokens.css";\n.a { background: url(/logo.svg); }',
  );
  writeFileSync(join(root, "entry.ts"), 'import "./kit/styles.css";\nexport const x = 1;');
  const out = join(root, "out");
  const written = await bundleOnce({
    projectRoot: root,
    input: join(root, "entry.ts"),
    outDir: out,
    fileName: "app-[hash].js",
    sourcemap: false,
    minify: false,
    platform: "browser",
  });
  const css = written.find((name) => name.endsWith(".css"));
  const font = readdirSync(out).find((name) => name.endsWith(".otf"));
  expect(font).toMatch(/^Sans-.+\.otf$/);
  const text = readFileSync(join(out, css ?? ""), "utf8");
  expect(text).not.toContain("@import");
  expect(text).toContain(`url("./${font}")`);
  expect(text).toContain("url(/logo.svg)");
  // Imported twice, inlined once.
  expect(text.match(/--ink/g)).toHaveLength(1);
  expect(readFileSync(join(out, font ?? ""), "utf8")).toBe("font bytes");
});

it("fails the build when a stylesheet imports a file that does not exist", async () => {
  const root = mkdtempSync(join(tmpdir(), "sf-css-"));
  dirs.push(root);
  writeFileSync(join(root, "styles.css"), '@import "./gone/missing.css";\n.a { color: red; }');
  writeFileSync(join(root, "entry.ts"), 'import "./styles.css";\nexport const x = 1;');
  await expect(
    bundleOnce({
      projectRoot: root,
      input: join(root, "entry.ts"),
      outDir: join(root, "out"),
      fileName: "app-[hash].js",
      sourcemap: false,
      minify: false,
      platform: "browser",
    }),
  ).rejects.toThrow(/missing\.css is imported but does not exist/);
});
