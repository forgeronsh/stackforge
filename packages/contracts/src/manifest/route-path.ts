/*
 * The paths of an app's `route()`: `/deals.csv`, `/planning/:key.ics`, `/files/*`. A `:name` takes
 * one segment, with what may follow it after a dot; a final `*` takes the rest, as the param `*`.
 * The app's server and the front doors read them the same way (`fixtures/route-paths.json`; the
 * Rust door is in crates/sf-front/src/routes.rs).
 */

const STATIC = "[A-Za-z0-9._~-]+";
const PARAM = String.raw`:[A-Za-z][A-Za-z0-9_]*(?:\.${STATIC})?`;
const SEGMENT = `(?:${STATIC}|${PARAM})`;

/** What a route may declare as its path. */
export const ROUTE_PATH = new RegExp(`^/(?:${SEGMENT}(?:/${SEGMENT})*(?:/\\*)?|\\*)?$`);

/** Where the build lists the paths that answer a GET, under `assets/`: the front doors read it. */
export const ROUTES_FILE = "_sf/routes.json";

const split = (path: string): string[] => path.split("/").filter((s) => s !== "");

/** `:key.ics` is the param `key` and what follows it, `.ics`. */
function paramOf(segment: string): { name: string; rest: string } | null {
  const [, name, rest = ""] = /^:([A-Za-z][A-Za-z0-9_]*)(\..+)?$/.exec(segment) ?? [];
  return name === undefined ? null : { name, rest };
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** The params of `pathname` under `path`, or null when the path does not take it. */
export function matchRoutePath(path: string, pathname: string): Record<string, string> | null {
  const segments = split(path);
  const parts = split(pathname);
  const params: Record<string, string> = {};
  for (const [i, segment] of segments.entries()) {
    if (segment === "*") {
      params["*"] = parts.slice(i).map(decoded).join("/");
      return params;
    }
    const part = parts[i];
    if (part === undefined) return null;
    const param = paramOf(segment);
    if (param === null) {
      if (segment !== decoded(part)) return null;
    } else {
      if (!part.endsWith(param.rest) || part.length === param.rest.length) return null;
      params[param.name] = decoded(part.slice(0, part.length - param.rest.length));
    }
  }
  return parts.length === segments.length ? params : null;
}

/** 4 for a fixed segment, 3 for a param with an ending, 2 for a param, 1 for `*`. */
const weight = (segment: string): number => {
  if (segment === "*") return 1;
  const param = paramOf(segment);
  return param === null ? 4 : param.rest === "" ? 2 : 3;
};

/** Sorts the most precise path first: `/deals/export` before `/deals/:id` before `/deals/*`. */
export function compareRoutePaths(a: string, b: string): number {
  const [left, right] = [split(a).map(weight), split(b).map(weight)];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const by = (right[i] ?? 0) - (left[i] ?? 0);
    if (by !== 0) return by;
  }
  return 0;
}

/** Whether some address answers to both paths. A page's `:id` may hold any character. */
export function routePathsMeet(a: string, b: string): boolean {
  const [left, right] = [split(a), split(b)];
  for (let i = 0; ; i += 1) {
    const [x, y] = [left[i], right[i]];
    if (x === "*" || y === "*") return true;
    if (x === undefined || y === undefined) return x === y;
    if (!segmentsMeet(x, y)) return false;
  }
}

function segmentsMeet(x: string, y: string): boolean {
  const [a, b] = [paramOf(x), paramOf(y)];
  if (a === null && b === null) return x === y;
  if (a !== null && b !== null) return a.rest.endsWith(b.rest) || b.rest.endsWith(a.rest);
  const [fixed, param] = a === null ? [x, b!] : [y, a];
  return fixed.endsWith(param.rest) && fixed.length > param.rest.length;
}
