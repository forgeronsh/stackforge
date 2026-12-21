// Stackforge uses only the faces of @forgeron/font. This test reads every stylesheet and page of
// packages, catalog, apps and the CSS embedded by the crates (sf-serve) and fails when a font-family (or a --font-*, --ui, --mono, --px variable) names another
// face: Geist, Inter, Forgeron Sans and the rest are out. Generic fallbacks are allowed.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const SKIP = new Set(["node_modules", "dist", ".astro", ".moon", ".wrangler", "target", "reports"]);
const EXTENSIONS = /\.(css|tsx|astro|html)$|^(?:kit|console)-css\.ts$/;

const OURS = new Set(["forgeron text", "forgeron pixel", "forgeron pixel mono"]);
const FALLBACKS = new Set([
  "monospace",
  "sans-serif",
  "serif",
  "system-ui",
  "ui-sans-serif",
  "ui-monospace",
  "ui-serif",
  "-apple-system",
  "sf mono",
  "menlo",
  "consolas",
  "segoe ui",
  "roboto",
  "inherit",
  "initial",
  "unset",
  "revert",
]);

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name)) return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : EXTENSIONS.test(entry.name) ? [path] : [];
  });
}

/** The families named by the font declarations of a source, with the line they sit on. */
export function families(source: string): { name: string; line: number }[] {
  const declaration =
    /(?:font-family|--font-[\w-]+|--ui|--mono|--px)\s*:\s*([^;}\n]+)|fontFamily\s*:\s*("[^"]*"|'[^']*'|`[^`]*`)/g;
  const found: { name: string; line: number }[] = [];
  for (const match of source.matchAll(declaration)) {
    const line = source.slice(0, match.index).split("\n").length;
    const value = (match[1] ?? match[2] ?? "").replace(/var\([^)]*\)/g, "");
    for (const part of value.split(",")) {
      const name = part.replace(/[\\"'`]|!important/g, "").trim();
      if (name && !name.startsWith("{")) found.push({ name, line });
    }
  }
  return found;
}

describe("font families", () => {
  it("recognises a face that is not ours", () => {
    const bad = families('a { font-family: "Geist", Inter, sans-serif; }').map((f) => f.name);
    expect(bad).toEqual(["Geist", "Inter", "sans-serif"]);
  });

  it("names only Forgeron Text, Forgeron Pixel, Forgeron Pixel Mono and generic fallbacks", () => {
    const wrong: string[] = [];
    for (const dir of ["packages", "catalog", "apps", "crates"]) {
      for (const file of walk(join(root, dir))) {
        for (const { name, line } of families(readFileSync(file, "utf8"))) {
          const key = name.toLowerCase();
          if (!OURS.has(key) && !FALLBACKS.has(key)) {
            wrong.push(`${relative(root, file)}:${line} ${name}`);
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
