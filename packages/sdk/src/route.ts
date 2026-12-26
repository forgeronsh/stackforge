import type { ROUTE_METHODS } from "@stackforge/contracts/manifest";
import type { z } from "zod";

import type { Context } from "./context.ts";
import { brand, splitOptions, type Branded } from "./definition.ts";
import type { Openness, OperationDefinition, RateLimit } from "./operations.ts";

export type RouteMethod = (typeof ROUTE_METHODS)[number];

export interface RouteOptions<P extends string, I extends z.ZodType | undefined> extends Openness {
  /** `module.verb`, like an action: `deals.export`. */
  name: string;
  /** English, one sentence: what an admin reads. */
  description: string;
  /** GET only reads: the writes are for the other methods. */
  method: RouteMethod;
  /**
   * The address in the app: `/deals.csv`, `/planning/:key.ics`, `/files/*`. The most precise path
   * answers, before the pages. `/api`, `/mcp`, `/cli` and `/_sf` are the runtime's.
   */
  path: P;
  /** The access level a person needs: read, write, delete, admin or one of the app's. */
  access: string;
  /**
   * Checked before the code runs: the query string of a GET (its values are texts, so
   * `z.coerce.number()`), else the body, JSON or a form. Without it, read `request` yourself.
   */
  input?: I;
  /** How often it may be called: past it, callers get a 429 and how long to wait. */
  rateLimit?: RateLimit;
}

type Param<S extends string> = S extends `:${infer Name}.${string}`
  ? Name
  : S extends `:${infer Name}`
    ? Name
    : S extends "*"
      ? "*"
      : never;
type ParamsOf<P extends string> = P extends `${infer Head}/${infer Rest}`
  ? Param<Head> | ParamsOf<Rest>
  : Param<P>;

export interface RouteCall<P extends string = string, I = unknown> {
  /** What was asked, as the web has it. Its `signal` says when the caller leaves. */
  request: Request;
  /** What the path took: `params.key` for `/planning/:key.ics`. */
  params: string extends P ? Record<string, string> : { readonly [K in ParamsOf<P>]: string };
  input: I extends z.ZodType ? z.output<I> : undefined;
}

export type RouteContext = Context & {
  /**
   * Runs an action or a query of the app for the same person, its writes saved when it returns.
   * It is how a stream writes: once the answer has left, the code of the route only reads.
   */
  call<I extends z.ZodType, O extends z.ZodType | undefined>(
    operation: OperationDefinition<I, O>,
    input: z.input<I>,
  ): Promise<O extends z.ZodType ? z.output<O> : unknown>;
};

export type RouteDefinition = Branded & {
  readonly name: string;
  readonly options: Readonly<RouteOptions<string, z.ZodType | undefined>>;
  readonly run: (call: RouteCall<any, any>, ctx: RouteContext) => Promise<Response> | Response;
};

/**
 * An address that answers with a response of its own: a file, a feed, a stream (`csv`, `sse`).
 * When the answer is data, prefer a query or an action, which are also offered over MCP and the CLI.
 * Around the code the framework checks the access level and the input, and saves the writes before
 * the response leaves.
 */
export function route<const P extends string, I extends z.ZodType | undefined = undefined>(
  options: RouteOptions<P, I>,
  run: (call: RouteCall<P, I>, ctx: RouteContext) => Promise<Response> | Response,
): RouteDefinition {
  const { literal, schemas } = splitOptions({ ...options }, ["input"]);
  const dot = options.name.indexOf(".");
  return brand(Object.freeze({ name: options.name, options: Object.freeze({ ...options }), run }), {
    kind: "route",
    name: options.name,
    ...(dot > 0 ? { module: options.name.slice(0, dot) } : {}),
    options: literal,
    schemas,
  }) as unknown as RouteDefinition;
}
