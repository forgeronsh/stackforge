import { z } from "zod";

/*
 * The search across the apps of an Organization. An app joins it by publishing a query under the
 * name `search` in its bridges (major 1), with SearchInput and SearchOutput as its input and
 * output. A page asks `POST /_sf/search` on its own address; the platform runs that query in
 * each app the person may open, as that person, so that an app only ever gives what it would
 * show them. Nothing is copied or indexed outside the apps.
 *
 * The answer is a stream of JSON lines ({@link SearchLine}): the apps asked, then the results of
 * each one as it answers, so that a slow app holds back nobody.
 */

/** Where a page asks, on the app's own address (a base like `/admin` before it). */
export const SEARCH_PATH = "/_sf/search";
/** The name an app publishes its search under, in `bridges.provides`. */
export const SEARCH_OPERATION = "search";
export const SEARCH_MAJOR = 1;

export const searchLimits = {
  /** Characters a person may type. */
  text: 200,
  /** Results of one app. */
  hits: 20,
  /** How long an app has to answer. */
  app_ms: 4000,
  /** The largest answer of one app. */
  answer_bytes: 256 * 1024,
  /** What is kept of each part of a result; past it, it is cut. */
  title: 200,
  excerpt: 400,
  detail: 60,
  path: 1000,
} as const;

/** What the platform sends to an app's `search`. */
export const SearchInput = z.object({
  /** What the person typed. */
  text: z.string().trim().min(1).max(searchLimits.text),
  /** Results wanted, the best first. */
  limit: z.int().min(1).max(searchLimits.hits).default(8),
});

export type SearchInput = z.infer<typeof SearchInput>;

/** The families of status the kit draws a mark for. */
export const SearchStatus = z.enum(["backlog", "todo", "progress", "review", "done", "canceled"]);

/** One result, as an app gives it. */
export const SearchHit = z.object({
  title: z.string(),
  /** The page of the app that shows it: `/issues/OPS-142`. */
  path: z.string().regex(/^\/(?![/\\])/),
  /** One line under the title: the words around the one found, or a few facts. */
  excerpt: z.string().optional(),
  /** A short fact at the end of the row: a key, a date. */
  detail: z.string().optional(),
  /** Draws the mark of a status before the title, instead of the app's. */
  status: SearchStatus.optional(),
  /** Found only by allowing typing mistakes (`approximate` of a table's search). */
  approximate: z.boolean().optional(),
});
export type SearchHit = z.infer<typeof SearchHit>;

export const SearchOutput = z.object({
  hits: z.array(SearchHit),
  /** There are more than what was asked for. */
  more: z.boolean().optional(),
});
export type SearchOutput = z.infer<typeof SearchOutput>;

/** A line of the platform's answer. `apps` and `app` are address labels, as in the launcher. */
export type SearchLine =
  | { apps: string[] }
  | { app: string; hits: (SearchHit & { url: string })[]; more: boolean }
  /** The app did not answer in time, or answered something else. */
  | { app: string; failed: true };

const cut = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/** What an app answered, checked and bounded; `null` when it is not a search answer. */
export function searchAnswerOf(result: unknown): SearchOutput | null {
  const read = SearchOutput.safeParse(result);
  if (!read.success) return null;
  const { hits, more } = read.data;
  return {
    hits: hits
      .filter((hit) => hit.path.length <= searchLimits.path)
      .slice(0, searchLimits.hits)
      .map((hit) => ({
        ...hit,
        title: cut(hit.title, searchLimits.title),
        ...(hit.excerpt === undefined ? {} : { excerpt: cut(hit.excerpt, searchLimits.excerpt) }),
        ...(hit.detail === undefined ? {} : { detail: cut(hit.detail, searchLimits.detail) }),
      })),
    more: more === true || hits.length > searchLimits.hits,
  };
}
