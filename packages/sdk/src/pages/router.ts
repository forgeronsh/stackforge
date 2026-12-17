/*
 * The routes of an app's pages, in the browser. A page declares its path in code (no file-based
 * routing): `/`, `/notes`, `/notes/:id`, `/files/*`. A `:name` segment takes one segment, a final
 * `*` takes the rest (as the param `*`). The most specific path wins: static segments before
 * params, params before `*`, so `/notes/new` beats `/notes/:id` whatever the order of the files.
 */

export interface Route<T> {
  readonly path: string;
  readonly value: T;
}

export interface Match<T> {
  readonly route: Route<T>;
  readonly params: Record<string, string>;
}

interface Compiled<T> {
  route: Route<T>;
  segments: string[];
  rank: number[];
}

const split = (path: string): string[] => path.split("/").filter((s) => s !== "");

/** A segment's weight: 3 for a static one, 2 for `:param`, 1 for `*`. */
const weight = (segment: string): number => (segment === "*" ? 1 : segment.startsWith(":") ? 2 : 3);

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Routes sorted from the most specific to the least, ready for {@link match}. */
export function compile<T>(routes: ReadonlyArray<Route<T>>): ReadonlyArray<Compiled<T>> {
  return routes
    .map((route) => {
      const segments = split(route.path);
      return { route, segments, rank: segments.map(weight) };
    })
    .sort((a, b) => compare(a.rank, b.rank));
}

/** The page a pathname opens, with its params decoded; `undefined` when none fits. */
export function match<T>(
  compiled: ReadonlyArray<Compiled<T>>,
  pathname: string,
): Match<T> | undefined {
  const parts = split(pathname);
  for (const { route, segments } of compiled) {
    const params = matchSegments(segments, parts);
    if (params) return { route, params };
  }
  return undefined;
}

function matchSegments(segments: string[], parts: string[]): Record<string, string> | undefined {
  const params: Record<string, string> = {};
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i] as string;
    if (segment === "*" && i === segments.length - 1) {
      params["*"] = parts.slice(i).map(decode).join("/");
      return params;
    }
    const part = parts[i];
    if (part === undefined) return undefined;
    if (segment.startsWith(":")) params[segment.slice(1)] = decode(part);
    else if (segment !== part) return undefined;
  }
  return parts.length === segments.length ? params : undefined;
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** A path with its params filled in: `href("/notes/:id", { id: "n 1" })` is `/notes/n%201`. */
export function href(path: string, params: Record<string, string | number> = {}): string {
  const filled = split(path).map((segment) => {
    if (segment === "*") return String(params["*"] ?? "");
    if (!segment.startsWith(":")) return segment;
    const value = params[segment.slice(1)];
    if (value === undefined) throw new Error(`href: no value for ${segment} in ${path}`);
    return encodeURIComponent(String(value));
  });
  return `/${filled.filter((s) => s !== "").join("/")}`;
}
