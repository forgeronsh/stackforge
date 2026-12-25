import type { z } from "zod";

import type { Computed, ComputeDefinition } from "./compute.ts";
import type { ApprovalAnswer, Context } from "./context.ts";
import type { EventDefinition } from "./declarations.ts";
import { brand, splitOptions, type Branded } from "./definition.ts";

/*
 * Work in steps, that lasts: an ordinary function which can stop for a week, survive a crash and
 * go on. To go on, it runs again from its first line, and each step already done gives its saved
 * result back instead of running. So whatever reads, writes, calls or changes from one time to the
 * next (the clock, chance) goes in a step; the rest is plain code: `if`, `try`, loops.
 */

export interface WorkflowOptions<
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType | undefined = z.ZodType | undefined,
> {
  /** Lowercase and dashes: `purchase`. */
  name: string;
  description?: string;
  input: I;
  /** What it gives back, kept with the run: `workflows.get` reads it. */
  output?: O;
  /** The events of the app it may wait for with `step.waitFor`: `["invoice.paid"]`. */
  waitsFor?: string[];
}

/** What a step gives: its result once saved as JSON, the same the first time as after a crash. */
export type Saved<T> = T extends string | number | boolean | null
  ? T
  : T extends undefined | void
    ? null
    : T extends Date | bigint
      ? string
      : T extends readonly (infer E)[]
        ? Saved<E>[]
        : T extends object
          ? { [K in keyof T]: Saved<T[K]> }
          : T;

export interface StepInfo {
  /**
   * One key for this step of this run, the same each time it is tried. A call to the outside can
   * leave twice, when the answer is lost: give it this key so that the other side does it once
   * (`Idempotency-Key`, `idempotencyKey` of a mail).
   */
  readonly key: string;
}

/** `30s`, `10m`, `6h`, `7d`, `2w`, or milliseconds. */
export type Duration = number | `${number}${"s" | "m" | "h" | "d" | "w"}`;

export interface Step {
  /**
   * Runs `body` once: its writes and its result are saved together. It gets the context of an
   * action. When it fails it is tried again, 8 times over a day, or `retries` times; a refusal
   * that another try would not change (`INVALID_INPUT`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT` and
   * the like) is final at once. A step given up throws in the workflow, which can catch it.
   * Two steps of one name are told apart by their number, in the order the code asks for them.
   */
  run<T>(
    name: string,
    body: (ctx: Context, step: StepInfo) => Promise<T> | T,
    options?: { retries?: number },
  ): Promise<Saved<T>>;
  /** Stops for that long. Nothing runs meanwhile. */
  sleep(name: string, duration: Duration): Promise<void>;
  sleepUntil(name: string, date: Date | string): Promise<void>;
  /**
   * The payload of the next event of this kind whose fields equal `match`, or `null` when `within`
   * is over. An event that came since the run started counts, even before the code waits for it;
   * the same event never answers twice the same wait in a loop. The workflow lists it in `waitsFor`.
   */
  waitFor<P extends z.ZodType>(
    name: string,
    options: {
      event: EventDefinition<P>;
      match?: Partial<Record<keyof z.input<P> & string, string | number | boolean | null>>;
      within?: Duration;
    },
  ): Promise<z.output<P> | null>;
  /**
   * Asks people, and stops until they answered: `declined` at the first no, `approved` once `need`
   * said yes, `expired` when `within` is over. A "no" is an answer, not an error. The host keeps
   * the question and checks who answers (`approvals.answer`): someone asked, at that time, and
   * never who started the workflow, unless `self` says so.
   */
  approval(name: string, options: ApprovalOptions): Promise<Approved>;
  /**
   * Runs a `compute()` in a box of its own, and stops until it is over. Nothing of it is kept
   * unless it ended well: then the files named in `save` are among those of the app, each at its
   * key. A script that fails, or takes too long, is not tried again: the step throws, with the
   * end of what the script wrote in `details.data.log`. One the server cut off starts again.
   */
  compute<I extends z.ZodType, O extends z.ZodType | undefined, F extends string>(
    name: string,
    definition: ComputeDefinition<I, O, F>,
    input: z.input<I>,
    options?: { save?: Partial<Record<F, string>> },
  ): Promise<Computed<O, F>>;
}

/** Someone, or whoever is in a team when they answer. */
export type Approver = { person: string } | { team: string };

export interface ApprovalOptions {
  to: Approver | readonly Approver[];
  title: string;
  /** What they decide on, by label: `{ amount: 5000 }`. */
  show?: Readonly<Record<string, string | number | boolean | null>>;
  /** How many must say yes; one by default. */
  need?: number;
  within?: Duration;
  /** Lets who started the workflow answer too. */
  self?: boolean;
  /**
   * A yes is signed with the person's passkey: they give it on the sign-in address of the
   * Organization (`signAt` of `approvals.list`), where no code of the app runs. In development
   * nobody signs: `approvals.answer` takes the yes.
   */
  sign?: boolean;
}

export interface Approved {
  status: "approved" | "declined" | "expired";
  answers: ApprovalAnswer[];
}

type Given<O> = O extends z.ZodType ? z.input<O> : unknown;

export type WorkflowDefinition<
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType | undefined = z.ZodType | undefined,
> = Branded & {
  readonly name: string;
  readonly options: Readonly<WorkflowOptions<I, O>>;
  readonly run: (
    input: z.output<I>,
    tools: { step: Step; run: { readonly id: string; readonly startedAt: Date } },
  ) => Promise<Given<O>> | Given<O>;
};

/**
 * A long work, in `workflows/`: `workflow({ name: "purchase", input }, async (input, { step }) => ...)`.
 * Started by code, `await workflows.start(purchase, { requestId })`. Needs `jobs.background` in
 * app.ts.
 */
export function workflow<I extends z.ZodType, O extends z.ZodType | undefined = undefined>(
  options: WorkflowOptions<I, O>,
  run: WorkflowDefinition<I, O>["run"],
): WorkflowDefinition<I, O> {
  const { literal, schemas } = splitOptions({ ...options }, ["input", "output"]);
  return brand(Object.freeze({ name: options.name, options: Object.freeze({ ...options }), run }), {
    kind: "workflow",
    name: options.name,
    options: literal,
    schemas,
  });
}
