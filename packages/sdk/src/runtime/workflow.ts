import type { ComputeAnswer, OpArgs, OpResult, RunAdvance } from "@stackforge/contracts/host-api";
import type { Json } from "@stackforge/contracts/realtime";
import type { z } from "zod";

import type { Context } from "../context.ts";
import type { Duration } from "../definition.ts";
import { ERROR_CODES, StackforgeError, isStackforgeError, type ErrorCode } from "../errors.ts";
import type { Approved, Approver, Step, StepInfo } from "../workflow.ts";
import { decode, toJson } from "./codec.ts";
import { WriteConflict } from "./database.ts";

/*
 * One attempt of a workflow. Its function runs from the first line: a step already saved gives its
 * result back, a new one runs and is saved, and when nothing is left but waits the attempt stops.
 *
 * Steps can go side by side (`Promise.all`, `Promise.race`), and what comes first can decide what
 * comes next. So the function gets its results one at a time, in the order they were saved, the
 * first time as every other time: it always takes the same path.
 */

type SavedStep = RunAdvance["steps"][number];
type Wait = NonNullable<NonNullable<OpArgs<"database.batch">["work"]>["waits"]>[number];
type Kind = "run" | "sleep" | "event" | "approval" | "compute";
/** How far the code goes with the steps it was given (`run.replay`). */
export type Replayed = { next: { name: string; kind: Kind }[]; unknown: string[] };

/** What the engine does for the steps. `saved` is called once the host has the step. */
export interface StepHost {
  now(): Date;
  /** Whether a step that may be tried again `retries` times has no try left. */
  isLastTry(retries: number | undefined): boolean;
  run(
    key: string,
    body: (ctx: Context) => Promise<unknown> | unknown,
    saved: (value: Json) => void,
  ): Promise<void>;
  /** Saves that a step failed for good. */
  giveUp(key: string, why: Json, saved: () => void): Promise<void>;
  /** Keeps what the run waits for; `stop`: it stops there. */
  wait(waits: Wait[], stop: boolean): Promise<void>;
}

export type Outcome =
  | { state: "done"; value: unknown }
  | { state: "failed"; error: StackforgeError }
  | { state: "waiting" };

/** How the function itself ended: `broken` by an error of its code, which a new version may fix. */
type Finished = Outcome | { state: "broken"; error: unknown };

const UNITS = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 };

/** The milliseconds of `30s`, `10m`, `6h`, `7d`, `2w`, or of a number of them. */
export function milliseconds(duration: Duration): number {
  const [, count, unit] = /^(\d+(?:\.\d+)?)([smhdw])$/.exec(String(duration)) ?? [];
  const ms =
    typeof duration === "number"
      ? duration
      : Number(count) * UNITS[unit as keyof typeof UNITS] * 1000;
  if (!Number.isFinite(ms) || ms < 0)
    throw new StackforgeError(
      "INVALID_INPUT",
      `A duration is a number and s, m, h, d or w ("7d"), or milliseconds, not "${duration}".`,
    );
  return ms;
}

type ApprovalValue = {
  status: Approved["status"];
  answers: OpResult<"approval.list">["approvals"][number]["answers"];
};
export const answerOf = ({ at, signed, ...answer }: ApprovalValue["answers"][number]) => ({
  ...answer,
  at: new Date(at),
  signed: signed === true,
});

/** Another try may pass; any other code is an answer, the same each time. */
const PASSING = new Set<ErrorCode>(["INTERNAL", "UNAVAILABLE", "RATE_LIMITED"]);
export const isFinal = (error: unknown) =>
  isStackforgeError(error) && !(error instanceof WriteConflict) && !PASSING.has(error.code);

const failureOf = (error: unknown): Json =>
  isStackforgeError(error)
    ? (JSON.parse(JSON.stringify(error)) as Json)
    : { code: "INTERNAL", message: error instanceof Error ? error.message : String(error) };

function errorOf(value: Json): StackforgeError {
  const { code, message, ...details } = value as { code: string; message: string };
  return new StackforgeError(
    code in ERROR_CODES ? (code as ErrorCode) : "INTERNAL",
    message,
    details,
  );
}

/** After everything the function does with the results it has. */
const settled = () => new Promise<void>((done) => setTimeout(done, 0));

/** How long the function may wait for something that is not a step before the attempt fails. */
const MAX_IDLE_MS = 10_000;

export class Course {
  readonly #host: StepHost;
  readonly #run: string;
  readonly #waitsFor: readonly string[];
  /** The steps in the order they were saved; those of this attempt join them. */
  readonly #saved: SavedStep[];
  readonly #known: Map<string, SavedStep>;
  #given = 0;
  /** Saved steps the function did not ask for when their turn came. */
  readonly #late = new Map<string, SavedStep>();
  /** Who waits for which step. */
  readonly #asked = new Map<string, (step: SavedStep) => void>();
  readonly #names = new Map<string, number>();
  readonly #waits: Wait[] = [];
  /** Only looks: what new steps the function asks for, none of which starts. */
  readonly #next: Replayed["next"] | undefined;
  #active = 0;
  /** Grows with each step asked for: the function moved. */
  #moves = 0;
  #giving = false;
  #broken: { error: unknown } | undefined;
  #finished: Finished | undefined;
  #over = false;
  #idle: ReturnType<typeof setTimeout> | undefined;
  #end!: (outcome: Outcome) => void;
  #fail!: (error: unknown) => void;

  constructor(
    host: StepHost,
    run: string,
    waitsFor: readonly string[],
    saved: readonly SavedStep[],
    replay = false,
  ) {
    if (replay) this.#next = [];
    this.#host = host;
    this.#run = run;
    this.#waitsFor = waitsFor;
    this.#saved = [...saved];
    this.#known = new Map(saved.map((step) => [step.name, step]));
  }

  /** The time after that long. */
  #in(duration: Duration): string {
    return new Date(this.#host.now().getTime() + milliseconds(duration)).toISOString();
  }

  /** Runs `body` as far as it goes. Throws when this attempt failed and another may not. */
  go(body: (step: Step) => unknown): Promise<Outcome> {
    return new Promise<Outcome>((end, fail) => {
      this.#end = end;
      this.#fail = fail;
      const finish = (finished: Finished) => {
        this.#finished = finished;
        void this.#give();
      };
      void (async () => body(this.#step))().then(
        (value) => finish({ state: "done", value }),
        (error: unknown) =>
          finish(
            isStackforgeError(error) ? { state: "failed", error } : { state: "broken", error },
          ),
      );
    });
  }

  /** Where {@link go} stopped, for a course that only looks. */
  get replayed(): Replayed {
    return { next: this.#next ?? [], unknown: [...this.#late.keys()] };
  }

  readonly #step: Step = {
    run: async (name, body, options = {}) => {
      const step = await this.#ask(name, "run", (key) => void this.#do(key, body, options.retries));
      if (step.failed === true) throw errorOf(step.value);
      return step.value as never;
    },
    sleep: async (name, duration) => {
      const at = new Date(this.#host.now().getTime() + milliseconds(duration));
      await this.#step.sleepUntil(name, at);
    },
    sleepUntil: async (name, date) => {
      const at = new Date(date);
      if (Number.isNaN(at.getTime()))
        throw new StackforgeError("INVALID_INPUT", `The step \`${name}\` waits for no valid date.`);
      await this.#ask(name, "sleep", (step) => {
        this.#waits.push({ step, at: at.toISOString() });
      });
    },
    waitFor: async (name, { event, match, within }) => {
      if (!this.#waitsFor.includes(event.name))
        throw new StackforgeError(
          "INTERNAL",
          `The event \`${event.name}\` is not declared in the \`waitsFor\` of the workflow.`,
        );
      const at = within === undefined ? undefined : this.#in(within);
      const fields = Object.entries(match ?? {}).filter(([, value]) => value !== undefined);
      const { value } = await this.#ask(name, "event", (step) => {
        this.#waits.push({
          step,
          ...(at === undefined ? {} : { at }),
          event: {
            name: event.name,
            ...(fields.length === 0
              ? {}
              : { match: Object.fromEntries(fields) as Record<string, string> }),
          },
        });
      });
      const payload = event.payload as z.ZodType;
      return value === null ? null : (payload.parse(decode(value, payload)) as never);
    },
    approval: async (name, { to, title, show, link, need, within, self, sign }) => {
      const { value } = await this.#ask(name, "approval", (step) => {
        this.#waits.push({
          step,
          ...(within === undefined ? {} : { at: this.#in(within) }),
          approval: {
            title,
            to: Array.isArray(to) ? [...(to as readonly Approver[])] : [to as Approver],
            ...(show === undefined ? {} : { show: { ...show } }),
            ...(link === undefined ? {} : { link }),
            ...(need === undefined ? {} : { need }),
            ...(self === undefined ? {} : { self }),
            ...(sign === undefined ? {} : { sign }),
          },
        });
      });
      const { status, answers } = value as unknown as ApprovalValue;
      return { status, answers: answers.map(answerOf) };
    },
    compute: async (name, { name: compute, options }, input, { save = {} } = {}) => {
      const parsed = options.input.parse(input);
      const keys = save as Record<string, string>;
      const unknown = Object.keys(keys).find((file) => !options.outputs?.includes(file as never));
      if (unknown !== undefined)
        throw new StackforgeError(
          "INTERNAL",
          `The compute \`${compute}\` leaves no \`${unknown}\`: name it in its \`outputs\`.`,
        );
      const { value } = await this.#ask(name, "compute", (step) => {
        this.#waits.push({
          step,
          compute: {
            name: compute,
            input: toJson(parsed) as Json,
            files: { ...options.files?.(parsed as never) },
            save: { ...keys },
          },
        });
      });
      const answer = value as unknown as ComputeAnswer;
      if (answer.status === "failed")
        throw new StackforgeError(
          "INTERNAL",
          `The compute \`${compute}\` failed: ${answer.error}`,
          answer.log === "" ? {} : { data: { log: answer.log } },
        );
      const files = Object.entries(answer.files).map(([file, size]) => [
        file,
        { key: keys[file] ?? "", size },
      ]);
      const { output } = options;
      return {
        output: output === undefined ? null : output.parse(decode(answer.output, output)),
        files: Object.fromEntries(files),
      } as never;
    },
  };

  /** The step of this name, once it is saved and its turn has come; `start` when it is new. */
  #ask(name: string, kind: Kind, start: (key: string) => void): Promise<SavedStep> {
    if (!/^[^#]{1,100}$/.test(name))
      throw new StackforgeError(
        "INTERNAL",
        `A step's name has 1 to 100 characters and no #, not "${name}".`,
      );
    const count = (this.#names.get(name) ?? 0) + 1;
    this.#names.set(name, count);
    const key = count === 1 ? name : `${name}#${count}`;
    this.#moves += 1;
    return new Promise((give) => {
      if (this.#over) return;
      const known = this.#known.get(key);
      if (known === undefined) {
        this.#asked.set(key, give);
        if (this.#next !== undefined) this.#next.push({ name: key, kind });
        else if (this.#broken === undefined) start(key);
      } else if ((known.kind ?? "run") !== kind) {
        const was = known.kind ?? "run";
        this.#stop();
        this.#fail(
          new StackforgeError(
            "INTERNAL",
            `The step \`${key}\` of this run was saved as "${was}" and the code now asks for "${kind}": give the new one another name.`,
          ),
        );
        return;
      } else if (this.#late.delete(key)) give(known);
      else this.#asked.set(key, give);
      void this.#give();
    });
  }

  async #do(
    key: string,
    body: (ctx: Context, step: StepInfo) => unknown,
    retries: number | undefined,
  ): Promise<void> {
    const keep = (step: SavedStep) => {
      this.#known.set(key, step);
      this.#saved.push(step);
    };
    this.#active += 1;
    try {
      await this.#host.run(
        key,
        (ctx) => body(ctx, { key: `${this.#run}/${key}` }),
        (value) => keep({ name: key, value }),
      );
    } catch (error) {
      try {
        if (!isFinal(error) && !this.#host.isLastTry(retries)) throw error;
        const why = failureOf(error);
        await this.#host.giveUp(key, why, () => keep({ name: key, value: why, failed: true }));
      } catch (again) {
        this.#broken ??= { error: again };
      }
    }
    this.#active -= 1;
    void this.#give();
  }

  /** Gives the function its results, one at a time, then sees whether anything is left to do. */
  async #give(): Promise<void> {
    if (this.#giving) return;
    this.#giving = true;
    for (;;) {
      const next = this.#saved[this.#given];
      const moves = this.#moves;
      if (next === undefined || !this.#asked.has(next.name)) await settled();
      if (this.#over) return;
      if (next === undefined) {
        if (this.#saved.length > this.#given || moves !== this.#moves) continue;
        break;
      }
      this.#given += 1;
      const give = this.#asked.get(next.name);
      this.#asked.delete(next.name);
      if (give === undefined) this.#late.set(next.name, next);
      else {
        give(next);
        await settled();
      }
    }
    this.#giving = false;
    if (this.#active === 0) await this.#rest();
  }

  /** Nothing runs any more: the attempt ends here, one way or another. */
  async #rest(): Promise<void> {
    const finished = this.#finished;
    if (finished === undefined && this.#next !== undefined && this.#next.length > 0) {
      this.#stop();
      this.#end({ state: "waiting" });
      return;
    }
    if (this.#broken === undefined && finished === undefined && this.#waits.length === 0) {
      clearTimeout(this.#idle);
      this.#idle = setTimeout(() => {
        this.#stop();
        this.#fail(
          new StackforgeError("INTERNAL", "The workflow waits for something that is not a step."),
        );
      }, MAX_IDLE_MS);
      return;
    }
    this.#stop();
    try {
      if (this.#broken !== undefined) {
        // What goes on beside the step that failed keeps its time.
        if (this.#waits.length > 0) await this.#host.wait(this.#waits, false);
        throw this.#broken.error;
      }
      if (finished === undefined) {
        await this.#host.wait(this.#waits, true);
        this.#end({ state: "waiting" });
      } else if (finished.state === "broken") throw finished.error;
      else this.#end(finished);
    } catch (error) {
      this.#fail(error);
    }
  }

  #stop(): void {
    this.#over = true;
    clearTimeout(this.#idle);
  }
}
