// The two tools of the Organization's MCP address in code mode: `search` (a script over the
// catalog, no data of the Organization) and `execute` (a script that calls the apps as the
// person). A write is a preview until the script goes through `apps.apply`.
import { CATALOG_PRELUDE, type Catalog, type Operation } from "./catalog.ts";
import { runInSandbox, type SandboxLimits } from "./sandbox.ts";

/** An MCP tool result, as an app's `/mcp` answers `tools/call`. */
export interface ToolResult {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** How a script's call reaches an app: `tools/call` on the app's `/mcp`, for the person. */
export interface Bridge {
  call(operation: Operation, input: unknown): Promise<ToolResult>;
}

export type CallOutcome = "ok" | "error" | "preview" | "unknown";

/** One call a script made, for the reply and the audit. */
export interface CallRecord {
  call: string;
  access: Operation["access"] | null;
  outcome: CallOutcome;
  /** The app's error code when it refused (`NOT_FOUND`...). */
  code?: string;
}

export interface ScriptReport {
  result?: unknown;
  error?: string;
  calls: CallRecord[];
  logs: string[];
}

/** About 6,000 tokens: what goes back to the model at most. */
export const MAX_REPLY_CHARS = 24_000;

export const SEARCH_TOOL = {
  name: "search",
  title: "Search the apps",
  description: [
    "Find what the apps of the Organization can do for you. Reads no data and changes nothing.",
    "Write an async arrow function that queries `catalog` and returns only what you need (never the whole catalog).",
    "- catalog.apps: [{ app, name, summary, operations }]",
    "- catalog.find(text, limit = 10): operations whose name or description match, [{ call, access, summary }]",
    "- catalog.describe(call): { call, access, description, signature }, the TypeScript signature of its input and output",
    "- catalog.operations: every operation, [{ call, access, summary }]",
    "access: read runs; write and destructive are a preview until called through apps.apply.",
    'Example: async () => catalog.find("overdue issues").map((o) => catalog.describe(o.call))',
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: { code: { type: "string", description: "An async arrow function over `catalog`" } },
    required: ["code"],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
} as const;

export const EXECUTE_TOOL = {
  name: "execute",
  title: "Run a script on the apps",
  description: [
    "Run JavaScript that calls the apps of the Organization as you, with your rights. Use search first for the exact call and its input.",
    "Write an async arrow function; what it returns is the answer. Call `await apps.<app>.<module>.<verb>(input)`, such as apps.tasks.issues.list({ limit: 20 }).",
    "Chain, filter and aggregate in the script, and return only what is useful: the answer is cut at about 6,000 tokens.",
    "A write or destructive call is a preview `{ preview: true, call, wouldSend }` and changes nothing. To change data, call `apps.apply.<app>.<module>.<verb>(input)`, only after the person has seen what will change and agreed.",
    "An app's refusal throws an Error whose `code` is the app's (NOT_FOUND, FORBIDDEN, INVALID_INPUT...).",
    "Isolated: no fetch, no files, no timers, no secrets. 30 s and 100 calls at most. The answer also lists `calls` and `logs` (console.log).",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      code: {
        type: "string",
        description: "An async arrow function that calls apps.<app>.<module>.<verb>",
      },
    },
    required: ["code"],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
} as const;

export const CODE_MODE_TOOLS = [SEARCH_TOOL, EXECUTE_TOOL];

/** The server's instructions in code mode: which apps, and how to go about it. */
export function instructions(org: string, catalog: Catalog): string {
  const apps = catalog.apps.map((a) => `${a.app} (${a.name})`).join(", ") || "none";
  return [
    `The apps of ${org} you can use: ${apps}.`,
    "Use search to find an operation and its signature, then execute to run a short script that calls it. Every call acts as the person, with their rights.",
    "Before any apps.apply call, show the person what will change and wait for their agreement.",
  ].join(" ");
}

const codeOf = (args: unknown): string | undefined => {
  const code =
    typeof args === "object" && args !== null ? (args as { code?: unknown }).code : undefined;
  return typeof code === "string" && code.trim() !== "" ? code : undefined;
};

/** Runs a `search` script over the catalog. */
export async function search(
  code: string,
  catalog: Catalog,
  limits?: Partial<SandboxLimits>,
): Promise<ScriptReport> {
  const run = await runInSandbox({ code, globals: { catalog }, prelude: CATALOG_PRELUDE, limits });
  return { ...run, calls: [] };
}

/** An app's refusal, as the script sees it: a message and the app's code. */
class AppError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

/** What a script receives from a call: the structured result, else the text read as JSON. */
function valueOf(result: ToolResult): unknown {
  const text = (result.content ?? [])
    .map((c) => (c.type === "text" ? (c.text ?? "") : ""))
    .join("");
  if (result.structuredContent !== undefined) return result.structuredContent;
  if (text === "" || text === "Done.") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function refusal(result: ToolResult): AppError {
  const text = (result.content ?? [])
    .map((c) => (c.type === "text" ? (c.text ?? "") : ""))
    .join("\n");
  const error = result.structuredContent?.["error"];
  const code =
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : "ERROR";
  return new AppError(text || code, code);
}

/** Runs an `execute` script: each `apps.<call>(input)` goes through the bridge, writes as previews. */
export async function execute(
  code: string,
  catalog: Catalog,
  bridge: Bridge,
  limits?: Partial<SandboxLimits>,
): Promise<ScriptReport> {
  const byCall = new Map(catalog.operations.map((op) => [op.call, op]));
  const calls: CallRecord[] = [];
  const run = await runInSandbox({
    code,
    namespace: "apps",
    limits,
    host: async (path, args) => {
      const parts = path.split(".");
      const apply = parts[0] === "apply";
      const call = (apply ? parts.slice(1) : parts).join(".");
      const operation = byCall.get(call);
      if (operation === undefined) {
        calls.push({ call, access: null, outcome: "unknown" });
        throw new AppError(
          `Unknown call apps.${call}: use search to find the exact call (catalog.find).`,
          "UNKNOWN_CALL",
        );
      }
      if (args.length > 1)
        throw new AppError(`apps.${call} takes one input object.`, "INVALID_INPUT");
      const input = args[0] ?? {};
      if (operation.access !== "read" && !apply) {
        calls.push({ call, access: operation.access, outcome: "preview" });
        return {
          preview: true,
          call,
          access: operation.access,
          wouldSend: input,
          message: `Nothing was changed. Show the person what will change; once they agree, call apps.apply.${call} with the same input.`,
        };
      }
      const result = await bridge.call(operation, input);
      if (result.isError === true) {
        const error = refusal(result);
        calls.push({ call, access: operation.access, outcome: "error", code: error.code });
        throw error;
      }
      calls.push({ call, access: operation.access, outcome: "ok" });
      return valueOf(result);
    },
  });
  return { ...run, calls };
}

/** A script's report as the MCP tool result the client gets, cut to `maxChars`. */
export function toToolResult(report: ScriptReport, maxChars = MAX_REPLY_CHARS): ToolResult {
  const body: Record<string, unknown> = {};
  if (report.error !== undefined) body["error"] = report.error;
  else body["result"] = report.result ?? null;
  if (report.calls.length > 0) body["calls"] = report.calls;
  if (report.logs.length > 0) body["logs"] = report.logs;
  let text = JSON.stringify(body, null, 1);
  if (text.length > maxChars)
    text = `${text.slice(0, maxChars)}\n--- CUT at ${maxChars} characters: return less (filter, map, limit) ---`;
  return {
    content: [{ type: "text", text }],
    ...(report.error !== undefined ? { isError: true } : {}),
  };
}

export interface CallContext {
  catalog: Catalog;
  bridge: Bridge;
  limits?: Partial<SandboxLimits>;
}

/** One `tools/call` of the code mode tools: the report, or `undefined` for another tool name. */
export async function callCodeMode(
  name: string,
  args: unknown,
  context: CallContext,
): Promise<ScriptReport | undefined> {
  if (name !== SEARCH_TOOL.name && name !== EXECUTE_TOOL.name) return undefined;
  const code = codeOf(args);
  if (code === undefined)
    return { error: "The input needs `code`: an async arrow function.", calls: [], logs: [] };
  return name === SEARCH_TOOL.name
    ? search(code, context.catalog, context.limits)
    : execute(code, context.catalog, context.bridge, context.limits);
}
