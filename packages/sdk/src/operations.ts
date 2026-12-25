import type { z } from "zod";

import type { Interface } from "./app.ts";
import type { Context } from "./context.ts";
import { brand, splitOptions, type Branded } from "./definition.ts";

/*
 * action() writes, query() reads. Options first, all literals (the Static Analyser reads them
 * and Forgeron Cloud reviews them), then the code. The name is `module.verb`, literal, and
 * starts with the module of the file. Around the code the framework checks the access level,
 * validates the input, sends the writes in one batch at the end and the events after it.
 */

export interface OperationOptions<
  I extends z.ZodType,
  O extends z.ZodType | undefined,
> extends Openness {
  /** `module.verb`: `deals.move`. */
  name: string;
  /** English, one sentence: what an agent reads to choose the tool. */
  description: string;
  /** The access level a person needs: read, write, delete, admin or one of the app's. */
  access: string;
  input: I;
  output?: O;
  /** Events this code may emit. */
  emits?: string[];
  /** Ask the person to confirm first (web, CLI, MCP clients that can). */
  confirm?: boolean;
  /** Among the interfaces of app.ts; default: all of them. */
  interfaces?: Interface[];
  /** Positional arguments of `stackforge run`, by input field. */
  cliArgs?: string[];
  /** How often it may be called: past it, callers get `RATE_LIMITED` and how long to wait. */
  rateLimit?: RateLimit;
}

/**
 * Who may come in: the members of the Organization, the guests of the app with them, or anyone,
 * without an account. Guests and visitors come by the public address of the app.
 */
export type Audience = "members" | "guests" | "public";

export interface Openness {
  /**
   * `public` opens it to anyone, members included, whatever their level. It needs the permission
   * `public.expose` and a `rateLimit`; the tables stay closed but for what their `outside` opens.
   * `guests` opens it to the guests of the app (`guests` of app.ts); members need their level.
   */
  audience?: Audience;
  /**
   * Why this code needs more than the tables open to its audience: it then finds the context of
   * the app itself in `ctx.asApp`. The admin reads this sentence at install.
   */
  asApp?: string;
}

/**
 * At most `max` calls in any `window` (`30s`, `10m`, `1h`, `1d`), by all or by each caller: a
 * person, or a visitor of a public app. `person` is the older name of `caller`.
 */
export interface RateLimit {
  per: "caller" | "person" | "app";
  max: number;
  window: string;
}

/** Rows read with Kysely come untyped: they are decoded and checked against the output at run time. */
type Loose<T> = T extends readonly unknown[]
  ? Record<string, any>[]
  : T extends object
    ? Record<string, any>
    : T;
type Out<O> = O extends z.ZodType ? z.input<O> | Loose<z.input<O>> : unknown;
type Result<O> = O extends z.ZodType ? z.output<O> : unknown;

export type Run<I extends z.ZodType, O> = (
  input: z.output<I>,
  ctx: Context,
) => Promise<Out<O>> | Out<O>;

export type OperationDefinition<
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType | undefined = z.ZodType | undefined,
> = Branded & {
  readonly name: string;
  readonly effect: "read" | "write";
  readonly options: Readonly<OperationOptions<I, O>>;
  readonly run: Run<I, O>;
  /** Type only: what a caller gets back. */
  readonly __result?: Result<O>;
  /** Type only: what a caller sends. */
  readonly __input?: z.input<I>;
};

function operation<I extends z.ZodType, O extends z.ZodType | undefined>(
  kind: "action" | "query",
  options: OperationOptions<I, O>,
  run: Run<I, O>,
): OperationDefinition<I, O> {
  const { literal, schemas } = splitOptions({ ...options }, ["input", "output"]);
  const dot = options.name.indexOf(".");
  return brand(
    Object.freeze({
      name: options.name,
      effect: kind === "action" ? ("write" as const) : ("read" as const),
      options: Object.freeze({ ...options }),
      run,
    }),
    {
      kind,
      name: options.name,
      ...(dot > 0 ? { module: options.name.slice(0, dot) } : {}),
      options: literal,
      schemas,
    },
  );
}

/** A write: `export const moveDeal = action({ name: "deals.move", ... }, async (input, ctx) => ...)` */
export function action<I extends z.ZodType, O extends z.ZodType | undefined = undefined>(
  options: OperationOptions<I, O>,
  run: Run<I, O>,
): OperationDefinition<I, O> {
  return operation("action", options, run);
}

/** A read: served on GET, realtime when the host allows; it cannot write. */
export function query<I extends z.ZodType, O extends z.ZodType | undefined = undefined>(
  options: OperationOptions<I, O>,
  run: Run<I, O>,
): OperationDefinition<I, O> {
  return operation("query", options, run);
}
