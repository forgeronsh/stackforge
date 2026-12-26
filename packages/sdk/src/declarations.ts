import type { ScreenBody } from "@stackforge/blocks";
import type { z } from "zod";

import type { CallerInfo, Context, JobRun, Person } from "./context.ts";
import { brand, splitOptions, type Branded } from "./definition.ts";
import type { Audience } from "./operations.ts";

/*
 * The other declarations, all of the same shape: literal options first, code after. Each has its
 * section in manifest 4 (jobs, resources.schedules, events, messages, pages, bridges).
 */

// Policies

/** `person` is a person: a rule that reads it refuses a machine. `caller` is whoever calls. */
export type PolicyRule<T = any> = (
  who: { readonly person: Person; readonly caller: Omit<CallerInfo, "link"> },
  subject: T,
) => boolean;

export type PolicyDefinition = Branded & {
  readonly name: string;
  readonly rules: Readonly<Record<string, PolicyRule>>;
};

/**
 * The rights on an object, in one place: `policy("deal", { move: ({ person }, deal) => ... })`.
 * Code calls them by literal name: `authorize("deal.move", deal)`.
 */
export function policy<R extends Record<string, PolicyRule>>(
  name: string,
  rules: R,
): PolicyDefinition {
  return brand(Object.freeze({ name, rules: Object.freeze({ ...rules }) }), {
    kind: "policy",
    name,
    options: { name, rules: Object.keys(rules) },
    schemas: {},
  });
}

// Jobs and timers

export interface JobOptions {
  name: string;
  /** Five-field cron. */
  cron: string;
  timezone: string;
  description?: string;
}

export type JobDefinition = Branded & {
  readonly name: string;
  readonly options: Readonly<JobOptions>;
  readonly run: (run: JobRun, ctx: Context) => Promise<void> | void;
};

/** The manifest names a job and a schedule by one word: a dot would be refused much later. */
function wordOf(kind: string, name: string): string {
  if (/^[a-z][a-z0-9-]{0,39}$/.test(name)) return name;
  throw new TypeError(
    `The ${kind} \`${name}\` needs another name: lower-case letters, digits and \`-\`, 40 at most.`,
  );
}

/** A fixed cron (`jobs` of the manifest). Needs `jobs.background` in app.ts. */
export function job(options: JobOptions, run: JobDefinition["run"]): JobDefinition {
  return brand(Object.freeze({ name: options.name, options: Object.freeze({ ...options }), run }), {
    kind: "job",
    name: wordOf("job", options.name),
    options,
    schemas: {},
  });
}

export interface ScheduleOptions<I extends z.ZodType> {
  name: string;
  description?: string;
  input: I;
}

export type ScheduleDefinition<I extends z.ZodType = z.ZodType> = Branded & {
  readonly name: string;
  readonly options: Readonly<ScheduleOptions<I>>;
  readonly run: (input: z.output<I>, ctx: Context & { run: JobRun }) => Promise<void> | void;
};

/**
 * A named timer, armed by code: `await timers.set(followUp, clock.addDays(3), { dealId })`.
 * Needs `jobs.background` in app.ts.
 */
export function schedule<I extends z.ZodType>(
  options: ScheduleOptions<I>,
  run: ScheduleDefinition<I>["run"],
): ScheduleDefinition<I> {
  const { literal, schemas } = splitOptions({ ...options }, ["input"]);
  return brand(Object.freeze({ name: options.name, options: Object.freeze({ ...options }), run }), {
    kind: "schedule",
    name: wordOf("schedule", options.name),
    options: literal,
    schemas,
  });
}

// Events

export interface EventOptions<P extends z.ZodType> {
  /** `subject.pastVerb`: `deal.moved`. */
  name: string;
  description?: string;
  payload: P;
  /**
   * Lets an admin have it sent to other services, signed, at addresses they give
   * (`stackforge webhooks`). Without it the event stays inside the app: a payload can hold what
   * nobody outside should read.
   */
  webhook?: true;
}

export type EventDefinition<P extends z.ZodType = z.ZodType> = Branded & {
  readonly name: string;
  readonly payload: P;
  readonly webhook: boolean;
};

/** The schema of an event the app emits: `event({ name: "deal.moved", payload: z.object(...) })`. */
export function event<P extends z.ZodType>(options: EventOptions<P>): EventDefinition<P> {
  const { literal, schemas } = splitOptions({ ...options }, ["payload"]);
  return brand(
    Object.freeze({
      name: options.name,
      payload: options.payload,
      webhook: options.webhook === true,
    }),
    {
      kind: "event",
      name: options.name,
      options: literal,
      schemas,
    },
  );
}

export interface HandlerOptions {
  name: string;
  description?: string;
  event: string;
  /**
   * sync: inside the action that emits, in its batch. queue: after it succeeded, from the app's
   * queue on the host. One that fails runs again, for about a day, with a growing delay: write it
   * so that running twice for one event does no harm.
   */
  mode: "sync" | "queue";
}

export type HandlerDefinition = Branded & {
  readonly name: string;
  readonly options: Readonly<HandlerOptions>;
  readonly run: (payload: any, ctx: Context) => Promise<void> | void;
};

export function handler(options: HandlerOptions, run: HandlerDefinition["run"]): HandlerDefinition {
  return brand(Object.freeze({ name: options.name, options: Object.freeze({ ...options }), run }), {
    kind: "handler",
    name: options.name,
    options,
    schemas: {},
  });
}

// Messages

export type Channel = "in-app" | "push" | "email" | "sms" | "chat";

/**
 * What a chat channel shows (Slack, Teams): a title, a text or both, then short facts and where
 * it opens, a path of the app. Shown as written: no Markdown, and no one is called by a mention.
 */
export type ChatText = {
  /** At most 10, 200 characters each: `{ Late: "12 days" }`. */
  fields?: Readonly<Record<string, string | number>>;
  link?: { text: string; path: string };
} & ({ title: string; text?: string } | { title?: string; text: string });

export interface Renders<P> {
  email?: (payload: P) => { subject: string; body: unknown };
  sms?: (payload: P) => { text: string };
  chat?: (payload: P) => ChatText;
  "in-app"?: (payload: P) => { title: string; body?: string; link?: string };
  /**
   * What the devices of the person show, beside the notification in the app, whose link it opens:
   * `true` for the same text. With a `tag`, a device shows the last one only of those who have it.
   */
  push?: true | ((payload: P) => { title: string; body?: string; tag?: string });
}

export type MessageDefinition<P extends z.ZodType = z.ZodType> = Branded & {
  readonly name: string;
  readonly payload: P;
  readonly renders: Readonly<Renders<z.output<P>>>;
  readonly channels: readonly Channel[];
  readonly __payload?: z.input<P>;
};

/**
 * A message written once, rendered per channel. The channels are the keys of `renders`; each
 * needs its permission (notifications.in-app, notifications.push, email.send, sms.send,
 * chat.send).
 *
 * `urgent`: what cannot wait for the person to come back. Its `push` leaves at once, where another
 * waits a minute to see the notification read. It alone may have a `sms` text, which leaves if
 * the notification is still unread after 15 minutes.
 */
export function message<P extends z.ZodType>(
  options: { name: string; description?: string; payload: P; urgent?: boolean },
  renders: Renders<z.output<P>>,
): MessageDefinition<P> {
  if (renders.sms !== undefined && options.urgent !== true)
    throw new TypeError(
      `The message \`${options.name}\` has a \`sms\` text: say \`urgent: true\`, or leave it out.`,
    );
  if (renders.push !== undefined && renders["in-app"] === undefined)
    throw new TypeError(
      `The message \`${options.name}\` has a \`push\`: give it an \`in-app\` text too, which it opens.`,
    );
  const { literal, schemas } = splitOptions({ ...options }, ["payload"]);
  const channels = Object.keys(renders) as Channel[];
  return brand(Object.freeze({ name: options.name, payload: options.payload, renders, channels }), {
    kind: "message",
    name: options.name,
    options: { ...literal, channels },
    schemas,
  });
}

/** The Trust permission each channel needs, as the manifest's rules say it. */
export const CHANNEL_PERMISSIONS: Readonly<Record<Channel, string>> = {
  "in-app": "notifications.in-app",
  push: "notifications.push",
  email: "email.send",
  sms: "sms.send",
  chat: "chat.send",
};

// Pages

export interface PageOptions<P extends z.ZodType | undefined> {
  name: string;
  path: string;
  title: string;
  access: string;
  /** `public` opens the page to anyone, at the public address of the app. */
  audience?: Audience;
  /**
   * Another site may show the page in a frame, once an admin listed that site. With an `audience`
   * other than the members: their session never opens inside another site.
   */
  embed?: true;
  params?: P;
}

export type PageDefinition = Branded & {
  readonly name: string;
  readonly options: Readonly<PageOptions<z.ZodType | undefined>>;
  readonly component: unknown;
};

/** A page declares its path in code: no file-based routing. */
export function page<P extends z.ZodType | undefined = undefined>(
  options: PageOptions<P>,
  component: unknown,
): PageDefinition {
  const { literal, schemas } = splitOptions({ ...options }, ["params"]);
  return brand(
    Object.freeze({ name: options.name, options: Object.freeze({ ...options }), component }),
    {
      kind: "page",
      name: options.name,
      options: literal,
      schemas,
    },
  );
}

// Views

/** Where a view is shown: a card in the conversation, or a panel beside it. */
export type ViewKind = "card" | "panel";

export interface ViewOptions<P extends z.ZodType | undefined> {
  /** Lowercase and dashes, like a page: `issue-card`. */
  name: string;
  kind: ViewKind;
  title: string;
  /** What the view shows and when to open it: the assistant reads this to choose. */
  description: string;
  /** The level a person needs to open it. */
  access: string;
  params?: P;
}

export type ViewDefinition = Branded & {
  readonly name: string;
  readonly options: Readonly<ViewOptions<z.ZodType | undefined>>;
  readonly component: unknown;
};

/**
 * A view is a page for the conversation: the same components and the same queries and actions,
 * shown by an assistant as a card or a side panel (MCP Apps). The build seals it into one HTML
 * file; it reaches data only through the app's queries and actions, as the person's own rights.
 */
export function view<P extends z.ZodType | undefined = undefined>(
  options: ViewOptions<P>,
  component: unknown,
): ViewDefinition {
  const { literal, schemas } = splitOptions({ ...options }, ["params"]);
  return brand(
    Object.freeze({ name: options.name, options: Object.freeze({ ...options }), component }),
    { kind: "view", name: options.name, options: literal, schemas },
  );
}

// Screens (the Forgeron phone app)

export interface ScreenOptions<P extends z.ZodType | undefined = undefined> {
  /** `module.name`, literal, starts with the module of the file: `tasks.inbox`. */
  name: string;
  /** English, one sentence: what the screen shows. */
  description: string;
  /** The access level a person needs to open it: read, write, delete, admin or one of the app's. */
  access: string;
  /** Parameters the screen is opened with (a `go()` action, a link, a notification). */
  params?: P;
  /** The screen the phone opens for the app: one per app, the first one in the grid. */
  home?: boolean;
}

export type ScreenDefinition<P extends z.ZodType | undefined = z.ZodType | undefined> = Branded & {
  readonly name: string;
  readonly options: Readonly<ScreenOptions<P>>;
  readonly run: (
    params: P extends z.ZodType ? z.output<P> : undefined,
    ctx: Context,
  ) => Promise<ScreenBody> | ScreenBody;
};

/**
 * A screen of the Forgeron phone app: the code returns a title and blocks (blocks/1), the
 * phone draws them with native controls. It reads with the same context as a `query()` and
 * never writes: a button names an `action()`, which runs with the person's rights and the audit.
 */
export function screen<P extends z.ZodType | undefined = undefined>(
  options: ScreenOptions<P>,
  run: ScreenDefinition<P>["run"],
): ScreenDefinition<P> {
  const { literal, schemas } = splitOptions({ ...options }, ["params"]);
  return brand(Object.freeze({ name: options.name, options: Object.freeze({ ...options }), run }), {
    kind: "screen",
    name: options.name,
    options: literal,
    schemas,
  });
}

// Bridges

export interface BridgeOptions {
  /** The major version of the contract; consumers pin it. */
  major: number;
  /** Existing actions or events published under a stable name. No logic here. */
  provides: Record<string, ProvidedAction | ProvidedEvent>;
}

export interface ProvidedAction {
  action: string;
  version: string;
  description?: string;
  /**
   * Other apps may also call it by themselves, from a job, with nobody signed in behind them. The
   * code then runs for that app (`ctx.person.kind` is `app`, its id the app's), with the action's
   * own access level and no other.
   */
  unattended?: true;
}

export interface ProvidedEvent {
  /**
   * An event of the app. The apps that consume it are told once the writes that emit it are
   * saved, whoever may read them there: publish ids rather than contents.
   */
  event: string;
  version: string;
  description?: string;
}

export type BridgeDefinition = Branded & Readonly<BridgeOptions>;

/**
 * What the app publishes for other apps. The build computes the hash of each operation (sha256
 * of the canonical JSON of `{ input, output, major }`); a release that changes it breaks the
 * consumers pinned to it.
 */
export function bridge(options: BridgeOptions): BridgeDefinition {
  return brand(Object.freeze({ ...options }), {
    kind: "bridge",
    name: "bridge",
    options,
    schemas: {},
  });
}

export interface ConsumeOptions<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  /** The name in `bridges.consumes` and in the code: lowercase and dashes (`file-issue`). */
  name: string;
  /** The id of the app that publishes the operation (`forgeron.tasks`). */
  app: string;
  /** The operation's name in that app's `bridges.provides` (`file-issue`). */
  operation: string;
  /** The major version this app is written for. */
  major: number;
  /** This app's copy of the contract: the provider's input and output, field for field. */
  input: I;
  output: O;
  description?: string;
  /**
   * This app also calls it by itself, from a job, a trigger or a workflow: the provider must allow
   * it, and app.ts needs `bridges.unattended`. A person's call keeps that person's access.
   */
  unattended?: true;
}

export type ConsumeDefinition<
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType = z.ZodType,
> = Branded & Readonly<ConsumeOptions<I, O>> & { readonly __consumed?: [z.input<I>, z.output<O>] };

export interface ConsumeEventOptions<P extends z.ZodType = z.ZodType> {
  /** The name in `bridges.consumes` and in the code: lowercase and dashes (`issue-closed`). */
  name: string;
  /** The id of the app that publishes the event. */
  app: string;
  /** The event's name in that app's `bridges.provides` (`issue-closed`). */
  event: string;
  /** The major version this app is written for. */
  major: number;
  /** This app's copy of the event's payload, field for field. */
  payload: P;
  description?: string;
}

export type ConsumeEventDefinition<P extends z.ZodType = z.ZodType> = Branded &
  Readonly<ConsumeEventOptions<P>>;

/**
 * An operation of another app this app calls, in bridges/: `ctx.bridges.call(fileIssue, input)`.
 * The build computes the hash of this copy of the contract the way the provider's build does;
 * the server calls the operation only while both hashes match, with the person's own access in
 * the provider. Needs `bridges.consume` in app.ts.
 */
export function consume<I extends z.ZodType, O extends z.ZodType>(
  options: ConsumeOptions<I, O>,
): ConsumeDefinition<I, O>;
/** An event of another app: what this app does of it is a `trigger()` with `on.bridge(it)`. */
export function consume<P extends z.ZodType>(
  options: ConsumeEventOptions<P>,
): ConsumeEventDefinition<P>;
export function consume(options: ConsumeOptions | ConsumeEventOptions): Branded {
  const { literal, schemas } = splitOptions({ ...options }, ["input", "output", "payload"]);
  return brand(Object.freeze({ ...options }), {
    kind: "consume",
    name: options.name,
    options: literal,
    schemas,
  });
}

// Services and public APIs

export type ServiceDefinition<T = unknown> = Branded & {
  readonly name: string;
  readonly create: (ctx: Context) => T;
};

/** A module's own service, under its name in the context of the module's code. */
export function service<T>(name: string, create: (ctx: Context) => T): ServiceDefinition<T> {
  return brand(Object.freeze({ name, create }), {
    kind: "service",
    name,
    options: { name },
    schemas: {},
  });
}

/** What a module offers the modules that `use` it, in `index.ts`; found in `ctx.modules.<name>`. */
export function publicApi<T>(
  moduleName: string,
  create: (ctx: Context) => T,
): ServiceDefinition<T> {
  return brand(Object.freeze({ name: moduleName, create }), {
    kind: "public_api",
    name: moduleName,
    module: moduleName,
    options: { module: moduleName },
    schemas: {},
  });
}
