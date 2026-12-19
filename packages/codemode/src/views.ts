// The views of the Organization's MCP address: what apps show in the conversation (MCP Apps,
// SEP-1865). Two tools the assistant picks, `forgeron_show` for a card in the chat and
// `forgeron_open` for a panel beside it, and two the view itself calls (`forgeron_view_source`
// gives the sealed file, `forgeron_call` runs an operation as the person). One loader per kind
// (ui://forgeron/card, ui://forgeron/panel) is the resource every show or open names, because a
// tool names its resource before it knows which app's view the assistant will choose.
import type { ToolResult } from "./tools.ts";

export const CARD_URI = "ui://forgeron/card";
export const PANEL_URI = "ui://forgeron/panel";
export const UI_MIME = "text/html;profile=mcp-app";
/** The extension a client declares to say it draws MCP Apps. */
export const UI_EXTENSION = "io.modelcontextprotocol/ui";

/** One line of an app's `assets/_sf/views/index.json`. */
export interface ViewEntry {
  name: string;
  kind: "card" | "panel";
  title: string;
  description: string;
  access: string;
}

/** The views of an app the person may open, by the app's slug. */
export interface AppViews {
  app: string;
  name: string;
  views: ViewEntry[];
}

/** Reads `index.json` as the build writes it; nothing readable is no views. */
export function parseViewIndex(text: string): ViewEntry[] {
  try {
    const found = JSON.parse(text) as { format?: unknown; views?: unknown };
    if (found.format !== "stackforge.views/1" || !Array.isArray(found.views)) return [];
    return found.views.filter(
      (v): v is ViewEntry =>
        typeof v === "object" &&
        v !== null &&
        typeof (v as ViewEntry).name === "string" &&
        ((v as ViewEntry).kind === "card" || (v as ViewEntry).kind === "panel") &&
        typeof (v as ViewEntry).access === "string",
    );
  } catch {
    return [];
  }
}

const viewInput = {
  type: "object",
  properties: {
    app: { type: "string", description: "The app, as the instructions name it" },
    view: { type: "string", description: "The view of that app" },
    params: {
      type: "object",
      description: "What the view needs, such as { key: 'OPS-142' }; see the view's line",
      additionalProperties: true,
    },
  },
  required: ["app", "view"],
  additionalProperties: false,
} as const;

const shown = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** `_meta` of a tool that opens a resource: the standard key and the one older clients read. */
const meta = (uri: string, extra: Record<string, unknown> = {}) => ({
  ui: { resourceUri: uri, visibility: ["model", "app"], ...extra },
  "ui/resourceUri": uri,
});

export const SHOW_TOOL = {
  name: "forgeron_show",
  title: "Show an app card",
  description: [
    "Show a card of an app in the conversation: an issue, a deal, a draft, with its buttons, drawn by the app itself.",
    "Use it when the person should see and act on one thing more than read about it. The instructions list the views by app.",
    "Returns at once; the card loads the data as the person, with their rights.",
  ].join(" "),
  inputSchema: viewInput,
  annotations: shown,
  _meta: meta(CARD_URI),
} as const;

export const OPEN_TOOL = {
  name: "forgeron_open",
  title: "Open an app panel",
  description: [
    "Open an app panel beside the conversation: a board, a list, an editor, to work in while talking.",
    "Use it for a screen the person keeps open, and forgeron_show for one thing in the chat.",
    "The instructions list the views by app.",
  ].join(" "),
  inputSchema: viewInput,
  annotations: shown,
  _meta: meta(PANEL_URI),
} as const;

export const VIEW_SOURCE_TOOL = {
  name: "forgeron_view_source",
  title: "Load a view",
  description: "For the card or panel itself: the sealed file of a view. Not for the assistant.",
  inputSchema: viewInput,
  annotations: shown,
  _meta: { ui: { visibility: ["app"] } },
} as const;

export const CALL_TOOL = {
  name: "forgeron_call",
  title: "Run an operation for a view",
  description:
    "For the card or panel itself: runs a query or action of its app as the person. Not for the assistant.",
  inputSchema: {
    type: "object",
    properties: {
      app: { type: "string" },
      operation: { type: "string", description: "`module.verb`, such as issues.list" },
      input: { type: "object", additionalProperties: true },
    },
    required: ["app", "operation"],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  _meta: { ui: { visibility: ["app"] } },
} as const;

export const VIEW_TOOLS = [SHOW_TOOL, OPEN_TOOL, VIEW_SOURCE_TOOL, CALL_TOOL] as const;

/** What `forgeron_show` and `forgeron_open` put in `structuredContent`: what the loader needs. */
export function shownResult(
  kind: "card" | "panel",
  app: string,
  view: ViewEntry,
  params: Record<string, unknown>,
): ToolResult {
  const verb = kind === "card" ? "Showing" : "Opened";
  return {
    content: [{ type: "text", text: `${verb} ${view.title} (${app}). The person sees it now.` }],
    structuredContent: { app, view: view.name, params },
  };
}

/** The views, by app, as the instructions say them: one line each, params named in the text. */
export function viewsInstructions(apps: ReadonlyArray<AppViews>): string {
  const lines = apps.flatMap((a) =>
    a.views.map((v) => `- ${a.app} / ${v.name} (${v.kind}): ${v.title}. ${v.description}`),
  );
  if (lines.length === 0) return "";
  return [
    "Views: forgeron_show draws a card in the chat, forgeron_open a panel beside it. Pass app, view and params.",
    ...lines,
  ].join("\n");
}

/**
 * The loader a host shows first. It does the handshake, waits for the tool's result, asks for the
 * view's sealed file (`forgeron_view_source`), and replaces itself with it, handing over what it
 * learned in `window.__FORGERON_INIT__`. A view is a full document with its own script, so the
 * host's resource stays one small file for every app.
 */
export function loaderHtml(kind: "card" | "panel"): string {
  const script = `
(function () {
  var parent = window.parent, next = 1, waiting = {}, resultAt = null, onResult = null;
  function send(m) { parent.postMessage(m, "*"); }
  function ask(method, params) {
    return new Promise(function (ok, no) {
      var id = next++;
      waiting[id] = { ok: ok, no: no };
      send({ jsonrpc: "2.0", id: id, method: method, params: params });
    });
  }
  function say(text) {
    var p = document.createElement("p");
    p.setAttribute("role", "alert");
    p.style.cssText = "font:14px system-ui,sans-serif;padding:16px;color:#555";
    p.textContent = text;
    document.body.replaceChildren(p);
  }
  window.addEventListener("message", function (e) {
    if (e.source !== parent) return;
    var m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.method) {
      if (m.method === "ui/notifications/tool-result") {
        if (onResult) onResult(m.params); else resultAt = m.params;
      }
      if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, result: {} });
      return;
    }
    var w = waiting[m.id];
    if (!w) return;
    delete waiting[m.id];
    if (m.error) w.no(new Error(m.error.message || "refused")); else w.ok(m.result);
  });
  function result() {
    return new Promise(function (ok) {
      if (resultAt) ok(resultAt); else onResult = ok;
    });
  }
  ask("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: "forgeron-${kind}", version: "1.0.0" },
    appCapabilities: {}
  }).then(function (init) {
    send({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
    return result().then(function (r) {
      var s = r && r.structuredContent;
      if (!s || !s.app || !s.view) throw new Error(
        (r && r.content && r.content[0] && r.content[0].text) || "Nothing to show.");
      return ask("tools/call", { name: "forgeron_view_source", arguments: { app: s.app, view: s.view } })
        .then(function (src) {
          var html = src && src.structuredContent && src.structuredContent.html;
          if (src && src.isError || typeof html !== "string") throw new Error(
            (src && src.content && src.content[0] && src.content[0].text) || "The view did not load.");
          var boot = "window.__FORGERON_INIT__=" + JSON.stringify({
            app: s.app, view: s.view, params: s.params || {}, hostContext: init && init.hostContext || {}
          }).replace(/</g, "\\\\u003c") + ";";
          window.__FORGERON_INIT__ = JSON.parse(JSON.stringify({
            app: s.app, view: s.view, params: s.params || {}, hostContext: init && init.hostContext || {}
          }));
          document.open();
          document.write(html.replace("<head>", "<head><script>" + boot + "<\\/script>"));
          document.close();
        });
    });
  }).catch(function (error) { say(error && error.message || "This could not be shown."); });
})();`;
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>Forgeron ${kind}</title></head>`,
    "<body>",
    `<script>${script}</script>`,
    "</body></html>",
    "",
  ].join("\n");
}
