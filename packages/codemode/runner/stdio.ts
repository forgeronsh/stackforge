// The code mode runner of the Rust server (sf-serve): JSON lines on stdin and stdout, several
// scripts at a time, each in its own QuickJS context. The server holds the person's rights and
// talks to the apps; the runner only runs scripts, and asks the server for each call.
//
// server → runner  {"op":"run","id":1,"tool":"search"|"execute","code":"...","apps":[AppTools...]}
// runner → server  {"op":"call","id":1,"seq":0,"app":"tasks","tool":"issues_list","arguments":{...}}
// server → runner  {"op":"answer","id":1,"seq":0,"result":{ToolResult}}
// runner → server  {"op":"done","id":1,"result":{ToolResult},"calls":[CallRecord...]}
// At start, the runner writes {"op":"ready","tools":[the two tool definitions],"views":{tools,mime,card,panel}}.
//
// Bundled into one file with QuickJS inside (bun run codemode-runner), which sf-serve embeds.
import { createInterface } from "node:readline";

import {
  buildCatalog,
  callCodeMode,
  CARD_URI,
  CODE_MODE_TOOLS,
  PANEL_URI,
  UI_MIME,
  VIEW_TOOLS,
  loadSandbox,
  loaderHtml,
  toToolResult,
  type AppTools,
  type ToolResult,
} from "../src/index.ts";

type Incoming =
  | { op: "run"; id: number; tool: string; code?: unknown; apps?: AppTools[] }
  | { op: "answer"; id: number; seq: number; result: ToolResult };

const waiting = new Map<string, (result: ToolResult) => void>();
const write = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);

async function run(message: Extract<Incoming, { op: "run" }>) {
  const catalog = buildCatalog(Array.isArray(message.apps) ? message.apps : []);
  let seq = 0;
  const bridge = {
    call: (operation: { app: string; tool: string }, input: unknown) =>
      new Promise<ToolResult>((resolve) => {
        const n = seq++;
        waiting.set(`${message.id}:${n}`, resolve);
        write({
          op: "call",
          id: message.id,
          seq: n,
          app: operation.app,
          tool: operation.tool,
          arguments: input,
        });
      }),
  };
  const report = (await callCodeMode(
    message.tool,
    { code: message.code },
    { catalog, bridge },
  )) ?? {
    error: `Unknown tool ${message.tool}.`,
    calls: [],
    logs: [],
  };
  // Calls still waiting (the script ended or timed out first) are dropped.
  for (const key of [...waiting.keys()]) if (key.startsWith(`${message.id}:`)) waiting.delete(key);
  write({
    op: "done",
    id: message.id,
    result: toToolResult(report),
    calls: report.calls,
    ...(report.error === undefined ? {} : { error: report.error }),
  });
}

await loadSandbox();
// The views' tools and the two loaders, so that the Rust server answers as the Cloud address does.
write({
  op: "ready",
  tools: CODE_MODE_TOOLS,
  views: {
    tools: VIEW_TOOLS,
    mime: UI_MIME,
    card: { uri: CARD_URI, html: loaderHtml("card") },
    panel: { uri: PANEL_URI, html: loaderHtml("panel") },
  },
});

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  let message: Incoming;
  try {
    message = JSON.parse(line) as Incoming;
  } catch {
    return;
  }
  if (message.op === "run") {
    void run(message).catch((error: unknown) =>
      write({
        op: "done",
        id: message.id,
        result: toToolResult({ error: String(error), calls: [], logs: [] }),
        calls: [],
        error: String(error),
      }),
    );
  } else if (message.op === "answer") {
    const key = `${message.id}:${message.seq}`;
    waiting.get(key)?.(message.result);
    waiting.delete(key);
  }
});
lines.on("close", () => process.exit(0));
