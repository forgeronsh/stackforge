import {
  ShellMessage,
  protocolVersion,
  shellMessageTypes,
  workerErrors,
  type Diagnostic,
  type WorkerErrorKind,
  type WorkerMessage,
} from "@stackforge/contracts/worker";
import type { z } from "zod";

import { compareDefinitions } from "./compare.ts";
import { CancelToken, EngineFailure, type Engine, type EngineContext } from "./engine.ts";

type Shell = z.infer<typeof ShellMessage>;
type Request = Extract<Shell, { id: number }>;
type Phase = "start" | "ready" | "loaded" | "closed";

/** Which requests each phase accepts; anything else is `out_of_order`. */
const accepted: Record<Phase, ReadonlyArray<Request["type"]>> = {
  start: ["hello"],
  ready: ["load", "shutdown"],
  loaded: ["load", "bundle", "shutdown"],
  closed: [],
};

export interface SessionInfo {
  worker_version: string;
  runtime: { name: "bun" | "node"; version: string };
}

/**
 * The worker side of worker/1, without any I/O: lines in, messages out. It owns the order of
 * requests, ids, cancellation and every protocol error, so that a bad line from the shell
 * always becomes an `error` message and never a crash.
 */
export class WorkerSession {
  #phase: Phase = "start";
  #ids = new Set<number>();
  #running: { id: number; cancel: CancelToken } | null = null;
  #pending: Promise<void> = Promise.resolve();
  /** Bumped by `invalidate`: a load that started before it does not count as loaded. */
  #epoch = 0;
  readonly #engine: Engine;
  readonly #info: SessionInfo;
  readonly #send: (message: WorkerMessage) => void;

  constructor(engine: Engine, info: SessionInfo, send: (message: WorkerMessage) => void) {
    this.#engine = engine;
    this.#info = info;
    this.#send = send;
  }

  get closed(): boolean {
    return this.#phase === "closed";
  }

  /** Resolves once the running request, if any, has sent its reply. */
  idle(): Promise<void> {
    return this.#pending;
  }

  receive(line: string): void {
    if (this.#phase === "closed") return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      this.#error(null, "malformed_line", "The line is not valid JSON.");
      return;
    }
    const id = readId(raw);
    const type = readType(raw);
    if (type === null) {
      this.#error(id, "invalid_message", "The message has no string `type`.");
      return;
    }
    if (!(shellMessageTypes as readonly string[]).includes(type)) {
      this.#error(id, "unknown_message", `Unknown message type \`${type}\`.`);
      return;
    }
    const parsed = ShellMessage.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue ? issue.path.join(".") : "";
      this.#error(
        id,
        "invalid_message",
        `The \`${type}\` message is invalid${where ? ` at \`${where}\`` : ""}.`,
      );
      return;
    }
    this.#dispatch(parsed.data);
  }

  #dispatch(message: Shell): void {
    if (message.type === "cancel") {
      // A cancel for a request already answered is ignored, as in Bazel's worker protocol.
      if (this.#running?.id === message.target) this.#running.cancel.cancel();
      return;
    }
    if (message.type === "invalidate") {
      if (this.#phase === "start") {
        this.#error(null, "out_of_order", "`invalidate` before `hello`.");
        return;
      }
      this.#engine.invalidate(message.paths);
      this.#epoch += 1;
      if (this.#phase === "loaded") this.#phase = "ready";
      return;
    }
    if (this.#ids.has(message.id)) {
      this.#error(
        message.id,
        "duplicate_id",
        `The id ${message.id} was already used in this session.`,
      );
      return;
    }
    this.#ids.add(message.id);
    if (this.#running) {
      this.#error(
        message.id,
        "busy",
        `Request ${this.#running.id} is still running; send one request at a time.`,
      );
      return;
    }
    if (!accepted[this.#phase].includes(message.type)) {
      this.#error(message.id, "out_of_order", outOfOrder(message.type, this.#phase));
      return;
    }
    switch (message.type) {
      case "hello":
        if (message.protocol !== protocolVersion) {
          this.#error(
            message.id,
            "protocol_mismatch",
            `This worker speaks ${protocolVersion}, not ${message.protocol}.`,
          );
          return;
        }
        this.#engine.hello?.(message);
        this.#phase = "ready";
        this.#result(message.id, {
          protocol: protocolVersion,
          worker_version: this.#info.worker_version,
          runtime: this.#info.runtime,
          capabilities: ["load", "bundle", "cancel", "invalidate"],
        });
        return;
      case "shutdown":
        this.#phase = "closed";
        this.#result(message.id, {});
        return;
      case "load":
        this.#run(message.id, async (ctx) => {
          const definitions = await this.#engine.load(message, ctx);
          const { diagnostics, ...comparison } = compareDefinitions(
            message.skeleton.definitions,
            definitions,
          );
          for (const diagnostic of diagnostics) ctx.emit({ kind: "diagnostic", diagnostic });
          return { result: { definitions, comparison }, next: "loaded" as const };
        });
        return;
      case "bundle":
        this.#run(message.id, async (ctx) => ({
          result: await this.#engine.bundle(message, ctx),
          next: "loaded" as const,
        }));
        return;
    }
  }

  #run(id: number, work: (ctx: EngineContext) => Promise<{ result: unknown; next: Phase }>): void {
    const cancel = new CancelToken();
    const epoch = this.#epoch;
    this.#running = { id, cancel };
    const ctx: EngineContext = {
      cancel,
      emit: (event) => {
        if (!cancel.cancelled) this.#send({ type: "event", id, event });
      },
    };
    this.#pending = work(ctx).then(
      ({ result, next }) => {
        this.#running = null;
        if (cancel.cancelled) return this.#error(id, "cancelled", `Request ${id} was cancelled.`);
        // Files changed while it ran: the reply stands, but a new load is needed before bundling.
        this.#phase = epoch === this.#epoch ? next : "ready";
        this.#result(id, result);
      },
      (error: unknown) => {
        this.#running = null;
        if (cancel.cancelled) return this.#error(id, "cancelled", `Request ${id} was cancelled.`);
        if (error instanceof EngineFailure)
          return this.#error(id, "failed", error.message, error.diagnostics);
        const text = error instanceof Error ? error.message : String(error);
        this.#error(id, "failed", `The worker failed: ${text}`, [
          {
            code: "SF9001",
            severity: "error",
            message: `Internal error in the build worker: ${text}`,
          },
        ]);
      },
    );
  }

  #result(id: number, result: unknown): void {
    this.#send({ type: "result", id, result });
  }

  #error(
    id: number | null,
    kind: WorkerErrorKind,
    message: string,
    diagnostics: Diagnostic[] = [],
  ): void {
    this.#send({
      type: "error",
      id,
      error: { kind, code: workerErrors[kind], message, diagnostics },
    });
  }
}

function readId(raw: unknown): number | null {
  if (typeof raw !== "object" || raw === null || !("id" in raw)) return null;
  const id = raw.id;
  return typeof id === "number" && Number.isInteger(id) && id > 0 ? id : null;
}

function readType(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null || !("type" in raw)) return null;
  return typeof raw.type === "string" ? raw.type : null;
}

function outOfOrder(type: string, phase: Phase): string {
  if (phase === "start") return `\`${type}\` before \`hello\`.`;
  if (type === "hello") return "`hello` was already received.";
  if (type === "bundle") return "`bundle` needs a successful `load` first.";
  return `\`${type}\` is not accepted now.`;
}
