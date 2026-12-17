import type {
  BundleRequest,
  HelloRequest,
  BundleResult,
  Diagnostic,
  LoadRequest,
  LoadedDefinition,
  WorkerEvent,
} from "@stackforge/contracts/worker";
import type { z } from "zod";

/** Set when the shell cancels the running request; an engine checks it between steps. */
export class CancelToken {
  #cancelled = false;
  #listeners: Array<() => void> = [];

  get cancelled(): boolean {
    return this.#cancelled;
  }

  cancel(): void {
    if (this.#cancelled) return;
    this.#cancelled = true;
    for (const listener of this.#listeners) listener();
    this.#listeners = [];
  }

  /** Runs `listener` once, at cancel time, or now if already cancelled. */
  onCancel(listener: () => void): void {
    if (this.#cancelled) listener();
    else this.#listeners.push(listener);
  }
}

export interface EngineContext {
  emit(event: WorkerEvent): void;
  cancel: CancelToken;
}

/** Thrown by an engine when the app itself is at fault: the request ends as `failed`, with these diagnostics. */
export class EngineFailure extends Error {
  readonly diagnostics: Diagnostic[];

  constructor(message: string, diagnostics: Diagnostic[]) {
    super(message);
    this.name = "EngineFailure";
    this.diagnostics = diagnostics;
  }
}

/** What actually loads and bundles an app. The protocol session drives it and owns the order. */
export interface Engine {
  /** Optional: told about the session's `hello` (project root, mode) before any load. */
  hello?(request: z.infer<typeof HelloRequest>): void;
  load(
    request: z.infer<typeof LoadRequest>,
    ctx: EngineContext,
  ): Promise<Array<z.infer<typeof LoadedDefinition>>>;
  bundle(
    request: z.infer<typeof BundleRequest>,
    ctx: EngineContext,
  ): Promise<z.infer<typeof BundleResult>>;
  invalidate(paths: string[]): void;
}
