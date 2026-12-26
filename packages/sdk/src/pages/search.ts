/// <reference lib="dom" />
/*
 * The search across the apps of the Organization, from a page: the front door asks every app the
 * person may open (`POST /_sf/search`, contracts/search) and sends each one's results as they
 * come. The kit's search window (`@stackforge/ui/search`) draws them.
 */
import { SEARCH_PATH, type SearchHit, type SearchLine } from "@stackforge/contracts/search";

import { withBase } from "./base.ts";

/** A result: its page in the app that gave it (`path`), and that page's whole address. */
export type FoundHit = SearchHit & { url: string };

/** What one app answered; `failed` when it did not, in time or at all. */
export interface AppAnswer {
  /** The app, as the launcher names it (`tasks`). */
  app: string;
  hits: FoundHit[];
  /** It has more than what was asked for. */
  more: boolean;
  failed: boolean;
}

export interface SearchAppsOptions {
  /** Results of each app, 1 to 20; default 8. */
  limit?: number;
  signal?: AbortSignal;
  /** The apps asked, before any answers. */
  onApps?: (apps: string[]) => void;
  onAnswer: (answer: AppAnswer) => void;
}

/** Looks for `text` in every app the person may open; ends once all have answered. */
export async function searchApps(
  text: string,
  options: SearchAppsOptions,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const response = await fetcher(withBase(SEARCH_PATH), {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", "x-stackforge-request": "1" },
    body: JSON.stringify({ text, limit: options.limit ?? 8 }),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok || response.body === null) throw new Error("The search did not answer.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) if (line !== "") tell(JSON.parse(line) as SearchLine, options);
    if (done) return;
  }
}

function tell(line: SearchLine, options: SearchAppsOptions): void {
  if ("apps" in line) options.onApps?.(line.apps);
  else if ("failed" in line)
    options.onAnswer({ app: line.app, hits: [], more: false, failed: true });
  else options.onAnswer({ ...line, failed: false });
}
