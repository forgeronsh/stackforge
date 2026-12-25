/**
 * The search across an Organization's apps, behind `POST /_sf/search` on each app's address: the
 * query each app publishes as `search` runs as the person, in all of them at once, and each
 * answer leaves as it comes (contracts/search). The same as the Local Runtime's
 * (crates/sf-serve, search.rs).
 */
import {
  SEARCH_PATH,
  SearchInput,
  searchAnswerOf,
  searchLimits,
  type SearchLine,
} from "@stackforge/contracts/search";

import type { BridgeTarget } from "./hosts.ts";
import type { InstalledApp } from "./org.ts";

export { SEARCH_PATH };

/** An app a search asks: where it opens, and the query to run in it as the person. */
export interface SearchTarget {
  installed: InstalledApp;
  target: BridgeTarget;
}

export type AskApp = (target: BridgeTarget, request: Request) => Promise<Response>;

/** The JSON of an answer, `null` past the bound. */
async function bounded(response: Response): Promise<unknown> {
  if (response.body === null) return null;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for await (const part of response.body as unknown as AsyncIterable<Uint8Array<ArrayBuffer>>) {
    size += part.byteLength;
    if (size > searchLimits.answer_bytes) return null;
    parts.push(part);
  }
  return JSON.parse(await new Blob(parts).text());
}

async function askOne(
  { installed, target }: SearchTarget,
  input: SearchInput,
  origin: string,
  ask: AskApp,
): Promise<SearchLine> {
  const failed: SearchLine = { app: installed.slug, failed: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), searchLimits.app_ms);
  });
  const answer = ask(
    target,
    new Request(`https://bridge.internal/api/${target.action}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(input),
    }),
  ).then(async (response) => {
    const body = (await bounded(response)) as { ok?: unknown; result?: unknown } | null;
    return body?.ok === true ? searchAnswerOf(body.result) : null;
  });
  try {
    const found = await Promise.race([answer, late]);
    if (found === null) return failed;
    return {
      app: installed.slug,
      hits: found.hits.map((hit) => ({ ...hit, url: `${origin}${hit.path.slice(1)}` })),
      more: found.more === true,
    };
  } catch {
    return failed;
  } finally {
    clearTimeout(timer);
    // Past its time, what it says no longer matters.
    answer.catch(() => undefined);
  }
}

/** The apps asked, then a line per app as it answers. */
export async function searchApps(
  request: Request,
  targets: SearchTarget[],
  addressOf: (app: InstalledApp) => string,
  ask: AskApp,
): Promise<Response> {
  const input = SearchInput.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json(
      {
        ok: false,
        error: {
          code: "BAD_REQUEST",
          message: `Send {"text": "..."}, 1 to ${searchLimits.text} characters.`,
        },
      },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const text = new TextEncoder();
  const write = (line: SearchLine) => writer.write(text.encode(`${JSON.stringify(line)}\n`));
  void Promise.all([
    write({ apps: targets.map((t) => t.installed.slug) }),
    ...targets.map(async (t) => write(await askOne(t, input.data, addressOf(t.installed), ask))),
  ])
    .then(() => writer.close())
    // The person typed on: the page no longer reads.
    .catch(() => undefined);
  return new Response(readable, {
    headers: {
      "content-type": "application/x-ndjson",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
