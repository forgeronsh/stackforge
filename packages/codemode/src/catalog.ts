// The catalog: what the apps a person may open can do, built from each app's MCP tool list (the
// app has already kept only the tools the person's levels allow). One operation per tool, named
// `<app>.<module>.<verb>` as the app's own actions are, with a short summary for `find` and a
// TypeScript signature for `describe`.
import { schemaToTs } from "./schema-ts.ts";

/** A tool as an app's `/mcp` lists it (MCP `Tool`). */
export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

/** One app behind the address, with the tools it lists for the person. */
export interface AppTools {
  /** The app's label in the Organization (`tasks`): the first part of every call. */
  app: string;
  name?: string;
  summary?: string;
  tools: McpTool[];
}

/**
 * read: runs. write: a preview unless the script goes through `apps.apply`. destructive: the
 * same, and the `execute` tool tells the client to ask the person (deletions, `confirm` actions).
 */
export type Access = "read" | "write" | "destructive";

export interface Operation {
  /** `tasks.issues.list`: what the script calls, after `apps.`. */
  call: string;
  app: string;
  /** The app's tool name (`issues_list`), for the bridge. */
  tool: string;
  access: Access;
  /** The first sentence of the description. */
  summary: string;
  description: string;
  /** The TypeScript signature `describe` gives. */
  signature: string;
}

export interface CatalogApp {
  app: string;
  name: string;
  summary: string;
  operations: number;
}

export interface Catalog {
  apps: CatalogApp[];
  operations: Operation[];
}

/**
 * `issues_markRead` in Tasks → `tasks.issues.markRead`: the SDK names a tool by its operation, `_`
 * for `.`. A module named as its app is not said twice: `notes_list` in Notes → `notes.list`.
 */
export const callOf = (app: string, tool: string): string => {
  const operation = tool.replaceAll("_", ".");
  return operation.startsWith(`${app}.`) ? operation : `${app}.${operation}`;
};

export const accessOf = (tool: McpTool): Access =>
  tool.annotations?.readOnlyHint === true
    ? "read"
    : tool.annotations?.destructiveHint === true
      ? "destructive"
      : "write";

const firstSentence = (text: string): string => {
  const end = text.search(/\.(\s|$)/);
  return (end === -1 ? text : text.slice(0, end + 1)).trim();
};

/** The signature of one operation, as `describe` shows it. */
export function signatureOf(call: string, tool: McpTool): string {
  const input = tool.inputSchema === undefined ? "{}" : schemaToTs(tool.inputSchema);
  const output = tool.outputSchema === undefined ? "unknown" : schemaToTs(tool.outputSchema);
  const doc = tool.description ? `/** ${tool.description.replaceAll("*/", "* /")} */\n` : "";
  const empty = input === "{}" || input === "Record<string, unknown>";
  return `${doc}${call}(input${empty ? "?" : ""}: ${input}): Promise<${output}>;`;
}

export function buildCatalog(apps: AppTools[]): Catalog {
  const operations: Operation[] = [];
  const list: CatalogApp[] = [];
  const taken = new Set<string>();
  for (const entry of apps) {
    let count = 0;
    for (const tool of entry.tools) {
      if (typeof tool.name !== "string" || tool.name === "") continue;
      let call = callOf(entry.app, tool.name);
      // Two tools that would read the same (`notes.list` and `notes_notes_list`): the long form.
      if (taken.has(call)) call = `${entry.app}.${tool.name.replaceAll("_", ".")}`;
      if (taken.has(call)) continue;
      taken.add(call);
      const description = (tool.description ?? tool.title ?? "").trim();
      operations.push({
        call,
        app: entry.app,
        tool: tool.name,
        access: accessOf(tool),
        summary: firstSentence(description),
        description,
        signature: signatureOf(call, tool),
      });
      count += 1;
    }
    list.push({
      app: entry.app,
      name: entry.name ?? entry.app,
      summary: entry.summary ?? "",
      operations: count,
    });
  }
  operations.sort((a, b) => a.call.localeCompare(b.call));
  return { apps: list, operations };
}

// The helpers of `search`, run inside the sandbox over the `catalog` global (plain data): find a
// few operations by words, describe one, list the apps. Written in JavaScript for QuickJS.
export const CATALOG_PRELUDE = `
(() => {
  const data = globalThis.catalog;
  // A light stemmer: "assigned", "assigning", "assigns" all read "assign".
  const stem = (w) => {
    for (const end of ["ing", "ed", "es", "s"])
      if (w.length > end.length + 3 && w.endsWith(end)) return w.slice(0, -end.length);
    return w;
  };
  // The words a person uses for what operations are named otherwise.
  const SAME = { write: ["create", "edit"], add: ["create"], new: ["create"], make: ["create"], remove: ["delete", "trash", "archive"], show: ["get", "list"], find: ["list", "get", "search"], read: ["get", "list"], change: ["update", "edit"], late: ["due"], overdue: ["due"] };
  const words = (text) =>
    String(text)
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1)
      .map(stem);
  const STOP = new Set(["the", "and", "for", "with", "to", "of", "in", "on", "an", "or", "by", "me", "my", "is", "it", "as", "at", "be", "all", "from", "that", "this", "one", "its"]);
  const terms = (text) => words(text).filter((w) => !STOP.has(w));
  const index = data.operations.map((op) => ({ op, name: new Set(terms(op.call)), text: new Set(terms(op.description)) }));
  // A word found in every operation ('issue' in an issue tracker) tells little: weigh by rarity.
  const df = new Map();
  for (const e of index) for (const w of new Set([...e.name, ...e.text])) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = (w) => Math.log(1 + index.length / (df.get(w) ?? 0.5));
  // Exact word, the start of a word ('assign' in 'assignee'), or a word inside it ('due' in 'overdue').
  const match = (set, w) => {
    if (set.has(w)) return { w, part: 1 };
    for (const x of set) {
      if (w.length > 2 && x.startsWith(w)) return { w: x, part: 0.8 };
      if (x.length > 2 && w.includes(x)) return { w: x, part: 0.5 };
    }
    return undefined;
  };
  const short = (op) => ({ call: op.call, access: op.access, summary: op.summary });
  globalThis.catalog = {
    apps: data.apps,
    operations: data.operations.map(short),
    find(text, limit = 10) {
      const asked = [...new Set(terms(text).flatMap((w) => [w, ...(SAME[w] ?? [])]))];
      if (asked.length === 0) return [];
      const score = (e) =>
        asked.reduce((s, w) => {
          const n = match(e.name, w);
          const t = match(e.text, w);
          return s + (n ? 3 * n.part * idf(n.w) : 0) + (t ? t.part * idf(t.w) : 0);
        }, 0);
      return index
        .map((e) => ({ e, score: score(e) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.e.op.call.localeCompare(b.e.op.call))
        .slice(0, limit)
        .map((x) => short(x.e.op));
    },
    describe(call) {
      const op = data.operations.find((o) => o.call === call || o.call === "apps." + call);
      if (!op) throw new Error("No operation " + call + ": use catalog.find or catalog.operations.");
      return { call: op.call, access: op.access, description: op.description, signature: op.signature };
    },
  };
})();
`;
