/**
 * An app's pages and public files on Forgeron Cloud (P2-04): the `assets/` of its bundle, kept
 * by bundle digest beside its code, and served by the front door with the rules of the Local
 * Runtime's front (crates/sf-front, assets.rs):
 *
 *  1. `/api`, `/mcp`, `/cli`, `/__stackforge` go to the app;
 *  2. so does a GET or HEAD at the path of a `route()` of the app (`_sf/routes.json`);
 *  3. a GET or HEAD of a file the bundle has answers with it (`/` and `dir/` give index.html);
 *  4. a navigation (`Sec-Fetch-Mode: navigate`, or a GET that accepts HTML) gets index.html;
 *  5. anything else goes to the app.
 *
 * `/_sf/pages/*` (hashed names) are cached a year; the rest is revalidated by ETag (the file's
 * digest in bundle.json). No page of another address may show an app's page in a frame, but for the `embed` pages
 * at its public address, for the sites an admin listed.
 */
import { BUNDLE_INDEX, BundleSchema, bundleDigest } from "@stackforge/contracts/bundle";
import { compareRoutePaths, matchRoutePath, ROUTES_FILE } from "@stackforge/contracts/manifest";
import { frameAncestors } from "./http.ts";

import type { BackupStore } from "./backup.ts";

/** The files of one version's `assets/`: path (without `assets/`) to its `sha256:` digest. */
type AssetIndex = Record<string, string>;

const hex = (digest: string) => digest.replace(/^sha256:/, "");
const assetIndexKey = (digest: string) => `assets/${hex(digest)}/index.json`;
const assetKey = (digest: string, path: string) => `assets/${hex(digest)}/files/${path}`;

const decoder = new TextDecoder();

/**
 * Keeps the `assets/` of a bundle by its digest, once: every file, then the index that says
 * they are there. Gives the bundle's digest, or `null` for files that are not an app bundle.
 */
export async function keepAssets(
  store: BackupStore,
  files: ReadonlyMap<string, Uint8Array>,
): Promise<string | null> {
  const parsed = BundleSchema.safeParse(
    JSON.parse(decoder.decode(files.get(BUNDLE_INDEX) ?? new TextEncoder().encode("null"))),
  );
  if (!parsed.success || parsed.data.kind !== "app") return null;
  const digest = await bundleDigest(parsed.data);
  if ((await store.get(assetIndexKey(digest))) !== null) return digest;
  const index: AssetIndex = {};
  for (const file of parsed.data.files) {
    if (!file.path.startsWith("assets/")) continue;
    const bytes = files.get(file.path);
    if (bytes === undefined) continue;
    const path = file.path.slice("assets/".length);
    await store.put(assetKey(digest, path), new Uint8Array(bytes));
    index[path] = file.digest;
  }
  await store.put(assetIndexKey(digest), new TextEncoder().encode(JSON.stringify(index)));
  return digest;
}

/** Whether the assets of `digest` are kept. */
export async function hasAssets(store: BackupStore, digest: string): Promise<boolean> {
  return (await store.get(assetIndexKey(digest))) !== null;
}

/** How the door reads one version's assets. */
export interface AssetReader {
  index(digest: string): Promise<AssetIndex | null>;
  file(digest: string, path: string): Promise<Uint8Array<ArrayBuffer> | null>;
}

/** An asset reader over a store, its indexes remembered (a digest's files never change). */
const indexes = new Map<string, AssetIndex>();

export function storeAssets(store: BackupStore): AssetReader {
  return {
    async index(digest) {
      const known = indexes.get(digest);
      if (known !== undefined) return known;
      const bytes = await store.get(assetIndexKey(digest));
      if (bytes === null) return null;
      const index = JSON.parse(decoder.decode(bytes)) as AssetIndex;
      if (indexes.size > 200) indexes.clear();
      indexes.set(digest, index);
      return index;
    },
    file: (digest, path) => store.get(assetKey(digest, path)),
  };
}

/** The paths of each version's routes that answer a GET, remembered as the indexes are. */
const routes = new Map<string, string[]>();

async function routesOf(digest: string, index: AssetIndex, reader: AssetReader): Promise<string[]> {
  if (!(ROUTES_FILE in index)) return [];
  const known = routes.get(digest);
  if (known !== undefined) return known;
  const bytes = await reader.file(digest, ROUTES_FILE);
  if (bytes === null) return [];
  const paths = JSON.parse(decoder.decode(bytes)) as string[];
  if (routes.size > 200) routes.clear();
  routes.set(digest, paths);
  return paths;
}

const APP_PATHS = ["/api", "/mcp", "/cli", "/__stackforge"];

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  map: "application/json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  txt: "text/plain; charset=utf-8",
  woff: "font/woff",
  woff2: "font/woff2",
  otf: "font/otf",
  ttf: "font/ttf",
  wasm: "application/wasm",
  webmanifest: "application/manifest+json",
  xml: "application/xml",
  pdf: "application/pdf",
};

const typeOf = (path: string) =>
  TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";

/** The file a path names in the index, `/` and `dir/` as their index.html. */
function fileOf(pathname: string, index: AssetIndex): string | null {
  let path: string;
  try {
    path = decodeURIComponent(pathname).replace(/^\/+/, "");
  } catch {
    return null;
  }
  if (path.split("/").some((part) => part === ".." || part === ".")) return null;
  if (path === "" || path.endsWith("/")) path = `${path}index.html`;
  return path in index ? path : null;
}

/**
 * The index.html of an app that lives under `base` (`/admin`): its own absolute paths go under
 * it, and `<meta name="stackforge-base">` tells the SDK's router and calls (pages/base.ts).
 */
export function underBase(html: string, base: string): string {
  const moved = html.replace(/(\s(?:src|href)=")\/(?!\/)/g, `$1${base}/`);
  const meta = `<meta name="stackforge-base" content="${base}">`;
  return /<head[^>]*>/i.test(moved)
    ? moved.replace(/<head[^>]*>/i, (head) => `${head}${meta}`)
    : `${meta}${moved}`;
}

/**
 * Answers `request` with a file of the version `digest` when the rules say a file answers;
 * `null` when the app does.
 */
export async function serveAsset(
  request: Request,
  url: URL,
  digest: string | null,
  reader: AssetReader | undefined,
  base = "",
): Promise<Response | null> {
  if (digest === null || reader === undefined) return null;
  if (APP_PATHS.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`))) return null;
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const index = await reader.index(digest);
  if (index === null) return null;
  const answered = await routesOf(digest, index, reader);
  if (answered.some((path) => matchRoutePath(path, url.pathname) !== null)) return null;
  let path = fileOf(url.pathname, index);
  if (path === null) {
    const navigation =
      request.headers.get("sec-fetch-mode") === "navigate" ||
      (request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html"));
    if (!navigation || !("index.html" in index)) return null;
    path = "index.html";
  }
  return fileResponse(request, digest, index, path, reader, base);
}

/** Where the build puts what the public address serves of the pages open to anyone. */
const PUBLIC_DIR = "_sf/public/";

/**
 * Answers at the public address of the app with the pages it opens to anyone: a part of them, or
 * the document of the page at this path. `null` when the app answers.
 */
export async function servePublicPage(
  request: Request,
  pathname: string,
  digest: string | null,
  open: readonly string[],
  reader: AssetReader | undefined,
  /** The sites that may show its `embed` pages in a frame. */
  sites: readonly string[] = [],
): Promise<Response | null> {
  if (digest === null || reader === undefined) return null;
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const isPart = pathname.startsWith(`/${PUBLIC_DIR}`);
  const pages = open.filter((target) => target.startsWith("/"));
  const [page] = pages
    .filter((path) => matchRoutePath(path, pathname) !== null)
    .sort(compareRoutePaths);
  if (!isPart && page === undefined) return null;
  const index = await reader.index(digest);
  if (index === null) return null;
  const path = isPart ? fileOf(pathname, index) : `${PUBLIC_DIR}index.html`;
  // A path decoded to a file outside of it is not public.
  if (path === null || !path.startsWith(PUBLIC_DIR) || !(path in index)) return null;
  const framed = !isPart && open.includes(`embed:${page}`);
  return fileResponse(request, digest, index, path, reader, "", framed ? sites : []);
}

async function fileResponse(
  request: Request,
  digest: string,
  index: AssetIndex,
  path: string,
  reader: AssetReader,
  base = "",
  sites: readonly string[] = [],
): Promise<Response | null> {
  // Under a path of the Organization's address, index.html names it (see `underBase`).
  const rewrite = base !== "" && path === "index.html";
  const etag = `"${hex(index[path] ?? "")}${rewrite ? base.replaceAll("/", "-") : ""}"`;
  const headers = new Headers({
    "content-type": typeOf(path),
    etag,
    "cache-control": /^_sf\/(?:public\/)?pages\//.test(path)
      ? "public, max-age=31536000, immutable"
      : "no-cache",
    "x-content-type-options": "nosniff",
  });
  if (path.endsWith(".html")) headers.set("content-security-policy", frameAncestors(sites));
  if (request.headers.get("if-none-match") === etag)
    return new Response(null, { status: 304, headers });
  if (request.method === "HEAD") return new Response(null, { status: 200, headers });
  const bytes = await reader.file(digest, path);
  if (bytes === null) return null;
  if (rewrite)
    return new Response(underBase(decoder.decode(bytes), base), { status: 200, headers });
  return new Response(bytes, { status: 200, headers });
}
