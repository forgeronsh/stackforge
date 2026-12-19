/// <reference lib="dom" />
/*
 * The view's line to the host (MCP Apps, SEP-1865): JSON-RPC 2.0 over `postMessage` to the frame's
 * parent. A view never opens the network (the host's sandbox forbids it): every query and action
 * goes out as `tools/call` of the address's `forgeron_call`, which runs it as the person.
 *
 * The Organization's loader (ui://forgeron/card, ui://forgeron/panel) does the handshake with the
 * host and hands the sealed view what it learned in `window.__FORGERON_INIT__`; a view opened by
 * a host directly does the handshake itself.
 */

import { ApiError, type InputOf, type ResultOf } from "../pages/client.ts";

const PROTOCOL_VERSION = "2026-01-26";

/** What the host told the view: its context, and the tool call that opened it. */
export interface ViewInit {
  /** The app the view belongs to, as the address names it. */
  app: string;
  view: string;
  params: Record<string, unknown>;
  hostContext?: HostContext;
}

export interface HostContext {
  theme?: "light" | "dark";
  displayMode?: "inline" | "fullscreen" | "pip";
  availableDisplayModes?: string[];
  locale?: string;
  [key: string]: unknown;
}

declare global {
  interface Window {
    __FORGERON_INIT__?: ViewInit;
  }
}

type Pending = { resolve(value: unknown): void; reject(error: Error): void };

/** The transport: requests with their replies, and notifications both ways. */
export class Bridge {
  readonly #target: Pick<Window, "postMessage">;
  readonly #pending = new Map<number, Pending>();
  readonly #listeners = new Set<(method: string, params: Record<string, unknown>) => void>();
  #next = 1;

  constructor(target: Pick<Window, "postMessage"> = window.parent) {
    this.#target = target;
    window.addEventListener("message", (event) => this.#receive(event));
  }

  #receive(event: MessageEvent): void {
    if (event.source !== null && event.source !== window.parent && event.source !== this.#target)
      return;
    const message = event.data as {
      id?: number | string;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
      error?: { message?: string };
    } | null;
    if (typeof message !== "object" || message === null) return;
    if (typeof message.method === "string") {
      for (const listener of this.#listeners) listener(message.method, message.params ?? {});
      // A request from the host (a ping, a teardown): answered empty, nothing to do.
      if (message.id !== undefined)
        this.#target.postMessage({ jsonrpc: "2.0", id: message.id, result: {} }, "*");
      return;
    }
    if (typeof message.id !== "number") return;
    const waiting = this.#pending.get(message.id);
    if (waiting === undefined) return;
    this.#pending.delete(message.id);
    if (message.error !== undefined)
      waiting.reject(new Error(message.error.message ?? "The host refused the request."));
    else waiting.resolve(message.result);
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#target.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
    });
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    this.#target.postMessage({ jsonrpc: "2.0", method, params }, "*");
  }

  /** Called for every notification and request the host sends. */
  onMessage(listener: (method: string, params: Record<string, unknown>) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

/** The result of the address's `tools/call`, as a view reads it. */
interface ToolResult {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}

/** `CODE: message` (the first line of an app's error text) as an {@link ApiError}. */
function failure(result: ToolResult): ApiError {
  const text = result.content?.find((c) => c.type === "text")?.text ?? "";
  const structured = result.structuredContent as { error?: { code?: string; message?: string } };
  const code = structured?.error?.code ?? /^([A-Z_]+):/.exec(text)?.[1] ?? "ERROR";
  const message = structured?.error?.message ?? text.split("\n")[0]?.replace(/^[A-Z_]+: /, "");
  return new ApiError(code, message || "The call failed.", code === "FORBIDDEN" ? 403 : 400);
}

/** The value an operation returned: an object comes as structuredContent, the rest as JSON text. */
function valueOf(result: ToolResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = result.content?.find((c) => c.type === "text")?.text ?? "null";
  try {
    return JSON.parse(text);
  } catch {
    return text === "Done." ? null : text;
  }
}

/** Runs an operation of the app through the host, as the person who opened the view. */
export async function callOperation<D = unknown>(
  bridge: Bridge,
  init: Pick<ViewInit, "app">,
  operation: string,
  input: InputOf<D> | undefined,
  signal?: AbortSignal,
): Promise<ResultOf<D>> {
  if (signal?.aborted) throw new DOMException("aborted", "AbortError");
  const result = (await bridge.request("tools/call", {
    name: "forgeron_call",
    arguments: { app: init.app, operation, input: input ?? {} },
  })) as ToolResult;
  if (result.isError === true) throw failure(result);
  return valueOf(result) as ResultOf<D>;
}

/**
 * The view's init: the loader's, or, when a host opened the sealed file directly, what the
 * handshake and the first `tool-result` give.
 */
export async function connect(bridge: Bridge): Promise<ViewInit> {
  if (window.__FORGERON_INIT__ !== undefined) return window.__FORGERON_INIT__;
  const result = (await bridge.request("ui/initialize", {
    protocolVersion: PROTOCOL_VERSION,
    appInfo: { name: "forgeron-view", version: "1.0.0" },
    appCapabilities: {},
  })) as { hostContext?: HostContext };
  const first = new Promise<Record<string, unknown>>((resolve) => {
    const off = bridge.onMessage((method, params) => {
      if (method !== "ui/notifications/tool-result") return;
      off();
      resolve((params["structuredContent"] ?? {}) as Record<string, unknown>);
    });
  });
  bridge.notify("ui/notifications/initialized");
  const data = await first;
  return {
    app: String(data["app"] ?? ""),
    view: String(data["view"] ?? ""),
    params: (data["params"] ?? {}) as Record<string, unknown>,
    ...(result.hostContext ? { hostContext: result.hostContext } : {}),
  };
}
