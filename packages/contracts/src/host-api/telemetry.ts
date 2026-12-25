import { z } from "zod";

import { Timestamp } from "./values.ts";

/*
 * What the host keeps of each execution of an app (a "run": a request, a job, a timer, a queue
 * message), and what an app adds to it. The host measures the run itself (when, how long, which
 * calls), so an app can neither hide nor invent it; the app adds its log lines, its own spans,
 * its counters and the error it caught.
 */

/** Not in `limits`, which `host.hello` hands to every app: past these, lines are dropped. */
export const TELEMETRY_LIMITS = {
  /** Per telemetry.write. */
  lines: 256,
  spans: 256,
  counts: 50,
  /** A message, the fields of one line as JSON, a stack. */
  text_bytes: 8192,
  /** Per run, all writes together. */
  run_lines: 1000,
  run_spans: 500,
  run_calls: 200,
  run_bytes: 262_144,
  /** Runs per page of a search, and the bytes a page stops at. */
  page_runs: 200,
  page_bytes: 1_048_576,
} as const;

export const LogLevel = z.enum(["debug", "info", "warn", "error"]);
export type LogLevel = z.infer<typeof LogLevel>;

/** What started a run. */
export const RunKind = z.enum([
  "request",
  "api",
  "mcp",
  "bridge",
  "cron",
  "timer",
  "queue",
  "webhook",
  "mail",
  "workflow",
]);
export type RunKind = z.infer<typeof RunKind>;

/** The name of an app's own counter: `orders.created`. */
export const CounterName = z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/);

export const LogLine = z.strictObject({
  level: LogLevel,
  message: z.string().max(TELEMETRY_LIMITS.text_bytes),
  at: Timestamp,
  /** JSON values the line was written with (`{ orderId }`). */
  fields: z.record(z.string(), z.json()).optional(),
});
export type LogLine = z.infer<typeof LogLine>;

/** A piece of the app's own work, timed by the app (`ctx.telemetry.trace`). */
export const AppSpan = z.strictObject({
  name: z.string().min(1).max(128),
  at: Timestamp,
  ms: z.number().nonnegative(),
  ok: z.boolean(),
});
export type AppSpan = z.infer<typeof AppSpan>;

/** An error the app did not expect: what groups it with the same ones. */
export const AppError = z.strictObject({
  type: z.string().min(1).max(128),
  message: z.string().max(TELEMETRY_LIMITS.text_bytes),
  stack: z.string().max(TELEMETRY_LIMITS.text_bytes).optional(),
});
export type AppError = z.infer<typeof AppError>;

export const TelemetryBatch = z.strictObject({
  lines: z.array(LogLine).max(TELEMETRY_LIMITS.lines).default([]),
  spans: z.array(AppSpan).max(TELEMETRY_LIMITS.spans).default([]),
  /** Added to the app's counters: at most 50 names per call. */
  counts: z.record(CounterName, z.number()).default({}),
  error: AppError.optional(),
});
export type TelemetryBatch = z.infer<typeof TelemetryBatch>;

/** One run, as `logs` lists it. */
export const RunView = z.strictObject({
  /** The id of the request, as the app and the audit name it. */
  id: z.string(),
  /** Grows with every write: a reader passes the last one back as `after` to follow. */
  cursor: z.int().nonnegative(),
  at: Timestamp,
  kind: RunKind,
  /** The operation, job, queue or bridge; `page` for a page, `unknown` for no known one. */
  name: z.string(),
  path: z.string().nullable(),
  person: z.string().nullable(),
  version: z.string(),
  /** The HTTP status the app answered; null while it runs, or for a run without one. */
  status: z.int().nullable(),
  ok: z.boolean(),
  /** Null while it runs. */
  ms: z.number().nullable(),
  lines: z.array(LogLine),
  /** Lines, spans and calls left out, past the limits. */
  dropped: z.int().nonnegative(),
  error: z
    .strictObject({ fingerprint: z.string(), type: z.string(), message: z.string() })
    .nullable(),
});
export type RunView = z.infer<typeof RunView>;

/** One run in full: its log, what it asked of the host, and the app's own spans. */
export const RunDetail = z.strictObject({
  run: RunView,
  calls: z.array(
    z.strictObject({
      op: z.string(),
      /** The resource, the host called, the bridge. */
      target: z.string().nullable(),
      /** Milliseconds after the start of the run. */
      start: z.number(),
      ms: z.number(),
      /** The kind of the refusal, or null. */
      error: z.string().nullable(),
      /** The start of a SQL statement, without its values. */
      detail: z.string().nullable(),
    }),
  ),
  spans: z.array(
    z.strictObject({ name: z.string(), start: z.number(), ms: z.number(), ok: z.boolean() }),
  ),
  stack: z.string().nullable(),
});
export type RunDetail = z.infer<typeof RunDetail>;

export const RunFilter = z.strictObject({
  level: LogLevel.optional(),
  /** Only the runs that failed. */
  failed: z.boolean().optional(),
  kind: RunKind.optional(),
  name: z.string().max(128).optional(),
  person: z.string().max(128).optional(),
  /** Found anywhere in the run (a line, a field, the path, an error), whatever the case. */
  text: z.string().min(1).max(200).optional(),
  since: Timestamp.optional(),
  until: Timestamp.optional(),
  /** The runs written after this cursor, oldest first: to follow. */
  after: z.int().nonnegative().optional(),
  /** The runs written before this cursor: the next page. */
  before: z.int().nonnegative().optional(),
  limit: z.int().min(1).max(TELEMETRY_LIMITS.page_runs).default(50),
});
export type RunFilter = z.infer<typeof RunFilter>;

export const RunPage = z.strictObject({ runs: z.array(RunView), more: z.boolean() });
export type RunPage = z.infer<typeof RunPage>;

export const MetricsFilter = z.strictObject({
  step: z.enum(["minute", "hour"]).default("hour"),
  since: Timestamp.optional(),
  until: Timestamp.optional(),
});
export type MetricsFilter = z.infer<typeof MetricsFilter>;

/** Percentiles are read from a histogram: the top of the bucket each falls in. */
const Load = {
  runs: z.int().nonnegative(),
  errors: z.int().nonnegative(),
  p50: z.number().nullable(),
  p95: z.number().nullable(),
};

export const MetricsView = z.strictObject({
  step: z.enum(["minute", "hour"]),
  points: z.array(
    z.strictObject({ at: Timestamp, ...Load, counts: z.record(z.string(), z.number()) }),
  ),
  total: z.strictObject(Load),
  /** The same by what ran, the busiest first. */
  names: z.array(z.strictObject({ kind: RunKind, name: z.string(), ...Load })),
  /** What the app asked of the host, the most used first. */
  calls: z.array(
    z.strictObject({
      op: z.string(),
      count: z.int().nonnegative(),
      errors: z.int().nonnegative(),
      ms: z.number(),
    }),
  ),
  counts: z.record(z.string(), z.number()),
});
export type MetricsView = z.infer<typeof MetricsView>;

export const ErrorGroup = z.strictObject({
  fingerprint: z.string(),
  type: z.string(),
  message: z.string(),
  /** Where it happened: the run's kind and name, the first line of the stack. */
  kind: RunKind,
  name: z.string(),
  frame: z.string().nullable(),
  count: z.int().positive(),
  first_at: Timestamp,
  last_at: Timestamp,
  /** The version of the app it first and last happened in. */
  first_version: z.string(),
  last_version: z.string(),
  last_run: z.string(),
  stack: z.string().nullable(),
});
export type ErrorGroup = z.infer<typeof ErrorGroup>;
