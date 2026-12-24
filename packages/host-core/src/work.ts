/**
 * The runs of an app: the work it asked for and that must happen, whatever stops in between. An
 * event for a handler, a timer, a firing of a cron. They live in the app's own database, beside
 * its tables, so that one transaction saves the rows an action writes and the work it starts, or
 * the rows of a step and the step itself. sf-host's `work.rs` keeps the same tables and gives the
 * same answers.
 *
 * A run waits (`ready`, with the time it wakes), is handed to the app (`running`) and ends
 * (`done`, or `failed` after its last try). Each time it is handed over it gets a new `attempt`:
 * what an older attempt still sends is refused, so two copies of a run never both write.
 */
import {
  hostError,
  limits,
  operations,
  type OpResult,
  type RunAdvance,
} from "@stackforge/contracts/host-api";
import type { z } from "zod";

import { byteLength } from "./bytes.ts";
import { scalar, type SqlCell, type SqlDriver } from "./driver.ts";
import { Failure } from "./failure.ts";

export type Work = NonNullable<z.output<(typeof operations)["database.batch"]["args"]>["work"]>;
type Start = Omit<NonNullable<Work["start"]>[number], "kind"> & { kind: DueRun["kind"] };

/** A run handed to the app, as the callback `run.advance` carries it. */
export type DueRun = RunAdvance["run"];
export interface LeasedRun {
  run: DueRun;
  steps: RunAdvance["steps"];
}
/** One attempt of a run. */
export type Attempt = Pick<DueRun, "id" | "attempt">;
export type RunOutcome = { ok: true } | { ok: false; error: string };

/** Runs of one app handed over at the same time, at most: a slow one does not hold the others. */
export const PARALLEL_RUNS = 10;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS _sf_run (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL, name TEXT NOT NULL, key TEXT, input TEXT NOT NULL, person TEXT,
    state TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0,
    wake INTEGER, due_at INTEGER NOT NULL, ended_at INTEGER, error TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS _sf_run_key ON _sf_run (name, key) WHERE key IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS _sf_run_wake ON _sf_run (wake) WHERE wake IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS _sf_run_running ON _sf_run (id) WHERE state = 'running'`,
  `CREATE INDEX IF NOT EXISTS _sf_run_ended ON _sf_run (state, ended_at) WHERE ended_at IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS _sf_step (run TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY (run, name))`,
];

const SECOND = 1000;
const DAY = 86_400 * SECOND;
/** The wait before each new try, in seconds: about a day in all. */
const DELAYS = [10, 30, 120, 600, 1800, 7200, 21_600, 54_000];
/** A cron comes back by itself: it is tried again only while its time is near. */
const CRON_TRIES = 4;
/** How long a run that ended stays readable: done, then failed. */
const KEEP = { done: 7 * DAY, failed: 30 * DAY };

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const parse = (cell: SqlCell | undefined) => JSON.parse(String(cell ?? "null")) as never;

export class WorkStore {
  readonly #sql: SqlDriver;

  constructor(sql: SqlDriver) {
    this.#sql = sql;
    for (const statement of SCHEMA) sql.exec(statement);
  }

  #changes(): number {
    return Number(scalar(this.#sql.exec("SELECT changes()")));
  }

  /** Saves the work of a batch, in the batch's own transaction. */
  apply(work: Work, now: number): void {
    const { run, step, end, cancel = [], start = [] } = work;
    if (run !== undefined) this.#holds(run);
    else if (step !== undefined || end === true)
      throw new Failure(hostError("malformed_call", "A step, or an end, needs its run."));
    if (run !== undefined && step !== undefined) this.#step(run.id, step);
    if (run !== undefined && end === true) this.#end(run.id, "done", null, now);
    for (const { name, id, key } of cancel) {
      const by = id !== undefined ? "id" : "key";
      this.#sql.exec(
        `DELETE FROM _sf_run WHERE state = 'ready' AND kind = 'timer' AND name = ? AND ${by} = ?`,
        [name, id ?? key ?? null],
      );
    }
    this.start(start, now);
  }

  /** Refuses what an attempt sends once the run went on without it. */
  #holds({ id, attempt }: Attempt): void {
    const held = this.#sql.exec(
      "SELECT 1 FROM _sf_run WHERE id = ? AND attempt = ? AND state = 'running'",
      [id, attempt],
    ).rows;
    if (held.length === 0)
      throw new Failure(
        hostError("unavailable", "This attempt of the run is over: another one took its place."),
      );
  }

  #step(run: string, { name, value }: { name: string; value: unknown }): void {
    const text = JSON.stringify(value);
    if (byteLength(text) > limits.step_value_bytes)
      throw new Failure(
        hostError("too_large", `A step value holds at most ${limits.step_value_bytes} bytes.`),
      );
    this.#sql.exec("INSERT OR IGNORE INTO _sf_step (run, name, value) VALUES (?, ?, ?)", [
      run,
      name,
      text,
    ]);
    // Two steps of one name side by side: the second must not write its rows as well.
    if (this.#changes() === 0)
      throw new Failure(
        hostError("constraint_failed", `The step \`${name}\` of this run is already saved.`),
      );
    // It moved on: this attempt counts as the first since the step.
    this.#sql.exec("UPDATE _sf_run SET tries = 1 WHERE id = ?", [run]);
  }

  /**
   * Keeps new runs. A key names one run: a second start with it is ignored (`replace`: takes the
   * place of the one that waits; one already handed over goes on, without its key).
   */
  start(runs: readonly Start[], now: number): void {
    for (const run of runs) {
      const input = JSON.stringify(run.input ?? null);
      if (byteLength(input) > limits.queue_message_bytes)
        throw new Failure(
          hostError(
            "too_large",
            `The input of a run holds at most ${limits.queue_message_bytes} bytes.`,
          ),
        );
      if (run.replace === true && run.key !== undefined) {
        const of = [run.name, run.key];
        this.#sql.exec("DELETE FROM _sf_run WHERE state = 'ready' AND name = ? AND key = ?", of);
        this.#sql.exec("UPDATE _sf_run SET key = NULL WHERE name = ? AND key = ?", of);
      }
      const at = run.at === undefined ? now : Date.parse(run.at);
      this.#sql.exec(
        `INSERT OR IGNORE INTO _sf_run (id, kind, name, key, input, person, state, wake, due_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?)`,
        [
          run.id,
          run.kind,
          run.name,
          run.key ?? null,
          input,
          run.person === undefined ? null : JSON.stringify(run.person),
          at,
          at,
        ],
      );
    }
  }

  /** The run of a name by its id, or the last one of its key. */
  find(by: { name: string; id: string } | { name: string; key: string }): OpResult<"database.run"> {
    const [column, value] = "id" in by ? ["id", by.id] : ["key", by.key];
    const row = this.#sql.exec(
      `SELECT id, state, wake, tries FROM _sf_run WHERE name = ? AND ${column} = ?`,
      [by.name, value],
    ).rows[0];
    if (row === undefined) return { run: null };
    const [id, state, wake, tries] = row;
    return {
      run: {
        id: String(id),
        state: String(state) as "ready",
        at: wake === null ? null : iso(Number(wake)),
        attempts: Number(tries),
      },
    };
  }

  /** Hands over the runs whose time has come, the earliest first, as far as there is room. */
  lease(now: number): LeasedRun[] {
    const room = Math.max(0, PARALLEL_RUNS - this.running());
    const due = this.#sql.exec(
      `SELECT id, kind, name, input, person, attempt, tries, due_at FROM _sf_run
       WHERE wake <= ? ORDER BY wake, seq LIMIT ?`,
      [now, room],
    ).rows;
    return due.map(([id, kind, name, input, person, last, tries, dueAt]) => {
      // Grows even when the database goes back to an older copy: no number serves twice.
      const attempt = Math.max(Number(last) + 1, now);
      this.#sql.exec(
        "UPDATE _sf_run SET state = 'running', attempt = ?, tries = tries + 1, wake = NULL WHERE id = ?",
        [attempt, id ?? null],
      );
      return {
        run: {
          id: String(id),
          kind: String(kind) as DueRun["kind"],
          name: String(name),
          input: parse(input),
          person: parse(person),
          attempt,
          tries: Number(tries) + 1,
          scheduled_at: iso(Number(dueAt)),
        },
        steps: this.#sql
          .exec("SELECT name, value FROM _sf_step WHERE run = ? ORDER BY rowid", [id ?? null])
          .rows.map(([step, value]) => ({ name: String(step), value: parse(value) })),
      };
    });
  }

  /** How many runs the app has in hand. */
  running(): number {
    return Number(scalar(this.#sql.exec("SELECT count(*) FROM _sf_run WHERE state = 'running'")));
  }

  /**
   * What became of an attempt. The run is done, or tried again later, or given up: the answer
   * says when it wakes, `null` when it does not. An attempt that is no longer the last changes
   * nothing: the app ended the run itself with its last writes, or another attempt has it.
   */
  finish({ id, attempt }: Attempt, outcome: RunOutcome, now: number): { wake: number | null } {
    const row = this.#sql.exec(
      "SELECT kind, tries FROM _sf_run WHERE id = ? AND attempt = ? AND state = 'running'",
      [id, attempt],
    ).rows[0];
    if (row === undefined) return { wake: null };
    if (outcome.ok) {
      this.#end(id, "done", null, now);
      return { wake: null };
    }
    const tries = Number(row[1]);
    const delay = DELAYS[tries - 1];
    if (delay === undefined || (row[0] === "cron" && tries >= CRON_TRIES)) {
      this.#end(id, "failed", outcome.error, now);
      return { wake: null };
    }
    const wake = now + delay * SECOND;
    this.#sql.exec("UPDATE _sf_run SET state = 'ready', wake = ?, error = ? WHERE id = ?", [
      wake,
      outcome.error,
      id,
    ]);
    return { wake };
  }

  /** The attempts whose host stopped (those not in `held`) are over: their runs start again. */
  reclaim(held: readonly Attempt[], now: number): void {
    const known = new Set(held.map(({ id, attempt }) => `${attempt} ${id}`));
    const running = this.#sql.exec(
      "SELECT id, attempt, tries FROM _sf_run WHERE state = 'running'",
    ).rows;
    for (const [id, attempt, tries] of running) {
      if (known.has(`${String(attempt)} ${String(id)}`)) continue;
      const lost = { id: String(id), attempt: Number(attempt) };
      const { wake } = this.finish(lost, { ok: false, error: "The host stopped during it." }, now);
      // The first time, it is more likely the host's doing than the run's: no wait.
      if (wake !== null && Number(tries) === 1)
        this.#sql.exec("UPDATE _sf_run SET wake = ? WHERE id = ?", [now, lost.id]);
    }
  }

  /** Puts back runs that could not be handed over, as if they had not been. */
  release(runs: readonly Attempt[], wake: number): void {
    for (const { id, attempt } of runs)
      this.#sql.exec(
        `UPDATE _sf_run SET state = 'ready', tries = tries - 1, wake = ?
         WHERE id = ? AND attempt = ? AND state = 'running'`,
        [wake, id, attempt],
      );
  }

  /** When the next run is due, or null when none waits. */
  nextWake(): number | null {
    const at = scalar(this.#sql.exec("SELECT min(wake) FROM _sf_run WHERE wake IS NOT NULL"));
    return at === null ? null : Number(at);
  }

  #end(id: string, state: "done" | "failed", error: string | null, now: number): void {
    this.#sql.exec(
      "UPDATE _sf_run SET state = ?, wake = NULL, ended_at = ?, error = ? WHERE id = ?",
      [state, now, error, id],
    );
    // What ended long ago goes a little at a time, with those that end now.
    const old = this.#sql.exec(
      `SELECT id FROM _sf_run WHERE state = 'done' AND ended_at <= ?
       UNION ALL SELECT id FROM _sf_run WHERE state = 'failed' AND ended_at <= ? LIMIT 5`,
      [now - KEEP.done, now - KEEP.failed],
    ).rows;
    for (const [gone] of old) {
      this.#sql.exec("DELETE FROM _sf_step WHERE run = ?", [gone ?? null]);
      this.#sql.exec("DELETE FROM _sf_run WHERE id = ?", [gone ?? null]);
    }
  }
}
