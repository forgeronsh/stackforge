import { z } from "zod";

/*
 * C5, worker/1: the protocol between the Rust shell (`stackforge`) and the TypeScript build
 * worker, which it starts on the project's own runtime (Bun, or Node 22.18+).
 *
 * Framing: one JSON object per line, UTF-8, `\n` at the end, on the worker's stdin (from the
 * shell) and stdout (from the worker). Nothing else may be written to stdout; logs go to stderr,
 * which the shell keeps in a log file. A line is at most 64 MiB; anything bigger (the bundle
 * itself) is written to disk and named by path.
 *
 * Each request carries an `id` (a positive integer, never reused in a session) and gets exactly
 * one terminal reply, `result` or `error`, with the same `id`, after any number of `event`s
 * that name it. `cancel` and `invalidate` are notifications: no `id`, no reply of their own.
 * Readers ignore fields they do not know, so a minor version can add fields.
 */

export const protocolVersion = "worker/1";

const RequestId = z.int().positive();

/** A diagnostic in the C6 format (`@stackforge/contracts/diagnostics`); only these keys are read here. */
export const Diagnostic = z.looseObject({
  code: z.string().nullable(),
  severity: z.enum(["error", "warning", "info"]),
  message: z.string(),
});
export type Diagnostic = z.infer<typeof Diagnostic>;

const Location = z.looseObject({
  path: z.string(),
  line: z.int().positive(),
  column: z.int().positive(),
});

export const DefinitionKind = z.enum([
  "action",
  "query",
  "job",
  "page",
  "route",
  "view",
  "table",
  "entity",
  "value_object",
  "setting",
  "flag",
  "event",
  "schedule",
  "webhook",
  "mail",
  "workflow",
  "compute",
  "bridge",
]);

/** A definition is known by its kind, module and name; the location only helps to show it. */
export const DefinitionRef = z.looseObject({
  kind: DefinitionKind,
  module: z.string(),
  name: z.string(),
});

/**
 * What sf-analyze (Rust, Oxc) reads without running the app: files, definitions, the resources
 * and permissions the code reaches. The worker runs the same definitions and compares (D4,
 * hybrid): what one side sees and the other does not becomes a diagnostic.
 */
export const Skeleton = z.looseObject({
  analyzer: z.looseObject({ name: z.string(), version: z.string() }),
  files: z.array(z.looseObject({ path: z.string(), sha256: z.string() })),
  definitions: z.array(DefinitionRef.extend({ location: Location })),
  resources: z.array(z.looseObject({ kind: z.string(), name: z.string() })),
  permissions: z.array(z.string()),
});
export type Skeleton = z.infer<typeof Skeleton>;

// Requests, from the shell.

export const HelloRequest = z.looseObject({
  type: z.literal("hello"),
  id: RequestId,
  protocol: z.string(),
  shell_version: z.string(),
  project_root: z.string(),
  mode: z.enum(["dev", "build", "check"]),
});

export const LoadRequest = z.looseObject({
  type: z.literal("load"),
  id: RequestId,
  /** The app's entry, relative to the project root. */
  entry: z.string(),
  skeleton: Skeleton,
});

export const BundleRequest = z.looseObject({
  type: z.literal("bundle"),
  id: RequestId,
  out_dir: z.string(),
  mode: z.enum(["development", "production"]),
  sourcemap: z.boolean().default(true),
});

export const ShutdownRequest = z.looseObject({ type: z.literal("shutdown"), id: RequestId });

/** Stop the request `target`; it still ends with one reply, `error` of kind `cancelled` unless it already finished. */
export const CancelNotice = z.looseObject({ type: z.literal("cancel"), target: RequestId });

/** Files changed (dev): the worker drops what it loaded from them, and a new `load` is needed. */
export const InvalidateNotice = z.looseObject({
  type: z.literal("invalidate"),
  paths: z.array(z.string()),
});

export const ShellMessage = z.discriminatedUnion("type", [
  HelloRequest,
  LoadRequest,
  BundleRequest,
  ShutdownRequest,
  CancelNotice,
  InvalidateNotice,
]);
export type ShellMessage = z.infer<typeof ShellMessage>;
export const shellMessageTypes = [
  "hello",
  "load",
  "bundle",
  "shutdown",
  "cancel",
  "invalidate",
] as const;

// Replies and events, from the worker.

export const HelloResult = z.looseObject({
  protocol: z.literal(protocolVersion),
  worker_version: z.string(),
  runtime: z.looseObject({ name: z.enum(["bun", "node"]), version: z.string() }),
  capabilities: z.array(z.string()),
});

export const LoadedDefinition = DefinitionRef.extend({
  /** JSON Schemas (draft 2020-12) produced from the Zod schemas the definition runs with. */
  schemas: z.record(z.string(), z.unknown()),
});

export const LoadResult = z.looseObject({
  definitions: z.array(LoadedDefinition),
  comparison: z.looseObject({
    matched: z.int().nonnegative(),
    only_static: z.array(DefinitionRef),
    only_runtime: z.array(DefinitionRef),
  }),
});

export const BundleResult = z.looseObject({
  bundle_dir: z.string(),
  manifest_path: z.string(),
  /** `sha256:<hex>` of the canonical bundle.json (C1): what gets signed. */
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  files: z.int().nonnegative(),
  bytes: z.int().nonnegative(),
});

/** Every protocol refusal and failure, with its diagnostic code (family SF5, C6). */
export const workerErrors = {
  unknown_message: "SF5001",
  out_of_order: "SF5002",
  malformed_line: "SF5003",
  invalid_message: "SF5004",
  protocol_mismatch: "SF5005",
  cancelled: "SF5006",
  busy: "SF5007",
  duplicate_id: "SF5008",
  failed: "SF5009",
} as const;
export type WorkerErrorKind = keyof typeof workerErrors;
export const WorkerErrorKind = z.enum(
  Object.keys(workerErrors) as [WorkerErrorKind, ...WorkerErrorKind[]],
);

export const WorkerError = z.looseObject({
  kind: WorkerErrorKind,
  code: z.string().regex(/^SF\d{4}$/),
  message: z.string(),
  /** For `failed`: what went wrong in the app, already as diagnostics. */
  diagnostics: z.array(Diagnostic).default([]),
});
export type WorkerError = z.infer<typeof WorkerError>;

export const WorkerEvent = z.discriminatedUnion("kind", [
  z.looseObject({
    kind: z.literal("progress"),
    phase: z.string(),
    message: z.string().nullable(),
    done: z.int().nonnegative().nullable(),
    total: z.int().nonnegative().nullable(),
  }),
  z.looseObject({ kind: z.literal("diagnostic"), diagnostic: Diagnostic }),
]);
export type WorkerEvent = z.infer<typeof WorkerEvent>;

export const WorkerMessage = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("result"), id: RequestId, result: z.unknown() }),
  /** `id` is null when the refused line had no readable id. */
  z.looseObject({ type: z.literal("error"), id: RequestId.nullable(), error: WorkerError }),
  z.looseObject({ type: z.literal("event"), id: RequestId.nullable(), event: WorkerEvent }),
]);
export type WorkerMessage = z.infer<typeof WorkerMessage>;

/** The result schema of each request type. */
export const resultSchemas = {
  hello: HelloResult,
  load: LoadResult,
  bundle: BundleResult,
  shutdown: z.looseObject({}),
} as const;
