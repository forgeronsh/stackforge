import { z } from "zod";

import { RunPerson } from "./ops.ts";
import { Timestamp } from "./values.ts";

/*
 * The other direction: the host calls the app, on the app's own HTTP server, for what the
 * app declared in its manifest (queue consumers, crons) or scheduled (timers). Each callback
 * carries a ticket for the job, so the calls the app makes while handling it are audited as
 * the job's.
 */

export const QueueDelivery = z.strictObject({
  type: z.literal("queue.deliver"),
  queue: z.string(),
  ticket: z.string(),
  messages: z
    .array(
      z.strictObject({
        id: z.string(),
        body: z.json(),
        attempts: z.int().positive(),
        enqueued_at: Timestamp,
      }),
    )
    .min(1),
});

/** The app acknowledges each message, or asks for it again later. A message in neither list is retried. */
export const QueueDeliveryReply = z.strictObject({
  ack: z.array(z.string()),
  retry: z.array(z.strictObject({ id: z.string(), delay_seconds: z.int().min(0).optional() })),
});

export const ScheduleFire = z.strictObject({
  type: z.literal("schedule.fire"),
  schedule: z.string(),
  ticket: z.string(),
  /** A cron from the manifest, or a timer set with `schedule.at`. */
  source: z.enum(["cron", "timer"]),
  timer_id: z.string().nullable(),
  /**
   * The run this firing starts, stable across its retries: the timer id for a timer,
   * `<schedule>@<scheduled_at>` for a cron. Durable steps (`step.get`, `step.put`) are kept by it.
   */
  run_id: z.string().min(1).max(256),
  scheduled_at: Timestamp,
  payload: z.json(),
});

export const ScheduleFireReply = z.strictObject({ ok: z.boolean() });

/**
 * One attempt of a run: a queued event, a timer, a firing of a cron or a workflow. The app does the work and
 * ends the run with its last writes (`database.batch`, `work.end`), or answers why it failed: the
 * host then tries again later, on the steps already saved.
 */
export const RunAdvance = z.strictObject({
  type: z.literal("run.advance"),
  /** Absent where the platform holds the ticket itself. */
  ticket: z.string().optional(),
  run: z.strictObject({
    id: z.string().min(1).max(256),
    kind: z.enum(["event", "timer", "cron", "webhook", "mail", "bridge", "workflow"]),
    name: z.string(),
    input: z.json(),
    person: RunPerson.nullable(),
    /** Which attempt this is, for `work.run` of its batches. */
    attempt: z.int().positive(),
    /** How many attempts failed since the last step was saved, plus one. */
    tries: z.int().positive(),
    /** When it was due the first time. */
    scheduled_at: Timestamp,
  }),
  /** The steps saved so far, in the order they were. */
  steps: z.array(
    z.strictObject({
      name: z.string(),
      value: z.json(),
      /** What the step was, when it did not run code. */
      kind: z.enum(["sleep", "event", "approval", "compute"]).optional(),
      failed: z.boolean().optional(),
    }),
  ),
});
export type RunAdvance = z.infer<typeof RunAdvance>;

/**
 * Asks how far a run of a workflow goes with the steps it is given, without doing anything: no step
 * runs and nothing is written. A host asks it of a new version of the app before it hands it a run
 * that an older one started. An app built before it answers 404.
 */
export const RunReplay = z.strictObject({
  type: z.literal("run.replay"),
  run: RunAdvance.shape.run,
  steps: RunAdvance.shape.steps,
});
export type RunReplay = z.infer<typeof RunReplay>;

export const RunReplayReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("replayed"),
    /** The steps the code asks for next. */
    next: z.array(
      z.strictObject({
        name: z.string(),
        kind: z.enum(["run", "sleep", "event", "approval", "compute"]),
      }),
    ),
    /** The steps given that the code never asked for. */
    unknown: z.array(z.string()),
  }),
  z.strictObject({ state: z.literal("failed"), error: z.string() }),
]);
export type RunReplayReply = z.infer<typeof RunReplayReply>;

export const RunAdvanceReply = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("done") }),
  z.strictObject({ state: z.literal("failed"), error: z.string() }),
]);

/**
 * What an app holds of a person of the Organization, by the marks of its tables: what erasing them
 * would do (`plan`), that erasure (`erase`), or the copy they asked for (`export`). An erasure cut
 * half-way is asked again. An app built before it answers 404.
 */
export const PersonAsk = z.strictObject({
  type: z.literal("person.ask"),
  /** Absent where the platform holds the ticket itself. */
  ticket: z.string().optional(),
  person: z.string().min(1).max(256),
  ask: z.enum(["plan", "erase", "export"]),
});
export type PersonAsk = z.infer<typeof PersonAsk>;

const Counts = z.record(z.string(), z.int().positive());
const Ids = z.record(z.string(), z.array(z.string()));

export const PersonAskReply = z.discriminatedUnion("state", [
  /** Of a plan or an erasure, by table. */
  z.strictObject({
    state: z.literal("report"),
    /** Rows about the person, and those that go with them. */
    deleted: Counts,
    /** Rows that named the person, and name a former member instead. */
    replaced: Counts,
    /** Rows about the person that stay, as another row still points at them. */
    kept: Ids,
  }),
  z.strictObject({
    state: z.literal("copy"),
    /** The rows about them, by table. */
    about: z.record(z.string(), z.array(z.record(z.string(), z.json()))),
    /** The ids of the rows that name them, by table. */
    mentions: Ids,
  }),
  z.strictObject({ state: z.literal("failed"), error: z.string() }),
]);
export type PersonAskReply = z.infer<typeof PersonAskReply>;

/** The paths of the app's server where the host posts callbacks. */
export const callbackPaths = {
  "queue.deliver": "/__stackforge/host/queue",
  "schedule.fire": "/__stackforge/host/schedule",
  "run.advance": "/__stackforge/host/run",
  "run.replay": "/__stackforge/host/replay",
  "person.ask": "/__stackforge/host/person",
} as const;
