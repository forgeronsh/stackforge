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
      kind: z.enum(["sleep", "event", "approval"]).optional(),
      failed: z.boolean().optional(),
    }),
  ),
});
export type RunAdvance = z.infer<typeof RunAdvance>;

export const RunAdvanceReply = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("done") }),
  z.strictObject({ state: z.literal("failed"), error: z.string() }),
]);

/** The paths of the app's server where the host posts callbacks. */
export const callbackPaths = {
  "queue.deliver": "/__stackforge/host/queue",
  "schedule.fire": "/__stackforge/host/schedule",
  "run.advance": "/__stackforge/host/run",
} as const;
