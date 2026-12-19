/**
 * The logs and errors of an app's code, kept. Cloudflare Workers Logs only holds what the platform
 * worker itself writes: a Dynamic Worker's `console` output and uncaught exceptions are lost
 * unless a tail Worker receives them. `AppLogTail` (app-log-tail.ts) is that tail (the loader's
 * `tails` option, see `loadedCode`); this file is its pure part: it writes one structured JSON line per app log and per exception into the
 * platform worker's own logs, where Workers Logs indexes the fields.
 *
 * Workers for Platforms (`namespace` mode) has its own tail configuration, on the dispatch
 * namespace: this tail is for the loader only.
 */
/** What the platform hands the tail: which bundle's code it watches. */
export interface AppLogProps {
  digest: string;
}

/** The parts of a Workers trace item this file reads. */
export interface TraceItemLike {
  outcome?: string;
  logs?: { level?: string; message?: unknown; timestamp?: number }[];
  exceptions?: { name?: string; message?: string; stack?: string; timestamp?: number }[];
}

export type AppLogLine = Record<string, unknown>;

/** The one string an app logged, parsed when it is a JSON object (the SDK's lines are). */
function parsedMessage(message: unknown): Record<string, unknown> | null {
  const args = Array.isArray(message) ? message : [message];
  if (args.length !== 1 || typeof args[0] !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(args[0]);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const text = (arg: unknown): string => {
  if (typeof arg === "string") return arg;
  try {
    return JSON.stringify(arg) ?? String(arg);
  } catch {
    return String(arg);
  }
};

/** The lines for some trace items: one per log, one per exception. */
export function appLogLines(digest: string, events: readonly TraceItemLike[]): AppLogLine[] {
  const lines: AppLogLine[] = [];
  for (const item of events) {
    const outcome = item.outcome;
    for (const log of item.logs ?? []) {
      const json = parsedMessage(log.message);
      const message = Array.isArray(log.message)
        ? log.message.map(text).join(" ")
        : text(log.message);
      // The app's own fields come first, so that the platform's can never be overwritten by them.
      lines.push({
        ...json,
        source: "app",
        digest,
        level: log.level ?? "log",
        ...(json === null ? { message } : {}),
        outcome,
        timestamp: log.timestamp,
      });
    }
    for (const error of item.exceptions ?? []) {
      lines.push({
        source: "app",
        digest,
        level: "error",
        name: error.name,
        message: error.message,
        stack: error.stack,
        outcome,
        timestamp: error.timestamp,
      });
    }
  }
  return lines;
}
