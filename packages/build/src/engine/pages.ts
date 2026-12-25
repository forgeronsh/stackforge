import type { Diagnostic } from "@stackforge/contracts/worker";

/**
 * Where the pages' module goes, under assets/. `/_sf` belongs to the runtime (no page may use
 * it), and every file here has a hash in its name: the runtime caches them for a year.
 */
export const PAGES_DIR = "_sf/pages";

/**
 * What the public address of the app serves of its pages: their own document, and under `pages/`
 * their own module, with no code of the pages for the members. The front doors read it there.
 */
export const PUBLIC_DIR = "_sf/public";

/** A path segment C1 accepts (`BundlePath`): no dot first, no space, nothing hidden. */
const SEGMENT = /^[A-Za-z0-9_@-][A-Za-z0-9._@-]*$/;

/**
 * Why files of public/ cannot go under assets/: a name C1 refuses, a file under `_sf/` (the
 * runtime's), or an index.html when the build writes its own for the pages. SF3009 each.
 */
export function publicProblems(paths: ReadonlyArray<string>, hasPages: boolean): Diagnostic[] {
  const problems: Diagnostic[] = [];
  const add = (path: string, why: string) =>
    problems.push({
      code: "SF3009",
      severity: "error",
      message: `public/${path} cannot go in the bundle: ${why}.`,
      location: {
        path: `public/${path}`,
        line: null,
        column: null,
        end_line: null,
        end_column: null,
      },
    });
  for (const path of paths) {
    if (path.length > 500 || !path.split("/").every((segment) => SEGMENT.test(segment)))
      add(path, "use letters, digits, `.`, `_`, `-` and `@` only, with no dot first");
    else if (path === "_sf" || path.startsWith("_sf/")) add(path, "/_sf belongs to the runtime");
    else if (hasPages && path === "index.html")
      add(path, "the build writes index.html for the pages; put what it needs in a page");
  }
  return problems;
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The document every page path is answered with. `#sf-shell` is the place of the shared shell
 * (the thin bar and the launcher, drawn by `mountPages` with the runtime's data); `#sf-root` is where the page goes.
 */
export function indexHtml(options: {
  title: string;
  script: string;
  styles: string[];
  /** A file of public/ that is the icon of the tab (favicon.svg, favicon.png, favicon.ico). */
  icon?: string;
}): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "  <head>",
    '    <meta charset="utf-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `    <title>${escapeHtml(options.title)}</title>`,
    ...(options.icon ? [`    <link rel="icon" href="${escapeHtml(options.icon)}" />`] : []),
    ...options.styles.map((href) => `    <link rel="stylesheet" href="${escapeHtml(href)}" />`),
    `    <script type="module" src="${escapeHtml(options.script)}"></script>`,
    "  </head>",
    "  <body>",
    '    <div id="sf-shell" data-stackforge-shell></div>',
    '    <div id="sf-root"></div>',
    "  </body>",
    "</html>",
    "",
  ].join("\n");
}

/** The icon of the tab, when public/ has one. */
export function iconOf(publicPaths: ReadonlyArray<string>): string | undefined {
  const found = ["favicon.svg", "favicon.png", "favicon.ico"].find((n) => publicPaths.includes(n));
  return found ? `/${found}` : undefined;
}
