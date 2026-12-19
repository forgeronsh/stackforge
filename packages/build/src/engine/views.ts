import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Where the sealed views go, under assets/. `/_sf` belongs to the runtime, like the pages'
 * module: the files are read by the Organization's MCP address, never served to a browser tab.
 */
export const VIEWS_DIR = "_sf/views";

/** One line of `assets/_sf/views/index.json`: what the address needs to list and gate a view. */
export interface ViewEntry {
  name: string;
  kind: "card" | "panel";
  title: string;
  description: string;
  access: string;
}

const VIEW_INDEX_FORMAT = "stackforge.views/1";

/** The index of the sealed views, stable: sorted by name, two spaces. */
export function viewIndex(entries: ReadonlyArray<ViewEntry>): string {
  const views = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return `${JSON.stringify({ format: VIEW_INDEX_FORMAT, views }, null, 2)}\n`;
}

const MIME: Record<string, string> = {
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  svg: "image/svg+xml",
  png: "image/png",
  webp: "image/webp",
};

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * One HTML file that holds everything the view runs: the stylesheet inline (every `url()` a
 * package ships, such as a font, as a data URL), then the module inline. The host loads it in a
 * sandbox that opens no network, so nothing may be fetched.
 */
export async function sealedView(
  dir: string,
  written: ReadonlyArray<string>,
  title: string,
): Promise<string> {
  const scriptName = written.find((name) => name.endsWith(".js"));
  if (scriptName === undefined) throw new Error("the view bundle wrote no module");
  const script = await readFile(join(dir, scriptName), "utf8");
  let css = "";
  for (const name of written.filter((n) => n.endsWith(".css"))) {
    let text = await readFile(join(dir, name), "utf8");
    for (const match of [...text.matchAll(/url\(\s*["']?\.\/([^"')]+)["']?\s*\)/g)]) {
      const file = match[1] ?? "";
      const type = MIME[file.split(".").pop()?.toLowerCase() ?? ""];
      if (type === undefined) continue;
      const data = (await readFile(join(dir, file))).toString("base64");
      text = text.replace(match[0], () => `url("data:${type};base64,${data}")`);
    }
    css += `${text}\n`;
  }
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${escapeHtml(title)}</title>`,
    // `</style` and `</script` would end the element early: break the sequence, same text.
    `<style>${css.replaceAll("</style", "<\\/style")}</style>`,
    "</head>",
    '<body><div id="sf-view"></div>',
    `<script type="module">${script.replaceAll("</script", "<\\/script")}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
