// The time of a test (`app.clock`), and what comes due with it: the events, timers and crons of
// the app wait in the same store as on Forgeron Cloud, and are handed over as its host does, one
// after the other so that a test always sees the same order.
import {
  HostState,
  type Attempt,
  type CronJob,
  type LeasedRun,
  type WorkStore,
} from "@stackforge/host-core";
import { memorySqlite } from "@stackforge/testing";

import type { HostTransport } from "../runtime/host.ts";

const UNITS = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 };
/** Runs handed over without the time moving: past this, the app calls itself for ever. */
const AT_ONCE = 10_000;

/** A length of time: milliseconds, or in words: `30s`, `90 minutes`, `3 days`. */
export type Span = number | string;

function msOf(span: Span): number {
  if (typeof span === "number" && span >= 0) return span;
  const [, count, unit] =
    /^(\d+(?:\.\d+)?) ?(s|m|h|d|w|seconds?|minutes?|hours?|days?|weeks?)$/.exec(String(span)) ?? [];
  if (count === undefined || unit === undefined)
    throw new TypeError(`Not a length of time: \`${span}\`. Write 1000, "90s" or "3 days".`);
  return Math.round(Number(count) * UNITS[unit[0] as keyof typeof UNITS] * 1000);
}

/** The app stopped in the middle of a run, as when its server does (`app.crash`). */
class Stopped extends Error {}

export interface ClockOptions {
  now: Date;
  crons: CronJob[];
  runs: () => WorkStore;
  /** Hands one attempt to the app. */
  advance(leased: LeasedRun): Promise<void>;
  /** Does the computes that are due, and says how many there were. */
  compute(): Promise<number>;
  /** An attempt failed; `again` is when the next one comes, `null` when it was the last. */
  failed(run: LeasedRun["run"], error: unknown, again: Date | null): void;
}

export class TestClock {
  #now: number;
  readonly #options: ClockOptions;
  /** Only the times of the crons live here. */
  readonly #crons: HostState;
  readonly #stops: { name: string; afterStep: string | undefined }[] = [];
  #turn: Promise<void> = Promise.resolve();

  constructor(options: ClockOptions) {
    this.#options = options;
    this.#now = options.now.getTime();
    this.#crons = new HostState(memorySqlite(), { now: () => this.#iso(), nextId: (p) => p });
    this.#crons.planCrons(this.#iso(), options.crons);
  }

  #iso(): string {
    return new Date(this.#now).toISOString();
  }

  now(): Date {
    return new Date(this.#now);
  }

  /** The clock jumps: the crons in between do not fire. */
  set(at: string | Date): void {
    const to = new Date(at).getTime();
    if (Number.isNaN(to)) throw new TypeError(`Not a date: \`${String(at)}\`.`);
    this.#now = to;
    const { crons } = this.#options;
    this.#crons.cronsFired(
      crons.map(({ name }) => ({ name, scheduledAt: "" })),
      this.#iso(),
      crons,
    );
  }

  /** `set`, from now. */
  jump(span: Span): void {
    this.set(new Date(this.#now + msOf(span)));
  }

  /** The time passes: all that comes due is handed over at its own time. */
  advance(span: Span): Promise<void> {
    const ms = msOf(span);
    return this.#next(async () => {
      const end = this.#now + ms;
      await this.#deliver();
      for (let at = this.#wake(); at !== null && at <= end; at = this.#wake()) {
        this.#now = Math.max(this.#now, at);
        this.#fire();
        await this.#deliver();
      }
      this.#now = end;
    });
  }

  /** Hands over what is due now: the events of what just ran, mostly. */
  settle(): Promise<void> {
    return this.#next(() => this.#deliver());
  }

  /** One at a time: whoever asks finds the work of the others done. */
  #next(work: () => Promise<void>): Promise<void> {
    const turn = this.#turn.then(work);
    this.#turn = turn.catch(() => undefined);
    return turn;
  }

  #wake(): number | null {
    const cron = this.#crons.nextWake();
    const run = this.#options.runs().nextWake();
    if (cron === null) return run;
    return run === null ? Date.parse(cron) : Math.min(Date.parse(cron), run);
  }

  #fire(): void {
    const { crons, runs } = this.#options;
    const fires = this.#crons.dueCrons(this.#iso(), crons);
    runs().start(
      fires.map(({ name, scheduledAt }) => ({
        id: `${name}@${scheduledAt}`,
        kind: "cron" as const,
        name,
        at: scheduledAt,
        input: null,
      })),
      this.#now,
    );
    this.#crons.cronsFired(fires, this.#iso(), crons);
  }

  async #deliver(): Promise<void> {
    const runs = this.#options.runs();
    let handed = 0;
    for (;;) {
      const due = runs.lease(this.#now);
      // A compute takes no time here: its run goes on at once.
      if (due.length === 0 && (await this.#options.compute()) === 0) return;
      handed += due.length;
      if (handed > AT_ONCE)
        throw new Error(
          `The app never rests: ${AT_ONCE} runs without the time moving, the last one of \`${due[0]?.run.name}\`.`,
        );
      for (const leased of due) {
        const { run } = leased;
        const attempt: Attempt = { id: run.id, attempt: run.attempt };
        try {
          await this.#options.advance(leased);
          runs.finish(attempt, { ok: true }, this.#now);
        } catch (error) {
          if (error instanceof Stopped) {
            // The others of this round are still to come: the host has them in hand.
            runs.reclaim(
              due.map((d) => d.run).filter((other) => other.id !== run.id),
              this.#now,
            );
            continue;
          }
          const { wake } = runs.finish(attempt, { ok: false, error: String(error) }, this.#now);
          this.#options.failed(run, error, wake === null ? null : new Date(wake));
        }
      }
    }
  }

  /** The next run of `name` stops, after a step or at its first call of the host. */
  stop(name: string, afterStep?: string): void {
    this.#stops.push({ name, afterStep });
  }

  /**
   * What the code of `name` calls the host with. If a stop waits for it, the host answers no more
   * from there on, and `run` ends as the run of a server that went down.
   */
  async stoppable(
    name: string,
    transport: HostTransport,
    run: (transport: HostTransport) => Promise<void>,
  ): Promise<void> {
    const index = this.#stops.findIndex((s) => s.name === name);
    const stop = this.#stops[index];
    if (stop === undefined) return run(transport);
    let down = false;
    const cut: HostTransport = {
      call: async (call) => {
        if (stop.afterStep === undefined || down) {
          down = true;
          throw new Stopped(`\`${name}\` stopped.`);
        }
        const reply = await transport.call(call);
        down ||= reply.ok && savesStep(call, stop.afterStep);
        return reply;
      },
    };
    try {
      await run(cut);
    } catch (error) {
      if (!down) throw error;
      this.#stops.splice(index, 1);
      throw new Stopped(`\`${name}\` stopped.`);
    }
    if (down) {
      this.#stops.splice(index, 1);
      throw new Stopped(`\`${name}\` stopped.`);
    }
  }

  /** Runs `attempt` again while the app stops in the middle of it. */
  async restarted(attempt: () => Promise<void>): Promise<void> {
    for (;;) {
      try {
        return await attempt();
      } catch (error) {
        if (!(error instanceof Stopped)) throw error;
      }
    }
  }
}

function savesStep(call: { op: string; args?: unknown }, step: string): boolean {
  const args = (call.args ?? {}) as { step?: unknown; work?: { step?: { name: string } } };
  if (call.op === "step.put") return args.step === step;
  return call.op === "database.batch" && args.work?.step?.name === step;
}
