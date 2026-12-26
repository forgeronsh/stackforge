import { z } from "zod";

import {
  DigestSchema,
  MAIL_ADDRESS,
  OwnedIdSchema,
  SemverSchema,
  SettingNameSchema,
  TextSchema,
} from "../common.ts";
import { ROUTE_PATH } from "./route-path.ts";

// C2, `stackforge.manifest/4`: what an app exposes and asks for. The build writes it with every
// default resolved, so a reader never applies one: every collection is present, empty or not.
//
// D4 (hybrid): everything but `schemas` is structure that sf-analyze reads from the source
// without running it (names, access, resources, permissions). `schemas` holds the JSON Schemas
// that come from running the Zod definitions; the rest of the manifest points at them by id.
// Forgeron Cloud can therefore review a sealed bundle without executing it.

export const MANIFEST_FORMAT = "stackforge.manifest/4";

export const BUILT_IN_ACCESS_LEVELS = ["read", "write", "delete", "admin"] as const;
export const INTERFACES = ["web", "api", "mcp", "cli"] as const;
export const MESSAGE_CHANNELS = ["in-app", "push", "email", "sms", "chat"] as const;

/** Paths of an app that belong to the runtime. */
export const RESERVED_PAGE_PATHS = ["/api", "/mcp", "/cli", "/_sf", "/__stackforge"] as const;

export const ROUTE_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

const NameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);

/** A built-in access level or one the app declares in `access.levels`. */
export const AccessLevelSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,39}$/)
  .meta({ id: "AccessLevel" });

/** `module.verb` or `module.group.verb`: `deal.create`, `deal.stage.move`. */
export const ActionNameSchema = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9-]*(\.[a-z][a-zA-Z0-9-]*){1,2}$/)
  .meta({ id: "ActionName" });

/** `subject.pastVerb`: `deal.moved`. */
export const EventNameSchema = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*$/)
  .meta({ id: "EventName" });

/** The id of an entry of `schemas`: `deal.create.input`, `Deal`. */
export const SchemaRefSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/)
  .meta({ id: "SchemaRef", description: "The id of an entry of the manifest's schemas" });

/** Dotted lowercase: `email.send`, `network.fetch`, `feature.ai-early-agents`. */
export const PermissionIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/)
  .meta({ id: "PermissionId" });

const SecretNameSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
const ChannelNameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const InterfaceSchema = z.enum(INTERFACES);

export const AppInfoSchema = z
  .strictObject({
    id: OwnedIdSchema,
    version: SemverSchema,
    /** The name people see. */
    name: z.string().min(1).max(60),
    /** One sentence for the people who use the app, with no technical term. */
    summary: TextSchema.optional(),
    /** For admins: what the app does and why it needs what it asks for. */
    description: TextSchema.optional(),
    /** The icon, a path of the bundle under assets/. */
    icon: z.string().optional(),
  })
  .meta({ id: "AppInfo" });

export const ModuleSchema = z
  .strictObject({ description: TextSchema.optional() })
  .meta({ id: "Module" });

export const RateLimitSchema = z
  .strictObject({
    /** `caller` is whoever calls: a person, or a visitor nobody signed in. */
    per: z.enum(["person", "caller", "app"]),
    max: z.int().positive(),
    /** A duration: 1m, 1h, 1d. */
    window: z.string().regex(/^[1-9][0-9]*[smhd]$/),
  })
  .meta({ id: "RateLimit" });

/** Who may come in besides the members. Said only when it is somebody: absent, members only. */
export const AudienceSchema = z.enum(["public", "guests"]).meta({ id: "Audience" });

/** Why the code reads and writes past `outside` of the tables, for somebody who is no member. */
const AsAppSchema = TextSchema.optional();

export const ActionSchema = z
  .strictObject({
    module: NameSchema,
    description: TextSchema,
    /** read: served on GET, never changes data. write: POST, and the framework asks for tests. */
    effect: z.enum(["read", "write"]),
    access: AccessLevelSchema,
    audience: AudienceSchema.optional(),
    asApp: AsAppSchema,
    input: SchemaRefSchema,
    output: SchemaRefSchema.optional(),
    /** Ask the person to confirm before it runs (web, CLI, MCP clients that can). */
    confirm: z.boolean(),
    interfaces: z.array(InterfaceSchema),
    /** Positional arguments of the CLI, in order, by input field name. */
    cliArgs: z.array(z.string().min(1)),
    rateLimit: RateLimitSchema.optional(),
    /** Events this action may emit. */
    emits: z.array(EventNameSchema),
  })
  .meta({ id: "Action" });

/** An address of the app that answers with a free HTTP response: a file, a feed, a stream. */
export const RouteSchema = z
  .strictObject({
    module: NameSchema,
    description: TextSchema,
    method: z.enum(ROUTE_METHODS),
    path: z.string().max(200).regex(ROUTE_PATH),
    access: AccessLevelSchema,
    audience: AudienceSchema.optional(),
    asApp: AsAppSchema,
    /** The schema of its query string or of its body; absent, the code reads the request itself. */
    input: SchemaRefSchema.optional(),
    rateLimit: RateLimitSchema.optional(),
  })
  .meta({ id: "Route" });

export const PageSchema = z
  .strictObject({
    module: NameSchema,
    title: z.string().min(1).max(80),
    path: z.string().regex(/^\/[A-Za-z0-9._~:@/-]*$/),
    access: AccessLevelSchema,
    audience: AudienceSchema.optional(),
    /** The sites an admin lists may show it in a frame. */
    embed: z.literal(true).optional(),
    params: SchemaRefSchema.optional(),
  })
  .meta({ id: "Page" });

/** A page for the conversation: a card or a side panel an assistant shows (MCP Apps). */
export const ViewSchema = z
  .strictObject({
    module: NameSchema,
    kind: z.enum(["card", "panel"]),
    title: z.string().min(1).max(80),
    description: TextSchema,
    access: AccessLevelSchema,
    params: SchemaRefSchema.optional(),
  })
  .meta({ id: "View" });

export const TableSchema = z
  .strictObject({
    module: NameSchema,
    description: TextSchema.optional(),
    /** The schema of a row. */
    row: SchemaRefSchema,
    /**
     * Deleted rows stay in a trash for this many days. The host fires the cron `_sf.nightly` each
     * night for an app where a table says so.
     */
    trash: z.strictObject({ days: z.int().min(1).max(36_500) }).optional(),
    /**
     * A row is erased for good this many days after the date of the field `after` (`createdAt`
     * without one), the night after; an admin may choose another time.
     */
    retain: z
      .strictObject({
        days: z.int().min(1).max(36_500),
        after: z.string().min(1).optional(),
      })
      .optional(),
    /** Admins add fields of their own to its rows; the host keeps the indexes of those that ask. */
    customFields: z.literal(true).optional(),
    /**
     * The host writes down what each write changes, but for the fields of `except`, and forgets
     * it after this many days (365 without a number).
     */
    history: z
      .strictObject({
        except: z.array(z.string().min(1)).optional(),
        days: z.int().min(1).max(36_500).optional(),
      })
      .optional(),
    /** What the code reaches when it runs for somebody who is no member; absent: nothing. */
    outside: z
      .strictObject({
        public: z
          .strictObject({
            insert: z.literal(true).optional(),
            /** The filter every read goes through, and the only columns it gives. */
            read: z.record(z.string(), z.unknown()).optional(),
            columns: z.array(z.string().min(1)).min(1).optional(),
          })
          .optional(),
        /** The column that holds the id of the guest a row belongs to: they have their own rows. */
        guests: z.strictObject({ own: z.string().min(1) }).optional(),
      })
      .optional(),
  })
  .meta({ id: "Table" });

export const JobSchema = z
  .strictObject({
    module: NameSchema,
    /** Five-field cron. */
    cron: z.string().regex(/^(\S+\s+){4}\S+$/),
    timezone: z.string().min(1).max(64),
    description: TextSchema.optional(),
  })
  .meta({ id: "Job" });

const HeaderNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/);

/** How each service signs what it posts; `standard` is standardwebhooks.com. */
export const WEBHOOK_PROVIDERS = [
  "standard",
  "stripe",
  "github",
  "slack",
  "shopify",
  "microsoft-graph",
  "hmac",
] as const;

/**
 * What another service posts at `/_sf/hooks/<name>` of the app. The host checks its signature
 * with the secret before it hands anything to the app.
 */
export const WebhookSchema = z
  .strictObject({
    module: NameSchema,
    description: TextSchema.optional(),
    provider: z.enum(WEBHOOK_PROVIDERS),
    /** One of `resources.secrets`: what the service signs with. */
    secret: SecretNameSchema,
    /** The events wanted (`invoice.paid`); the others are answered and dropped. Absent: all. */
    events: z.array(z.string().min(1).max(200)).min(1).max(100).optional(),
    /** For `hmac`: HMAC-SHA256 of the body, in a header. */
    signature: z
      .strictObject({
        header: HeaderNameSchema,
        encoding: z.enum(["hex", "base64"]),
        /** What stands before it in the header (`sha256=`). */
        prefix: z.string().min(1).max(40).optional(),
        /** The header with the id of the delivery: the same one sent again starts nothing. */
        id: HeaderNameSchema.optional(),
      })
      .optional(),
  })
  .meta({ id: "Webhook" });

/** What an app may be told of a mail it sent: the ends, not the steps on the way. */
export const MAIL_ENDS = ["delivered", "bounced", "complained", "blocked", "failed"] as const;

/** Code that runs on what became of a mail the app sent (`email.send`). */
export const MailStatusTriggerSchema = z
  .strictObject({
    module: NameSchema,
    description: TextSchema.optional(),
    on: z.literal("status"),
    status: z.array(z.enum(MAIL_ENDS)).min(1).max(MAIL_ENDS.length),
    /** The mails sent with this `tag` alone. Absent: all. */
    tag: z
      .string()
      .regex(/^[a-z][a-z0-9_.-]{0,63}$/)
      .optional(),
  })
  .meta({ id: "MailStatusTrigger" });

/** Code that runs on each mail received at an address of the app. */
export const MailReceivedTriggerSchema = z
  .strictObject({
    module: NameSchema,
    description: TextSchema.optional(),
    on: z.literal("received"),
    address: z.string().regex(MAIL_ADDRESS),
    /** Who may write: `anyone`, the `members` of the organization, or the domains `domains` lists. */
    from: z.enum(["anyone", "members", "domains"]).default("anyone"),
    domains: z
      .array(z.string().regex(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/))
      .min(1)
      .max(100)
      .optional(),
    /** A mail whose sender is not proven: handed over and flagged, or refused. */
    unverified: z.enum(["flag", "reject"]).default("flag"),
    /** Absence messages and other mails nobody wrote. */
    auto_replies: z.enum(["drop", "deliver"]).default("drop"),
    /** The largest mail taken, attachments included. */
    max_bytes: z.int().min(1024).max(26_214_400).default(10_000_000),
  })
  .refine((t) => (t.from === "domains") === (t.domains !== undefined), {
    message: `"domains" goes with \`from: "domains"\`, and it alone`,
  })
  .meta({ id: "MailReceivedTrigger" });

/** Code a mail starts: one received, or what became of one sent. */
export const MailTriggerSchema = z
  .discriminatedUnion("on", [MailStatusTriggerSchema, MailReceivedTriggerSchema])
  .meta({ id: "MailTrigger" });

export const EventsSchema = z
  .strictObject({
    /** Events the app publishes, with the schema of their payload. */
    emits: z.record(
      EventNameSchema,
      z.strictObject({
        payload: SchemaRefSchema,
        description: TextSchema.optional(),
        /** An admin may have it sent to other services. Absent: it stays inside the app. */
        webhook: z.literal(true).optional(),
      }),
    ),
    /** Handlers: sync runs inside the action that emitted, queue after it succeeded. */
    handlers: z.record(
      NameSchema,
      z.strictObject({
        module: NameSchema,
        event: EventNameSchema,
        mode: z.enum(["sync", "queue"]),
      }),
    ),
  })
  .meta({ id: "Events" });

/** A message the app sends to people, on one or more channels. */
export const MessageSchema = z
  .strictObject({
    description: TextSchema.optional(),
    channels: z.array(z.enum(MESSAGE_CHANNELS)).min(1),
    payload: SchemaRefSchema,
  })
  .meta({ id: "Message" });

/** Something an admin chooses for good: `setting()`. */
export const SettingSchema = z
  .strictObject({
    module: NameSchema,
    /** What the admin reads beside the field. */
    label: z.string().min(1).max(80),
    description: TextSchema.optional(),
    /** The closest it may be set to a person: for all, for a team, or by each person. */
    scope: z.enum(["instance", "team", "person"]),
    /** Its values. The default of the code is in it, unless the setting is required. */
    schema: SchemaRefSchema,
    /** It has no default: the app is not complete until an admin gives a value. */
    required: z.boolean(),
    /** The name it had before: what was given under it still counts. */
    was: SettingNameSchema.optional(),
  })
  .meta({ id: "Setting" });

/** New code opened little by little, then removed: `flag()`. On or off, for all or for some. */
export const FlagSchema = z
  .strictObject({
    module: NameSchema,
    description: TextSchema,
    /** What the code does where nobody said anything. */
    default: z.boolean(),
    /** The day it should be gone from the code. */
    until: z.iso.date().optional(),
    was: SettingNameSchema.optional(),
  })
  .meta({ id: "Flag" });

export const RealtimeChannelSchema = z
  .strictObject({
    /** Who may listen. */
    access: AccessLevelSchema,
    /** Who may send from a page; absent: only the app's actions publish. */
    send: AccessLevelSchema.optional(),
    presence: z.boolean(),
    /** An action that decides, for one instance (`note:<id>`), whether the caller may join. */
    authorize: ActionNameSchema.optional(),
  })
  .meta({ id: "RealtimeChannel" });

export const AccessSchema = z
  .strictObject({
    /** Levels of the app's own, besides read, write, delete and admin. */
    levels: z.record(
      AccessLevelSchema,
      z.strictObject({ label: z.string().min(1).max(60), description: TextSchema.optional() }),
    ),
    /**
     * Profiles the app suggests to the organization: named sets of levels. `default` marks the one
     * everyone gets when the app is installed. The organization decides who has which.
     */
    profiles: z.record(
      NameSchema,
      z.strictObject({
        label: z.string().min(1).max(60),
        grants: z.array(AccessLevelSchema).min(1),
        default: z.boolean(),
      }),
    ),
  })
  .meta({ id: "Access" });

const Why = { why: TextSchema.optional() };

/** A file in the folder of a compute: no folder, no hidden file. */
export const ComputeFileSchema = z
  .string()
  .regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/)
  .meta({ id: "ComputeFile" });

/**
 * Heavy work done apart from the app (`compute()`), in a box with no Internet: a script of the app
 * that reads the files it is given and leaves others.
 */
const ComputeSchema = z
  .strictObject({
    description: TextSchema.optional(),
    /** What the script finds in its box. */
    tools: z.enum(["python"]),
    /** The script, in the bundle: signed with the rest of the app. */
    script: z.string().regex(/^worker\/compute\/[A-Za-z0-9_@-][A-Za-z0-9._@-]*$/),
    /** 0.5, 2 or 4 processors; 4, 8 or 12 GiB of memory. */
    size: z.enum(["small", "medium", "large"]),
    /** It is stopped after that long, for good. */
    timeoutSeconds: z.int().min(1).max(21_600),
    /** The files it must leave. */
    outputs: z.array(ComputeFileSchema).max(20),
  })
  .meta({ id: "Compute" });

/** The app's own resources. Declaring one is asking for it; all are standard. */
export const ResourcesSchema = z
  .strictObject({
    database: z.strictObject(Why).optional(),
    kv: z.strictObject(Why).optional(),
    blob: z
      .strictObject({
        ...Why,
        /** Largest file, like 25MB. */
        maxSize: z.string().regex(/^[1-9][0-9]*(KB|MB|GB)$/),
        /** Accepted media types, `image/*` allowed. */
        types: z.array(z.string().min(1)).min(1),
      })
      .optional(),
    queue: z.strictObject(Why).optional(),
    /**
     * Named timers the app sets itself (`schedule.at` on "reminders"). Fixed crons are `jobs`.
     * The host refuses a timer whose name is not declared.
     */
    schedules: z.record(NameSchema, z.strictObject(Why)),
    /** Work in steps that can wait for days (`workflow()`). The host starts no other. */
    workflows: z.record(NameSchema, z.strictObject(Why)).optional(),
    /** Only in the manifest of an app that has some. */
    computes: z.record(ActionNameSchema, ComputeSchema).optional(),
    /** Secrets the organization admin sets for the app, by name. */
    secrets: z.record(SecretNameSchema, z.strictObject(Why)),
    /** Secrets each person gives the app (their own API key). */
    personSecrets: z.record(
      SecretNameSchema,
      z.strictObject({
        label: z.string().min(1).max(60),
        help: TextSchema.optional(),
        why: TextSchema,
        /** What the value is (`odoo.api-key`), so a saved secret of the same kind is offered. */
        kind: z
          .string()
          .regex(/^[a-z][a-z0-9]*(\.[a-z0-9][a-z0-9-]*)*$/)
          .max(60)
          .optional(),
      }),
    ),
    realtime: z.record(ChannelNameSchema, RealtimeChannelSchema),
  })
  .meta({ id: "Resources" });

export const PermissionRequestSchema = z
  .strictObject({
    /** Repeats the catalog's level, so the sealed manifest reads on its own. */
    level: z.enum(["standard", "sensitive", "system"]),
    /** Shown to the admin. Required for sensitive and system. */
    why: TextSchema.optional(),
    /** What the permission reaches: hosts for network.fetch (`api.stripe.com`, `*.stripe.com`). */
    targets: z.array(z.string().min(1).max(253)).optional(),
  })
  .meta({ id: "PermissionRequest" });

/** The people who are no members and sign in to this app alone, with a code sent by mail. */
export const GuestsSchema = z
  .strictObject({
    /** `invited`: those a member invites. `open`: whoever asks. */
    signUp: z.enum(["invited", "open"]),
    /** How long a guest and their rows are kept after their last visit. */
    keep: z.string().regex(/^[1-9][0-9]{0,3} (days|months)$/),
  })
  .meta({ id: "Guests" });

/**
 * What the app reaches outside with an account it never sees. `http`: an API at an address an
 * admin gives with its key, the same for the whole app (`application`), and no scopes. `google`,
 * `microsoft` and `oauth2` (a service of the admin's choice): an account connected there, one for
 * the app or each person's own (`delegated`), with the scopes to ask for.
 */
export const ConnectorSchema = z
  .strictObject({
    type: z.string().regex(/^[a-z][a-z0-9-]*$/),
    mode: z.enum(["delegated", "application"]),
    scopes: z.array(z.string().min(1)).default([]),
    /** For a database (`postgres`, `mysql`): its statements may change something. */
    write: z.boolean().optional(),
    why: TextSchema,
  })
  .meta({ id: "Connector" });

/**
 * Access to a data domain (an Enclave) an organization agrees to (`edicia.police`): `fields` are
 * those of its tables (`employees.iban`), closed until an owner of the organization agrees.
 */
export const DataAccessSchema = z
  .strictObject({
    domain: OwnedIdSchema,
    mode: z.enum(["read", "write"]),
    fields: z.array(z.string().min(1).max(120)).min(1),
    why: TextSchema,
  })
  .meta({ id: "DataAccess" });

/**
 * Bridges, versioned contracts between apps. The hash of an operation is the sha256 of the
 * canonical JSON of its input and output schemas and its major version; a consumer records the
 * hash it was built against, and the deploy plan refuses a release that breaks a consumer.
 *
 * What an app publishes is an action others call, or an event they are told of. An event's hash is
 * made of its payload and its major version.
 */
export const BridgesSchema = z
  .strictObject({
    provides: z.record(
      NameSchema,
      z.strictObject({
        /** The action it runs, or `event`: one of the two. */
        action: ActionNameSchema.optional(),
        /** The event of the app it tells the others of. */
        event: EventNameSchema.optional(),
        version: SemverSchema,
        hash: DigestSchema,
        description: TextSchema.optional(),
        /** Another app may also call this action by itself, with nobody signed in behind it. */
        unattended: z.literal(true).optional(),
      }),
    ),
    consumes: z.record(
      NameSchema,
      z.strictObject({
        app: OwnedIdSchema,
        operation: NameSchema,
        /** The major version consumed. */
        major: z.int().min(0),
        hash: DigestSchema,
        /** What is consumed is an event: `handlers` says what the app does of it. */
        event: z.literal(true).optional(),
        /** The app also calls it by itself, from a job: needs `bridges.unattended`. */
        unattended: z.literal(true).optional(),
      }),
    ),
    /** What runs on an event of another app. Only in the manifest of an app that has some. */
    handlers: z
      .record(
        NameSchema,
        z.strictObject({
          module: NameSchema,
          description: TextSchema.optional(),
          /** The name the event has in `consumes`. */
          on: NameSchema,
        }),
      )
      .optional(),
  })
  .meta({ id: "Bridges" });

/** A JSON Schema (draft 2020-12), as Zod 4 writes it. */
const JsonSchemaObjectSchema = z.record(z.string(), z.unknown()).meta({ id: "JsonSchemaObject" });

export const ManifestShapeSchema = z
  .strictObject({
    format: z.literal(MANIFEST_FORMAT),
    app: AppInfoSchema,
    /** Which ways in the app offers; an action lists the ones it uses among these. */
    interfaces: z.strictObject({
      web: z.boolean(),
      api: z.boolean(),
      mcp: z.boolean(),
      cli: z.boolean(),
    }),
    modules: z.record(NameSchema, ModuleSchema),
    access: AccessSchema,
    actions: z.record(ActionNameSchema, ActionSchema),
    pages: z.record(NameSchema, PageSchema),
    /** Only in the manifest of an app that has some. */
    routes: z.record(ActionNameSchema, RouteSchema).optional(),
    /** Absent in a manifest written before views: none. */
    views: z.record(NameSchema, ViewSchema).default({}),
    tables: z.record(NameSchema, TableSchema),
    jobs: z.record(NameSchema, JobSchema),
    /** Absent in a manifest written before webhooks: none. */
    webhooks: z.record(NameSchema, WebhookSchema).default({}),
    /** Absent in a manifest written before the triggers of mails: none. */
    mail: z.record(NameSchema, MailTriggerSchema).default({}),
    events: EventsSchema,
    messages: z.record(NameSchema, MessageSchema),
    resources: ResourcesSchema,
    permissions: z.record(PermissionIdSchema, PermissionRequestSchema),
    connectors: z.record(NameSchema, ConnectorSchema),
    guests: GuestsSchema.optional(),
    /** Only in the manifest of an app that has some, like `flags`. */
    settings: z.record(SettingNameSchema, SettingSchema).optional(),
    flags: z.record(SettingNameSchema, FlagSchema).optional(),
    data: z.array(DataAccessSchema),
    bridges: BridgesSchema,
    /** The executed part (D4): JSON Schemas from the app's Zod definitions, by id. */
    schemas: z.record(SchemaRefSchema, JsonSchemaObjectSchema),
  })
  .meta({ id: "Manifest", description: "manifest.json, stackforge.manifest/4" });

export type Manifest = z.infer<typeof ManifestShapeSchema>;
export type Webhook = z.infer<typeof WebhookSchema>;
export type Compute = z.infer<typeof ComputeSchema>;
export type GuestRules = z.infer<typeof GuestsSchema>;
export type MailTrigger = z.infer<typeof MailTriggerSchema>;
export type MailStatusTrigger = z.infer<typeof MailStatusTriggerSchema>;
export type MailReceivedTrigger = z.infer<typeof MailReceivedTriggerSchema>;
export type SettingDeclaration = z.infer<typeof SettingSchema>;
export type FlagDeclaration = z.infer<typeof FlagSchema>;
export type Action = z.infer<typeof ActionSchema>;
export type PermissionRequest = z.infer<typeof PermissionRequestSchema>;
export type DataAccess = z.infer<typeof DataAccessSchema>;
