/**
 * The runs of an app: the work it asked for and that must happen, whatever stops in between. An
 * event for a handler, a timer, a firing of a cron, a workflow. They live in the app's own database, beside
 * its tables, so that one transaction saves the rows an action writes and the work it starts, or
 * the rows of a step and the step itself. sf-host's `work.rs` keeps the same tables and gives the
 * same answers.
 *
 * A run waits for its turn (`ready`, with the time it wakes), is handed to the app (`running`) and
 * ends (`done`, `cancelled`, or `failed` after its last try). A workflow can also stop until a time
 * or an event (`waiting`): what it waits for becomes a step when it is handed over again, so the
 * app finds its steps in one order, always the same. Each time it is handed over it gets a new `attempt`:
 * what an older attempt still sends is refused, so two copies of a run never both write.
 */
import {
  hostError,
  limits,
  operations,
  type ComputeAnswer,
  type OpArgs,
  type OpResult,
  type RunAdvance,
  type RunReplayReply,
} from "@stackforge/contracts/host-api";
import type { Json } from "@stackforge/contracts/realtime";
import type { z } from "zod";

import { byteLength } from "./bytes.ts";
import { scalar, type SqlCell, type SqlDriver } from "./driver.ts";
import { Failure } from "./failure.ts";
import { WEBHOOK_BYTES } from "./webhooks.ts";

export type Work = NonNullable<z.output<(typeof operations)["database.batch"]["args"]>["work"]>;
export type Start = Omit<NonNullable<Work["start"]>[number], "kind"> & {
  kind: DueRun["kind"];
  /** How many apps led each other to this run: the host says it, never the app. */
  hops?: number;
};

type Once = NonNullable<OpResult<"database.batch">["once"]>;

/** A run handed to the app, as the callback `run.advance` carries it. */
export type DueRun = RunAdvance["run"];
export interface LeasedRun {
  run: DueRun;
  steps: RunAdvance["steps"];
  /** For the ticket of the run: what it starts, calls or tells is as far. */
  hops: number;
  /** The version of the app that had it last, as {@link WorkStore.ranBy} kept it. */
  code: string | null;
  /** What it waited for when it rested; `null` when it did not. The last of `steps` may be of them. */
  rested: Extract<RunReplayReply, { state: "replayed" }>["next"] | null;
}
/** One try of a compute: another try of the same step has another `attempt`. */
export interface ComputeTry {
  run: string;
  step: string;
  attempt: number;
}

/** One try of a compute (`compute()`), handed to who runs it. */
export interface LeasedCompute extends ComputeTry {
  name: string;
  input: Json;
  /** The files of the app it starts with, by the name they have in its folder. */
  files: Record<string, string>;
  /** Where the files it leaves go, by the name they had. */
  save: Record<string, string>;
}
/** A person, with the teams they are in now. */
export interface Member {
  person: string;
  teams: readonly string[];
}
type Answers = OpResult<"approval.list">["approvals"][number]["answers"];

/** Whether a version of the app follows the path a run took with another one. */
export function follows({ rested }: LeasedRun, reply: RunReplayReply): boolean {
  if (reply.state !== "replayed" || reply.unknown.length > 0) return false;
  // Not at rest: it failed, and the new code may be what repairs it.
  if (rested === null) return true;
  const names = (waits: { name: string; kind: string }[]) =>
    waits
      .map(({ name, kind }) => `${kind} ${name}`)
      .toSorted()
      .join("\n");
  return names(reply.next) === names(rested);
}
/** The steps a run had when it rested: without what came since. */
export const stepsAtRest = ({ steps, rested }: LeasedRun) =>
  steps.filter(({ name }) => rested?.some((wait) => wait.name === name) !== true);

/** One attempt of a run. */
export type Attempt = Pick<DueRun, "id" | "attempt">;
export type RunOutcome = { ok: true } | { ok: false; error: string };

/** Runs of one app handed over at the same time, at most: a slow one does not hold the others. */
export const PARALLEL_RUNS = 10;

/** The most the delivery of a webhook takes: its body, its id and its event. */
const WEBHOOK_INPUT_BYTES = WEBHOOK_BYTES + 4096;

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
  // What a workflow waits for. Over: `due` says since when, and `value` what the step gives. The
  // row stays after, for `signal`: the next wait for the same event wants a later one.
  `CREATE TABLE IF NOT EXISTS _sf_wait (run TEXT NOT NULL, step TEXT NOT NULL, event TEXT,
    match TEXT, at INTEGER, due INTEGER, value TEXT, signal INTEGER, given INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (run, step))`,
  `CREATE INDEX IF NOT EXISTS _sf_wait_event ON _sf_wait (event) WHERE due IS NULL`,
  // The events that workflows wait for, while one goes on: an event may come before the wait.
  `CREATE TABLE IF NOT EXISTS _sf_signal (seq INTEGER PRIMARY KEY, name TEXT NOT NULL,
    payload TEXT NOT NULL)`,
  // The approvals runs ask for, and who said what. They stay as long as their run.
  `CREATE TABLE IF NOT EXISTS _sf_approval (run TEXT NOT NULL, step TEXT NOT NULL,
    title TEXT NOT NULL, show TEXT NOT NULL, who TEXT NOT NULL, need INTEGER NOT NULL,
    self INTEGER NOT NULL, asked_at INTEGER NOT NULL, until INTEGER, state TEXT NOT NULL,
    PRIMARY KEY (run, step))`,
  `CREATE INDEX IF NOT EXISTS _sf_approval_open ON _sf_approval (asked_at) WHERE state = 'open'`,
  `CREATE TABLE IF NOT EXISTS _sf_answer (run TEXT NOT NULL, step TEXT NOT NULL,
    person TEXT NOT NULL, approved INTEGER NOT NULL, comment TEXT, at INTEGER NOT NULL,
    PRIMARY KEY (run, step, person))`,
  // The computes runs ask for, given to whoever has the boxes, and over with their run.
  `CREATE TABLE IF NOT EXISTS _sf_compute (seq INTEGER PRIMARY KEY, run TEXT NOT NULL,
    step TEXT NOT NULL, name TEXT NOT NULL, args TEXT NOT NULL, state TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, wake INTEGER,
    UNIQUE (run, step))`,
  `CREATE INDEX IF NOT EXISTS _sf_compute_wake ON _sf_compute (wake) WHERE wake IS NOT NULL`,
  // The actions asked with a key: who has them (`attempt`, null once done), and their answer.
  `CREATE TABLE IF NOT EXISTS _sf_once (key TEXT PRIMARY KEY, digest TEXT NOT NULL, attempt TEXT,
    result TEXT, until INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS _sf_once_until ON _sf_once (until)`,
];
/** Columns that came after the tables: an app installed before gets them here. */
const ADDED = [
  ["_sf_run", "since", "INTEGER NOT NULL DEFAULT 0"],
  ["_sf_run", "output", "TEXT"],
  ["_sf_run", "sequence", "TEXT"],
  // Who started it, as their ticket says: what they started, a run it starts is theirs too.
  ["_sf_run", "starter", "TEXT"],
  // How many apps led each other to it, as the ticket that started it says.
  ["_sf_run", "hops", "INTEGER NOT NULL DEFAULT 0"],
  // The version of the app that had it last: a new one takes it only when its code follows.
  ["_sf_run", "code", "TEXT"],
  // Whether a yes is signed, and what the person signed with their passkey, to check it later.
  ["_sf_approval", "sign", "INTEGER NOT NULL DEFAULT 0"],
  ["_sf_answer", "signature", "TEXT"],
  ["_sf_approval", "link", "TEXT"],
  ["_sf_step", "kind", "TEXT NOT NULL DEFAULT 'run'"],
  ["_sf_step", "failed", "INTEGER NOT NULL DEFAULT 0"],
] as const;
const ADDED_INDEXES = [
  `CREATE INDEX IF NOT EXISTS _sf_run_sequence ON _sf_run (name, sequence) WHERE sequence IS NOT NULL
    AND ended_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS _sf_run_workflow ON _sf_run (since) WHERE kind = 'workflow'
    AND ended_at IS NULL`,
];
/** The runs that go on, and the workflows among them: what those two indexes hold. */
const LIVE = "ended_at IS NULL";
/** What a wait `w` is, as its step says it. */
const WAIT_KIND = `CASE WHEN event IS NOT NULL THEN 'event' WHEN EXISTS (SELECT 1
  FROM _sf_approval a WHERE a.run = w.run AND a.step = w.step) THEN 'approval' WHEN EXISTS (SELECT 1
  FROM _sf_compute c WHERE c.run = w.run AND c.step = w.step) THEN 'compute' ELSE 'sleep' END`;

const SECOND = 1000;
const DAY = 86_400 * SECOND;
/** The wait before each new try, in seconds: about a day in all. */
const DELAYS = [10, 30, 120, 600, 1800, 7200, 21_600, 54_000];
/** A cron comes back by itself: it is tried again only while its time is near. */
const CRON_TRIES = 4;
/** How long a run that ended stays readable: done, then failed. */
const KEEP = { done: 7 * DAY, failed: 30 * DAY };

/** How long an action asked with a key is held by an attempt that says nothing more. */
const ONCE_HELD = 60 * SECOND;
/** How long its answer is given again. */
const ONCE_KEPT = DAY;

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const parse = (cell: SqlCell | undefined) => JSON.parse(String(cell ?? "null")) as never;

function stepText(value: unknown): string {
  const text = JSON.stringify(value);
  if (byteLength(text) > limits.step_value_bytes)
    throw new Failure(
      hostError("too_large", `A step value holds at most ${limits.step_value_bytes} bytes.`),
    );
  return text;
}

/** The fields to match, always written the same way: two waits for the same thing are told so. */
const sorted = (match: Record<string, unknown>) =>
  JSON.stringify(Object.entries(match).toSorted(([a], [b]) => (a < b ? -1 : 1)));

/** Whether an event has the fields a wait asks for. */
function matches(match: SqlCell, payload: unknown): boolean {
  if (match === null) return true;
  if (payload === null || typeof payload !== "object") return false;
  return (JSON.parse(String(match)) as [string, unknown][]).every(
    ([field, value]) =>
      Object.hasOwn(payload, field) && (payload as Record<string, unknown>)[field] === value,
  );
}

/** Who started a run: their ticket said so, else the app did (a run that a job started). */
const STARTER = "coalesce(r.starter, r.person ->> '$.id')";

/** The same, when it is a person: a run that nobody started has the name of its job there. */
const ASKER = `coalesce(r.starter, CASE WHEN r.person ->> '$.kind' = 'user'
  THEN r.person ->> '$.id' END)`;

/** Why a person may not answer an approval, or null. */
function mayAnswer(by: Member, who: SqlCell, self: SqlCell, starter: SqlCell): string | null {
  const asked = (JSON.parse(String(who)) as { person?: string; team?: string }[]).some(
    ({ person, team }) =>
      person === undefined ? by.teams.includes(String(team)) : person === by.person,
  );
  if (!asked) return "This approval does not exist, or is not for this person.";
  if (Number(self) === 0 && starter === by.person)
    return "Nobody approves what they asked for themselves.";
  return null;
}

export class WorkStore {
  readonly #sql: SqlDriver;

  constructor(sql: SqlDriver) {
    this.#sql = sql;
    for (const statement of SCHEMA) sql.exec(statement);
    for (const [table, column, type] of ADDED) {
      const made = scalar(sql.exec("SELECT sql FROM sqlite_master WHERE name = ?", [table]));
      if (!new RegExp(`\\b${column} ${type.split(" ")[0]}\\b`).test(String(made)))
        sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
    for (const statement of ADDED_INDEXES) sql.exec(statement);
  }

  #changes(): number {
    return Number(scalar(this.#sql.exec("SELECT changes()")));
  }

  /** Saves the work of a batch, in the batch's own transaction. */
  apply(work: Work, now: number, by: string | null = null, hops = 0): Once | undefined {
    const { run, step, waits, park, end, cancel = [], start = [], signal = [] } = work;
    if (run !== undefined) this.#holds(run);
    else if (step !== undefined || waits !== undefined || park === true || end === true)
      throw new Failure(hostError("malformed_call", "A step, a wait or an end needs its run."));
    if (run !== undefined) {
      if (step !== undefined) this.#step(run.id, step);
      for (const wait of waits ?? []) this.#wait(run.id, wait, now);
      if (end === true) this.#close(run.id, work, now);
      else if (park === true) this.#park(run.id, now);
    }
    for (const { name, id, key, kind } of cancel) {
      const by = id !== undefined ? "id" : "key";
      if (kind === "workflow") {
        const live = this.#sql.exec(
          `SELECT id FROM _sf_run WHERE kind = 'workflow' AND name = ? AND ${by} = ? AND ${LIVE}`,
          [name, id ?? key ?? null],
        ).rows;
        // In hand, its attempt is over: what it still sends is refused.
        for (const [found] of live) this.#end(String(found), "cancelled", null, now);
        continue;
      }
      this.#sql.exec(
        `DELETE FROM _sf_run WHERE state = 'ready' AND kind = 'timer' AND name = ? AND ${by} = ?`,
        [name, id ?? key ?? null],
      );
    }
    const from =
      by ??
      (run === undefined
        ? null
        : scalar(this.#sql.exec("SELECT starter FROM _sf_run WHERE id = ?", [run.id])));
    const started = start.map((s) => ({ ...s, hops }));
    this.start(started, now, from === null ? null : String(from));
    for (const { name, payload } of signal) this.#signal(name, payload, now);
    return work.once === undefined ? undefined : this.#once(work.once, now);
  }

  /** Takes, keeps or gives back an action asked with a key. */
  #once(
    { do: what, key, attempt, digest = "", result }: NonNullable<Work["once"]>,
    now: number,
  ): Once | undefined {
    if (what === "drop") {
      this.#sql.exec("DELETE FROM _sf_once WHERE key = ? AND attempt = ?", [key, attempt]);
      return undefined;
    }
    if (what === "keep") {
      this.#sql.exec(
        "UPDATE _sf_once SET attempt = NULL, result = ?, until = ? WHERE key = ? AND attempt = ?",
        [result === undefined ? null : stepText(result), now + ONCE_KEPT, key, attempt],
      );
      if (this.#changes() === 0)
        throw new Failure(
          hostError("unavailable", "This took too long: another call with the same key took over."),
        );
      return undefined;
    }
    this.#sql.exec("DELETE FROM _sf_once WHERE until <= ?", [now]);
    this.#sql.exec(
      "INSERT OR IGNORE INTO _sf_once (key, digest, attempt, until) VALUES (?, ?, ?, ?)",
      [key, digest, attempt, now + ONCE_HELD],
    );
    if (this.#changes() > 0) return { state: "new", digest };
    const [first, holder, answer] = this.#sql.exec(
      "SELECT digest, attempt, result FROM _sf_once WHERE key = ?",
      [key],
    ).rows[0]!;
    return {
      state: holder === null ? "done" : "running",
      digest: String(first),
      ...(answer === null ? {} : { result: parse(answer) }),
    };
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

  #step(run: string, { name, value, failed }: NonNullable<Work["step"]>): void {
    const text = stepText(value);
    this.#room(run);
    this.#sql.exec(
      "INSERT OR IGNORE INTO _sf_step (run, name, value, failed) VALUES (?, ?, ?, ?)",
      [run, name, text, failed === true ? 1 : 0],
    );
    // Two steps of one name side by side: the second must not write its rows as well.
    if (this.#changes() === 0)
      throw new Failure(
        hostError("constraint_failed", `The step \`${name}\` of this run is already saved.`),
      );
    // It moved on: this attempt counts as the first since the step.
    this.#sql.exec("UPDATE _sf_run SET tries = 1 WHERE id = ?", [run]);
  }

  /** Refuses one more step, or wait, to a run that has too many: a loop that never ends. */
  #room(run: string): void {
    const count = scalar(
      this.#sql.exec(
        `SELECT (SELECT count(*) FROM _sf_step WHERE run = ?)
          + (SELECT count(*) FROM _sf_wait WHERE run = ? AND given = 0)`,
        [run, run],
      ),
    );
    if (Number(count) >= limits.run_steps)
      throw new Failure(
        hostError("too_large", `A run has at most ${limits.run_steps} steps: start another one.`),
      );
  }

  /** Keeps what a run waits for. An event that came since the run started may already answer. */
  #wait(
    run: string,
    { step, at, event, approval, compute }: NonNullable<Work["waits"]>[number],
    now: number,
  ): void {
    const known = this.#sql.exec(
      `SELECT 1 FROM _sf_wait WHERE run = ? AND step = ?
       UNION ALL SELECT 1 FROM _sf_step WHERE run = ? AND name = ?`,
      [run, step, run, step],
    ).rows;
    if (known.length > 0) return;
    this.#room(run);
    const match = event?.match === undefined ? null : sorted(event.match);
    const name = event?.name ?? null;
    this.#sql.exec("INSERT INTO _sf_wait (run, step, event, match, at) VALUES (?, ?, ?, ?, ?)", [
      run,
      step,
      name,
      match,
      at === undefined ? null : Date.parse(at),
    ]);
    if (approval !== undefined) {
      const { title, show = {}, link = null, to, need = 1, self, sign } = approval;
      const text = JSON.stringify(show);
      if (byteLength(text) > limits.queue_message_bytes)
        throw new Failure(
          hostError("too_large", `An approval shows at most ${limits.queue_message_bytes} bytes.`),
        );
      this.#sql.exec(
        `INSERT INTO _sf_approval (run, step, title, show, who, need, self, asked_at, until, state, sign, link)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
        [
          run,
          step,
          title,
          text,
          JSON.stringify(to),
          need,
          self === true ? 1 : 0,
          now,
          at === undefined ? null : Date.parse(at),
          sign === true ? 1 : 0,
          link,
        ],
      );
    }
    if (compute !== undefined) {
      const { input, files, save } = compute;
      const args = JSON.stringify({ input, files, save });
      if (byteLength(args) > limits.queue_message_bytes)
        throw new Failure(
          hostError(
            "too_large",
            `What a compute is asked with holds at most ${limits.queue_message_bytes} bytes: give it the rest as files.`,
          ),
        );
      this.#sql.exec(
        "INSERT INTO _sf_compute (run, step, name, args, state, wake) VALUES (?, ?, ?, ?, 'ready', ?)",
        [run, step, compute.name, args, now],
      );
    }
    if (name === null) return;
    const after = scalar(
      this.#sql.exec(
        `SELECT max((SELECT since FROM _sf_run WHERE id = ?), coalesce((SELECT max(signal) FROM _sf_wait
          WHERE run = ? AND event = ? AND match IS ?), 0))`,
        [run, run, name, match],
      ),
    );
    const came = this.#sql.exec(
      "SELECT seq, payload FROM _sf_signal WHERE name = ? AND seq > ? ORDER BY seq",
      [name, after],
    ).rows;
    const first = came.find(([, payload]) => matches(match, parse(payload)));
    if (first !== undefined) this.#answer(run, step, Number(first[0]), String(first[1]), now);
  }

  #answer(run: string, step: string, signal: number, payload: string, now: number): void {
    this.#sql.exec(
      "UPDATE _sf_wait SET due = ?, value = ?, signal = ? WHERE run = ? AND step = ?",
      [now, payload, signal, run, step],
    );
  }

  /** The run stops until one of its waits is over. */
  #park(run: string, now: number): void {
    const [open, next] = this.#sql.exec(
      `SELECT count(*), min(CASE WHEN due IS NULL THEN at ELSE ? END) FROM _sf_wait
       WHERE run = ? AND given = 0`,
      [now, run],
    ).rows[0]!;
    if (Number(open) === 0)
      throw new Failure(hostError("malformed_call", "A run that stops waits for something."));
    this.#sql.exec("UPDATE _sf_run SET state = 'waiting', tries = 0, wake = ? WHERE id = ?", [
      next ?? null,
      run,
    ]);
  }

  /** An event of the app, for the workflows that wait for it now or will in their course. */
  #signal(name: string, payload: unknown, now: number): void {
    const text = JSON.stringify(payload);
    if (byteLength(text) > limits.queue_message_bytes)
      throw new Failure(
        hostError("too_large", `An event holds at most ${limits.queue_message_bytes} bytes.`),
      );
    const live = this.#sql.exec(
      `SELECT 1 FROM _sf_run WHERE kind = 'workflow' AND ${LIVE} LIMIT 1`,
    ).rows;
    if (live.length === 0) return;
    this.#sql.exec("INSERT INTO _sf_signal (name, payload) VALUES (?, ?)", [name, text]);
    const seq = Number(scalar(this.#sql.exec("SELECT max(seq) FROM _sf_signal")));
    // Late, the event is not for this wait: its time was over before.
    const waits = this.#sql.exec(
      `SELECT run, step, match FROM _sf_wait WHERE event = ? AND due IS NULL
       AND (at IS NULL OR at > ?)`,
      [name, now],
    ).rows;
    for (const [run, step, match] of waits) {
      if (!matches(match ?? null, payload)) continue;
      this.#answer(String(run), String(step), seq, text, now);
      this.#sql.exec("UPDATE _sf_run SET wake = ? WHERE id = ? AND state = 'waiting'", [
        now,
        run ?? null,
      ]);
    }
  }

  #answersOf(run: string, step: string): Answers {
    return this.#sql
      .exec(
        "SELECT person, approved, comment, at, signature FROM _sf_answer WHERE run = ? AND step = ? ORDER BY at, rowid",
        [run, step],
      )
      .rows.map(([person, approved, comment, at, signature]) => ({
        person: String(person),
        approved: Number(approved) === 1,
        comment: comment === null ? null : String(comment),
        at: iso(Number(at)),
        ...(signature === null ? {} : { signed: true as const }),
      }));
  }

  /** The approvals that wait for a person: those they may answer and did not. */
  approvals(by: Member): OpResult<"approval.list"> {
    const open = this.#sql.exec(
      `SELECT a.run, a.step, r.name, a.title, a.show, a.asked_at, a.until, a.need, a.who, a.self,
         ${STARTER}, a.sign, ${ASKER}, a.link FROM _sf_approval a JOIN _sf_run r ON r.id = a.run
       WHERE a.state = 'open' AND NOT EXISTS (SELECT 1 FROM _sf_answer
         WHERE run = a.run AND step = a.step AND person = ?) ORDER BY a.asked_at, a.rowid`,
      [by.person],
    ).rows;
    return {
      approvals: open
        .filter((row) => mayAnswer(by, row[8]!, row[9]!, row[10]!) === null)
        .map(([run, step, name, title, show, asked, until, need, , , , sign, asker, link]) => ({
          run: String(run),
          step: String(step),
          name: String(name),
          title: String(title),
          show: parse(show),
          link: link == null ? null : String(link),
          asked_by: asker == null ? null : String(asker),
          asked_at: iso(Number(asked)),
          until: until === null ? null : iso(Number(until)),
          need: Number(need),
          answers: this.#answersOf(String(run), String(step)),
          ...(Number(sign) === 1 ? { sign: true as const } : {}),
        })),
    };
  }

  /** Those of `among` who may answer an approval, by id. */
  asked({ run, step, among }: { run: string; step: string; among: Member[] }): string[] {
    const row = this.#sql.exec(
      `SELECT a.who, a.self, ${STARTER} FROM _sf_approval a JOIN _sf_run r ON r.id = a.run
       WHERE a.run = ? AND a.step = ? AND a.state = 'open'`,
      [run, step],
    ).rows[0];
    if (row === undefined) return [];
    return among
      .filter((by) => mayAnswer(by, row[0]!, row[1]!, row[2]!) === null)
      .map(({ person }) => person);
  }

  /**
   * What a person says to an approval. The last answer it needs wakes the run. `signature`: what
   * they signed with their passkey, checked by the host; `true` where nobody has to sign.
   */
  answer(
    { run, step, approved, comment }: OpArgs<"approval.answer">,
    by: Member,
    now: number,
    signature: string | boolean = false,
  ): OpResult<"approval.answer"> {
    const row = this.#sql.exec(
      `SELECT a.state, a.until, a.need, a.who, a.self, ${STARTER}, a.sign
       FROM _sf_approval a JOIN _sf_run r ON r.id = a.run WHERE a.run = ? AND a.step = ?`,
      [run, step],
    ).rows[0];
    // Whoever is not asked does not learn whether it exists.
    const refusal =
      row === undefined
        ? "This approval does not exist, or is not for this person."
        : mayAnswer(by, row[3]!, row[4]!, row[5]!);
    if (row === undefined || refusal !== null)
      throw new Failure(hostError("permission_denied", refusal ?? ""));
    const [state, until, need] = row;
    if (state !== "open" || (until !== null && Number(until) <= now))
      throw new Failure(hostError("precondition_failed", "This approval is over."));
    if (Number(row[6]) === 1 && approved && signature === false)
      throw new Failure(
        hostError(
          "precondition_failed",
          "A yes to this approval is signed with a passkey, at the `sign_at` it is listed with.",
        ),
      );
    this.#sql.exec(
      `INSERT OR IGNORE INTO _sf_answer (run, step, person, approved, comment, at, signature)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        run,
        step,
        by.person,
        approved ? 1 : 0,
        comment ?? null,
        now,
        typeof signature === "string" ? signature : null,
      ],
    );
    if (this.#changes() === 0)
      throw new Failure(hostError("precondition_failed", "This person has already answered."));
    const answers = this.#answersOf(run, step);
    const missing = Math.max(0, Number(need) - answers.filter((a) => a.approved).length);
    const status = !approved ? "declined" : missing === 0 ? "approved" : "open";
    if (status !== "open") {
      this.#sql.exec("UPDATE _sf_approval SET state = ? WHERE run = ? AND step = ?", [
        status,
        run,
        step,
      ]);
      this.#sql.exec("UPDATE _sf_wait SET due = ?, value = ? WHERE run = ? AND step = ?", [
        now,
        JSON.stringify({ status, answers }),
        run,
        step,
      ]);
      this.#sql.exec("UPDATE _sf_run SET wake = ? WHERE id = ? AND state = 'waiting'", [now, run]);
    }
    return { status, missing };
  }

  /** Hands over the computes whose time has come, the first asked first, `max` in hand at most. */
  leaseComputes(now: number, max?: number): LeasedCompute[] {
    const room = max === undefined ? -1 : Math.max(0, max - this.computing());
    const due = this.#sql.exec(
      `SELECT run, step, name, args, attempt FROM _sf_compute WHERE wake <= ?
       ORDER BY wake, seq LIMIT ?`,
      [now, room],
    ).rows;
    return due.map(([run, step, name, args, last]) => {
      const attempt = Math.max(Number(last) + 1, now);
      this.#sql.exec(
        `UPDATE _sf_compute SET state = 'running', wake = NULL, attempt = ?, tries = tries + 1
         WHERE run = ? AND step = ?`,
        [attempt, run ?? null, step ?? null],
      );
      const asked: Pick<LeasedCompute, "input" | "files" | "save"> = parse(args);
      return { run: String(run), step: String(step), attempt, name: String(name), ...asked };
    });
  }

  /** The compute is over: its run goes on with the answer, unless it ended meanwhile. */
  endCompute({ run, step, attempt }: ComputeTry, answer: ComputeAnswer, now: number): void {
    this.#sql.exec(
      `UPDATE _sf_compute SET state = 'done'
       WHERE run = ? AND step = ? AND attempt = ? AND state = 'running'`,
      [run, step, attempt],
    );
    if (this.#changes() === 0) return;
    this.#sql.exec("UPDATE _sf_wait SET due = ?, value = ? WHERE run = ? AND step = ?", [
      now,
      JSON.stringify(answer),
      run,
      step,
    ]);
    this.#sql.exec("UPDATE _sf_run SET wake = ? WHERE id = ? AND state = 'waiting'", [now, run]);
  }

  /** How many computes the host has in hand. */
  computing(): number {
    return Number(
      scalar(this.#sql.exec("SELECT count(*) FROM _sf_compute WHERE state = 'running'")),
    );
  }

  /** When the next compute is due, or null when none waits. */
  nextCompute(): number | null {
    const at = scalar(this.#sql.exec("SELECT min(wake) FROM _sf_compute WHERE wake IS NOT NULL"));
    return at === null ? null : Number(at);
  }

  /** Whether a try still counts: its run goes on, and no other try took over. */
  wantsCompute({ run, step, attempt }: ComputeTry): boolean {
    const found = this.#sql.exec(
      `SELECT 1 FROM _sf_compute
       WHERE run = ? AND step = ? AND attempt = ? AND state = 'running'`,
      [run, step, attempt],
    );
    return found.rows.length > 0;
  }

  /** Puts back computes that could not be handed over, as if they had not been. */
  releaseComputes(tries: readonly ComputeTry[], wake: number): void {
    for (const { run, step, attempt } of tries)
      this.#sql.exec(
        `UPDATE _sf_compute SET state = 'ready', tries = tries - 1, wake = ?
         WHERE run = ? AND step = ? AND attempt = ? AND state = 'running'`,
        [wake, run, step, attempt],
      );
  }

  /** The host failed this try: the next one is later, or the compute fails after the last. */
  retryCompute(one: ComputeTry, why: string, now: number): void {
    if (!this.wantsCompute(one)) return;
    const tries = Number(
      scalar(
        this.#sql.exec("SELECT tries FROM _sf_compute WHERE run = ? AND step = ?", [
          one.run,
          one.step,
        ]),
      ),
    );
    const delay = DELAYS[tries - 1];
    if (delay === undefined)
      return this.endCompute(one, { status: "failed", error: why, log: "" }, now);
    this.#sql.exec("UPDATE _sf_compute SET state = 'ready', wake = ? WHERE run = ? AND step = ?", [
      now + delay * SECOND,
      one.run,
      one.step,
    ]);
  }

  /** The computes whose host stopped (those not in `held`) are handed over again, at once. */
  reclaimComputes(held: readonly ComputeTry[], now: number): void {
    const key = (one: ComputeTry) => JSON.stringify([one.run, one.step, one.attempt]);
    const known = new Set(held.map(key));
    const lost = this.#sql
      .exec("SELECT run, step, attempt FROM _sf_compute WHERE state = 'running'")
      .rows.map(([run, step, attempt]) => ({
        run: String(run),
        step: String(step),
        attempt: Number(attempt),
      }))
      .filter((one) => !known.has(key(one)));
    this.releaseComputes(lost, now);
  }

  /** The waits that are over become steps, in the order they ended. */
  #give(run: string, now: number): void {
    const late = this.#sql.exec(
      "SELECT step, until FROM _sf_approval WHERE run = ? AND state = 'open' AND until <= ?",
      [run, now],
    ).rows;
    for (const [step, until] of late) {
      const value = { status: "expired", answers: this.#answersOf(run, String(step)) };
      this.#sql.exec("UPDATE _sf_wait SET due = ?, value = ? WHERE run = ? AND step = ?", [
        until ?? null,
        JSON.stringify(value),
        run,
        step ?? null,
      ]);
      this.#sql.exec("UPDATE _sf_approval SET state = 'expired' WHERE run = ? AND step = ?", [
        run,
        step ?? null,
      ]);
    }
    this.#sql.exec(
      `UPDATE _sf_wait SET due = at, value = 'null' WHERE run = ? AND due IS NULL AND at <= ?`,
      [run, now],
    );
    this.#sql.exec(
      `INSERT INTO _sf_step (run, name, value, kind)
       SELECT run, step, value, ${WAIT_KIND}
       FROM _sf_wait w WHERE run = ? AND given = 0 AND due IS NOT NULL ORDER BY due, rowid`,
      [run],
    );
    this.#sql.exec(
      "UPDATE _sf_wait SET given = 1, value = NULL WHERE run = ? AND due IS NOT NULL",
      [run],
    );
  }

  /**
   * Keeps new runs. A key names one run: a second start with it is ignored (`replace`: takes the
   * place of the one that waits; one already handed over goes on, without its key).
   */
  start(runs: readonly Start[], now: number, by: string | null = null): void {
    for (const run of runs) {
      const input = JSON.stringify(run.input ?? null);
      const most = run.kind === "webhook" ? WEBHOOK_INPUT_BYTES : limits.queue_message_bytes;
      if (byteLength(input) > most)
        throw new Failure(
          hostError("too_large", `The input of a run holds at most ${most} bytes.`),
        );
      if (run.replace === true && run.key !== undefined) {
        const of = [run.name, run.key];
        this.#sql.exec("DELETE FROM _sf_run WHERE state = 'ready' AND name = ? AND key = ?", of);
        this.#sql.exec("UPDATE _sf_run SET key = NULL WHERE name = ? AND key = ?", of);
      }
      const at = run.at === undefined ? now : Date.parse(run.at);
      const order = run.order ?? null;
      // Behind another run of its sequence, it has no time to wake: the end of that one gives it.
      const behind =
        order !== null &&
        this.#sql.exec(
          `SELECT 1 FROM _sf_run WHERE name = ? AND sequence = ? AND ${LIVE} LIMIT 1`,
          [run.name, order],
        ).rows.length > 0;
      this.#sql.exec(
        `INSERT OR IGNORE INTO _sf_run (id, kind, name, key, input, person, state, wake, due_at,
          sequence, starter, hops, since)
         VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?,
           coalesce((SELECT max(seq) FROM _sf_signal), 0))`,
        [
          run.id,
          run.kind,
          run.name,
          run.key ?? null,
          input,
          run.person === undefined ? null : JSON.stringify(run.person),
          behind ? null : at,
          at,
          order,
          by,
          run.hops ?? 0,
        ],
      );
    }
  }

  /** The run of a name by its id, or the last one of its key. */
  find(by: { name: string; id: string } | { name: string; key: string }): OpResult<"database.run"> {
    const [column, value] = "id" in by ? ["id", by.id] : ["key", by.key];
    const row = this.#sql.exec(
      `SELECT id, state, wake, tries, output, error FROM _sf_run WHERE name = ? AND ${column} = ?`,
      [by.name, value],
    ).rows[0];
    if (row === undefined) return { run: null };
    const [id, state, wake, tries, output, error] = row;
    return {
      run: {
        id: String(id),
        state: String(state) as "ready",
        at: wake === null ? null : iso(Number(wake)),
        attempts: Number(tries),
        ...(output === null ? {} : { output: parse(output) }),
        ...(error === null ? {} : { error: String(error) }),
      },
    };
  }

  /** Hands over the runs whose time has come, the earliest first, as far as there is room. */
  lease(now: number): LeasedRun[] {
    const room = Math.max(0, PARALLEL_RUNS - this.running());
    const due = this.#sql.exec(
      `SELECT id, kind, name, input, person, attempt, tries, due_at, code, state, hops FROM _sf_run
       WHERE wake <= ? ORDER BY wake, seq LIMIT ?`,
      [now, room],
    ).rows;
    return due.map(([id, kind, name, input, person, last, tries, dueAt, code, state, hops]) => {
      // Grows even when the database goes back to an older copy: no number serves twice.
      const attempt = Math.max(Number(last) + 1, now);
      this.#sql.exec(
        "UPDATE _sf_run SET state = 'running', attempt = ?, tries = tries + 1, wake = NULL WHERE id = ?",
        [attempt, id ?? null],
      );
      const rested = state === "waiting" ? this.#waitsOf(String(id)) : null;
      if (kind === "workflow") this.#give(String(id), now);
      return {
        code: code === null ? null : String(code),
        rested,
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
        hops: Number(hops),
        steps: this.#sql
          .exec("SELECT name, value, kind, failed FROM _sf_step WHERE run = ? ORDER BY rowid", [
            id ?? null,
          ])
          .rows.map(([step, value, what, failed]) => ({
            name: String(step),
            value: parse(value),
            ...(what === "run" ? {} : { kind: String(what) as "sleep" }),
            ...(Number(failed) === 0 ? {} : { failed: true }),
          })),
      };
    });
  }

  /** What a run at rest waits for. */
  #waitsOf(run: string): NonNullable<LeasedRun["rested"]> {
    return this.#sql
      .exec(`SELECT w.step, ${WAIT_KIND} FROM _sf_wait w WHERE run = ? AND given = 0`, [run])
      .rows.map(([name, kind]) => ({ name: String(name), kind: String(kind) as "sleep" }));
  }

  /** Keeps which version of the app has a run in hand. */
  ranBy({ id, attempt }: Attempt, code: string): void {
    this.#sql.exec("UPDATE _sf_run SET code = ? WHERE id = ? AND attempt = ?", [code, id, attempt]);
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

  /** The app ends the run with its last writes. */
  #close(id: string, { output, error }: Work, now: number): void {
    this.#end(id, error === undefined ? "done" : "failed", error ?? null, now);
    if (output !== undefined)
      this.#sql.exec("UPDATE _sf_run SET output = ? WHERE id = ?", [stepText(output), id]);
  }

  #end(
    id: string,
    state: "done" | "failed" | "cancelled",
    error: string | null,
    now: number,
  ): void {
    this.#sql.exec(
      "UPDATE _sf_run SET state = ?, wake = NULL, ended_at = ?, error = ? WHERE id = ?",
      [state, now, error, id],
    );
    this.#sql.exec("DELETE FROM _sf_wait WHERE run = ?", [id]);
    // One still running is stopped: nobody waits for it any more.
    this.#sql.exec("DELETE FROM _sf_compute WHERE run = ?", [id]);
    this.#sql.exec("UPDATE _sf_approval SET state = 'cancelled' WHERE run = ? AND state = 'open'", [
      id,
    ]);
    // The next of its sequence takes its turn.
    this.#sql.exec(
      `UPDATE _sf_run SET wake = max(due_at, ?) WHERE seq = (
         SELECT min(n.seq) FROM _sf_run r JOIN _sf_run n ON n.name = r.name
           AND n.sequence = r.sequence AND n.ended_at IS NULL WHERE r.id = ?)
       AND state = 'ready' AND wake IS NULL`,
      [now, id],
    );
    // No event is kept for a run that is over; the last one stays, so that the count goes on.
    this.#sql.exec(
      `DELETE FROM _sf_signal WHERE seq < coalesce((SELECT min(since) FROM _sf_run
         WHERE kind = 'workflow' AND ${LIVE}), (SELECT max(seq) FROM _sf_signal))`,
    );
    // What ended long ago goes a little at a time, with those that end now.
    const old = this.#sql.exec(
      `SELECT id FROM _sf_run WHERE state IN ('done', 'cancelled') AND ended_at <= ?
       UNION ALL SELECT id FROM _sf_run WHERE state = 'failed' AND ended_at <= ? LIMIT 5`,
      [now - KEEP.done, now - KEEP.failed],
    ).rows;
    for (const [gone] of old) {
      for (const table of ["_sf_step", "_sf_approval", "_sf_answer"])
        this.#sql.exec(`DELETE FROM ${table} WHERE run = ?`, [gone ?? null]);
      this.#sql.exec("DELETE FROM _sf_run WHERE id = ?", [gone ?? null]);
    }
  }
}
