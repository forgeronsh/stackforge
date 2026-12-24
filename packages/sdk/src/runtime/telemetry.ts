import {
  TELEMETRY_LIMITS,
  type AppError,
  type AppSpan,
  type LogLine,
  type TelemetryBatch,
} from "@stackforge/contracts/host-api";

import { StackforgeError, isStackforgeError } from "../errors.ts";
import type { HostTransport } from "./host.ts";

/*
 * What a run of the app says of itself: its log lines, spans, counters and the error it did not
 * expect, sent to the host in one call once the answer is ready (`telemetry.write`). The host
 * keeps them with what it saw of the run: `stackforge logs`, `errors` and `metrics` read them.
 */

export interface LogEntry {
  level: "debug" | "info" | "warn" | "error";
  message: string;
  at: string;
  requestId: string;
  fields: Record<string, unknown>;
}

/** Lines waiting before a long run sends them without waiting for its end. */
const EARLY = 200;

const METHODS = ["debug", "info", "log", "warn", "error"] as const;
type Method = (typeof METHODS)[number];
/** The console as it was before the app's lines were caught, once they are. */
let original: Pick<Console, Method> | undefined;
/** Prints for real: what the SDK itself has to say. */
const say = (method: Method, ...args: unknown[]) => (original ?? console)[method](...args);

const cut = (text: string, max: number = TELEMETRY_LIMITS.text_bytes) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/** A value of the app as JSON: an error with its message, a date as ISO, no cycle, no function. */
export function plain(value: unknown, seen: readonly object[] = []): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (value === undefined) return null;
  if (typeof value !== "object") return String(value);
  if (seen.includes(value) || seen.length > 8) return "[…]";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const inside = [...seen, value];
  if (isStackforgeError(value)) return plain(value.toJSON(), inside);
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (value instanceof Uint8Array) return `[${value.length} bytes]`;
  if (value instanceof Map) return plain(Object.fromEntries(value), inside);
  if (Array.isArray(value) || value instanceof Set)
    return [...value].slice(0, 100).map((item) => plain(item, inside));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, plain(item, inside)] as const),
  );
}

/** An unexpected error as the host groups them: its type, message and stack, causes included. */
function appError(error: unknown): AppError {
  if (!(error instanceof Error)) return { type: "Error", message: cut(String(error)) };
  let stack = error.stack ?? "";
  for (let cause = error.cause, n = 0; cause instanceof Error && n < 3; cause = cause.cause, n += 1)
    stack += `\nCaused by: ${cause.stack ?? `${cause.name}: ${cause.message}`}`;
  return {
    type: cut(error.name || "Error", 128),
    message: cut(error.message),
    ...(stack === "" ? {} : { stack: cut(stack) }),
  };
}

/** Whether the app expected this error: a refusal is an answer, a fault of the code is not. */
const unexpected = (error: unknown): boolean =>
  !(error instanceof StackforgeError || isStackforgeError(error)) ||
  (error as StackforgeError).code === "INTERNAL";

/** Where a run's log goes: the engine writes in it, a test reads it. */
export interface RunSink {
  log(entry: LogEntry): void;
  span(span: AppSpan): void;
  count(name: string, n: number): void;
}

export interface RecorderOptions {
  transport: HostTransport;
  requestId: string;
  ticket?: string;
  /** Prints each line too: the terminal of `stackforge dev`, the log of a server. */
  echo: boolean;
}

/** The log of one run, kept until it is sent. */
export class RunRecorder implements RunSink {
  readonly #options: RecorderOptions;
  #lines: LogLine[] = [];
  #spans: AppSpan[] = [];
  #counts: Record<string, number> = {};
  #error: AppError | undefined;
  #sending: Promise<void> = Promise.resolve();

  constructor(options: RecorderOptions) {
    this.#options = options;
  }

  get requestId(): string {
    return this.#options.requestId;
  }

  log(entry: LogEntry): void {
    if (this.#options.echo) print(entry);
    this.#add(entry);
  }

  #add(entry: LogEntry): void {
    const fields = plain(entry.fields) as Record<string, never>;
    this.#lines.push({
      level: entry.level,
      message: cut(entry.message),
      at: entry.at,
      ...(Object.keys(fields).length === 0 ? {} : { fields }),
    });
    if (this.#lines.length >= EARLY) void this.flush();
  }

  /** What the app printed itself (`console.log`), kept as a line, and printed as it asked. */
  printed(level: LogEntry["level"], method: Method, args: readonly unknown[]): void {
    if (this.#options.echo) say(method, ...args);
    const { message, fields } = lineOf(args);
    this.#add({
      level,
      message,
      at: new Date().toISOString(),
      requestId: this.#options.requestId,
      fields,
    });
  }

  span(span: AppSpan): void {
    this.#spans.push({ ...span, name: cut(span.name || "span", 128) });
    if (this.#spans.length >= EARLY) void this.flush();
  }

  count(name: string, n: number): void {
    this.#counts[name] = (this.#counts[name] ?? 0) + n;
  }

  /**
   * What ended the run. A refusal the app chose is a line of its log, so that whoever reads a 409
   * knows why; anything else is an error to fix, grouped with the same ones.
   */
  fail(error: unknown): void {
    if (!unexpected(error)) {
      const { code, message, status } = error as StackforgeError;
      const level = status >= 500 ? "error" : "info";
      this.#add({
        level,
        message: `${code}: ${message}`,
        at: new Date().toISOString(),
        requestId: this.#options.requestId,
        fields: {},
      });
      return;
    }
    this.#error ??= appError(error);
    // Always printed: whoever runs the server sees a fault even when the host is gone.
    say(
      "log",
      JSON.stringify({
        kind: "log",
        level: "error",
        message: "Unhandled error.",
        requestId: this.#options.requestId,
        error: this.#error,
      }),
    );
  }

  /** Sends what waits. Never throws: a log that cannot be kept is printed instead. */
  flush(): Promise<void> {
    const batch = this.#take();
    if (batch === null) return this.#sending;
    this.#sending = this.#sending.then(async () => {
      try {
        const { transport, requestId, ticket } = this.#options;
        const reply = await transport.call({
          op: "telemetry.write",
          resource: null,
          args: batch,
          ctx: { request_id: requestId, ...(ticket === undefined ? {} : { ticket }) },
        });
        if (reply.ok) return;
      } catch {
        // The host is gone: below.
      }
      // An older host, or none: the lines are at least printed, once.
      if (!this.#options.echo)
        for (const line of batch.lines)
          print({ ...line, requestId: this.#options.requestId, fields: line.fields ?? {} });
    });
    return this.#sending;
  }

  #take(): TelemetryBatch | null {
    const names = Object.keys(this.#counts);
    if (this.#lines.length + this.#spans.length + names.length === 0 && this.#error === undefined)
      return null;
    const batch: TelemetryBatch = {
      lines: this.#lines,
      spans: this.#spans,
      counts: this.#counts,
      ...(this.#error === undefined ? {} : { error: this.#error }),
    };
    this.#lines = [];
    this.#spans = [];
    this.#counts = {};
    this.#error = undefined;
    return batch;
  }
}

/** One line as JSON on the terminal, as every line of an app was before the host kept them. */
export function print(entry: LogEntry): void {
  say("log", JSON.stringify({ kind: "log", ...entry, fields: plain(entry.fields) }));
}

/** The SDK's own lines (a delivery in dev, a Trust decision): never in the app's log. */
export const printLine = (kind: string, value: object): void =>
  say("log", JSON.stringify({ kind, ...value }));

// --- console.log, in the log of the run that wrote it ---

/** What the platform gives to follow a run through its promises (`AsyncLocalStorage`). */
interface RunContext {
  run<T>(store: RunRecorder, body: () => T): T;
  getStore(): RunRecorder | undefined;
}
/** Set by the launcher of the Local Runtime and by the platform's first module in the cloud. */
const RUN_CONTEXT = Symbol.for("stackforge.run-context");

const LEVELS = { debug: "debug", info: "info", log: "info", warn: "warn", error: "error" } as const;

function runContext(): RunContext | undefined {
  return (globalThis as Record<symbol, unknown>)[RUN_CONTEXT] as RunContext | undefined;
}

/** `console.log("moved", deal)`: the texts make the message, the first object the fields. */
function lineOf(args: readonly unknown[]): Pick<LogEntry, "message" | "fields"> {
  const texts: string[] = [];
  let fields: Record<string, unknown> = {};
  for (const arg of args) {
    if (typeof arg === "object" && arg !== null) {
      if (arg instanceof Error) texts.push(arg.stack ?? `${arg.name}: ${arg.message}`);
      else if (!Array.isArray(arg) && Object.keys(fields).length === 0)
        fields = { ...(plain(arg) as Record<string, unknown>) };
      else texts.push(JSON.stringify(plain(arg)));
    } else texts.push(String(arg));
  }
  return { message: texts.join(" "), fields };
}

/** Sends what the app prints during a run to that run's log. Without a context, nothing changes. */
function catchConsole(context: RunContext): void {
  if (original !== undefined) return;
  const { debug, info, log, warn, error } = console;
  original = { debug, info, log, warn, error };
  for (const method of METHODS) {
    console[method] = (...args: unknown[]) => {
      const recorder = context.getStore();
      if (recorder === undefined) return say(method, ...args);
      recorder.printed(LEVELS[method], method, args);
    };
  }
}

/** Runs `body` as the run `recorder` keeps the log of. */
export function inRun<T>(recorder: RunRecorder, body: () => T): T {
  const context = runContext();
  if (context === undefined) return body();
  catchConsole(context);
  return context.run(recorder, body);
}
