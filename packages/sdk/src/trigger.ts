import type { MAIL_ENDS, WebhookSchema, WEBHOOK_PROVIDERS } from "@stackforge/contracts/manifest";
import type { z } from "zod";

import type { Context, JobRun } from "./context.ts";
import {
  handler,
  job,
  schedule,
  type ConsumeEventDefinition,
  type HandlerDefinition,
  type JobDefinition,
  type ScheduleDefinition,
} from "./declarations.ts";
import { brand, type Branded } from "./definition.ts";

type Signature = NonNullable<z.input<typeof WebhookSchema>["signature"]>;
type WebhookProvider = (typeof WEBHOOK_PROVIDERS)[number];

export interface WebhookSource {
  /**
   * The service that sends it, which says how it signs. Without one: Standard Webhooks, or the
   * `signature` given.
   */
  provider?: Exclude<WebhookProvider, "hmac">;
  /** The secret it signs with, one of `secrets` in app.ts. */
  secret: string;
  /** The events wanted, in the service's words: `invoice.paid`, `issues`. By default, all. */
  events?: string[];
  /** For a service not known here: where it puts the HMAC-SHA256 of the body. */
  signature?: Signature;
}

/** What a webhook brought, its signature checked. */
export interface WebhookDelivery {
  /** The service's own id of the delivery, when it gives one. */
  id: string | null;
  /** What happened: `invoice.paid`, `issues.opened`. */
  event: string | null;
  /** What was sent: parse what you read of it with a schema. */
  data: any;
  run: JobRun;
}

export type WebhookDefinition = Branded & {
  readonly name: string;
  readonly options: Readonly<WebhookSource & { name: string; description?: string }>;
  readonly run: (delivery: WebhookDelivery, ctx: Context) => Promise<void> | void;
};

export interface MailStatusSource {
  /** What to be told of: one of these, or several. */
  status: MailEnd | readonly [MailEnd, ...MailEnd[]];
  /** The mails sent with this `tag` alone. By default, all the mails of the app. */
  tag?: string;
}

/** How a mail may end for a recipient (`SentMail` says what each means). */
export type MailEnd = (typeof MAIL_ENDS)[number];

/** What became of a mail the app sent, for one of its recipients. */
export interface MailStatusDelivery {
  data: {
    /** The mail, as `email.send` gave it and `email.get` takes it. */
    id: string;
    /** As the mail was sent. */
    tag: string | null;
    thread: string | null;
    /** As the mail named them: a person of the Organization, or an address. */
    recipient: { email: string } | { person: string };
    status: MailEnd;
    /** What the recipient's server said, when it said something. */
    reason: string | null;
    at: string;
  };
  run: JobRun;
}

export type MailDefinition = Branded & {
  readonly name: string;
  readonly options: Readonly<{
    name: string;
    description?: string;
    on: "status";
    status: readonly MailEnd[];
    tag?: string;
  }>;
  readonly run: (delivery: MailStatusDelivery, ctx: Context) => Promise<void> | void;
};

/** An event of another app, as this app's copy of the contract reads it. */
export interface BridgeDelivery<P = unknown> {
  /** The same for each app that is told, and when this one is told again. */
  id: string;
  /** When the other app emitted it. */
  at: Date;
  data: P;
  run: JobRun;
}

export type BridgeHandlerDefinition<P extends z.ZodType = z.ZodType> = Branded & {
  readonly name: string;
  readonly options: Readonly<{ name: string; description?: string; on: string }>;
  readonly payload: P;
  readonly run: (delivery: BridgeDelivery<z.output<P>>, ctx: Context) => Promise<void> | void;
};

interface CronTrigger {
  readonly source: "cron";
  readonly cron: string;
  readonly timezone: string;
}
interface EventTrigger {
  readonly source: "event";
  readonly event: string;
  readonly mode: "sync" | "queue";
}
interface TimerTrigger<I extends z.ZodType> {
  readonly source: "timer";
  readonly input: I;
}
interface WebhookTrigger extends WebhookSource {
  readonly source: "webhook";
}
interface MailStatusTrigger extends MailStatusSource {
  readonly source: "mail-status";
}
interface BridgeTrigger<P extends z.ZodType> {
  readonly source: "bridge";
  readonly event: ConsumeEventDefinition<P>;
}

/** What starts a trigger. */
export const on = {
  /** A date that comes back, in five fields: `on.cron("0 8 * * 1", { timezone: "Europe/Paris" })`. */
  cron: (cron: string, options: { timezone?: string } = {}): CronTrigger => ({
    source: "cron",
    cron,
    timezone: options.timezone ?? "UTC",
  }),
  /**
   * An event of the app. `queue` (the default): after the action that emits it succeeded, and
   * again later when it fails. `sync`: inside the action, saved with it or not at all.
   */
  event: (event: string, options: { mode?: "sync" | "queue" } = {}): EventTrigger => ({
    source: "event",
    event,
    mode: options.mode ?? "queue",
  }),
  /** A date code sets: `await timers.set(followUp, clock.addDays(3), { dealId })`. */
  timer: <I extends z.ZodType>(options: { input: I }): TimerTrigger<I> => ({
    source: "timer",
    input: options.input,
  }),
  /**
   * What another service posts at `/_sf/hooks/<name>` of the app. Stackforge checks who sent it,
   * answers the service, keeps the delivery and runs the code, again later when it fails.
   */
  webhook: (options: WebhookSource): WebhookTrigger => ({ source: "webhook", ...options }),
  /**
   * What became of the mails of the app, once for each recipient:
   * `on.mailStatus({ tag: "invoice", status: ["bounced", "complained"] })`.
   */
  mailStatus: (options: MailStatusSource): MailStatusTrigger => ({
    source: "mail-status",
    ...options,
  }),
  /**
   * An event another app publishes, declared with `consume()` in bridges/: `on.bridge(issueClosed)`.
   * The code runs for this app, not for whoever caused the event; events may come out of order.
   */
  bridge: <P extends z.ZodType>(event: ConsumeEventDefinition<P>): BridgeTrigger<P> => ({
    source: "bridge",
    event,
  }),
};

export interface TriggerOptions<On> {
  /** Lowercase and dashes: `invoice-paid`. */
  name: string;
  description?: string;
  on: On;
}

/**
 * Code that something else than a person starts. A trigger that fails runs again, for about a
 * day: write it so that running twice does no harm. A cron or a timer needs `jobs.background` in
 * app.ts, a webhook `webhooks.receive`, a mail `email.send`, an event of another app
 * `bridges.consume`.
 */
export function trigger(
  options: TriggerOptions<CronTrigger>,
  run: JobDefinition["run"],
): JobDefinition;
export function trigger(
  options: TriggerOptions<EventTrigger>,
  run: HandlerDefinition["run"],
): HandlerDefinition;
export function trigger<I extends z.ZodType>(
  options: TriggerOptions<TimerTrigger<I>>,
  run: ScheduleDefinition<I>["run"],
): ScheduleDefinition<I>;
export function trigger(
  options: TriggerOptions<WebhookTrigger>,
  run: WebhookDefinition["run"],
): WebhookDefinition;
export function trigger(
  options: TriggerOptions<MailStatusTrigger>,
  run: MailDefinition["run"],
): MailDefinition;
export function trigger<P extends z.ZodType>(
  options: TriggerOptions<BridgeTrigger<P>>,
  run: BridgeHandlerDefinition<P>["run"],
): BridgeHandlerDefinition<P>;
export function trigger(
  {
    on: from,
    ...named
  }: TriggerOptions<
    | CronTrigger
    | EventTrigger
    | TimerTrigger<z.ZodType>
    | WebhookTrigger
    | MailStatusTrigger
    | BridgeTrigger<z.ZodType>
  >,
  run: (...args: any[]) => Promise<void> | void,
): Branded {
  switch (from.source) {
    case "cron":
      return job({ ...named, cron: from.cron, timezone: from.timezone }, run);
    case "event":
      return handler({ ...named, event: from.event, mode: from.mode }, run);
    case "timer":
      return schedule({ ...named, input: from.input }, run);
    case "webhook": {
      const { source: _, ...webhook } = from;
      const provider = webhook.signature === undefined ? "standard" : "hmac";
      const options = Object.freeze({ provider, ...named, ...webhook });
      return brand(Object.freeze({ name: named.name, options, run }), {
        kind: "webhook",
        name: named.name,
        options,
        schemas: {},
      });
    }
    case "mail-status": {
      const { source: _, status, ...mail } = from;
      const all = typeof status === "string" ? [status] : [...status];
      const options = Object.freeze({ ...named, on: "status" as const, status: all, ...mail });
      return brand(Object.freeze({ name: named.name, options, run }), {
        kind: "mail",
        name: named.name,
        options,
        schemas: {},
      });
    }
    case "bridge": {
      const { name, payload } = from.event;
      const options = Object.freeze({ ...named, on: name });
      return brand(Object.freeze({ name: named.name, options, payload, run }), {
        kind: "bridge_handler",
        name: named.name,
        options,
        schemas: {},
      });
    }
  }
}
