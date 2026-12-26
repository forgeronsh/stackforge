import { z } from "zod";

import { MAIL_ADDRESS } from "../common.ts";
import { Connection, connectionAuthKinds, OAuthClient, oauthProviders } from "./connection.ts";
import { QuotaName, QuotaView } from "./quotas.ts";
import { GivenSetting, SettingName, SettingSubject, SetValue } from "./settings.ts";
import {
  AiGenerateArgs,
  AiGenerateResult,
  AiModelInfo,
  AiMonth,
  AiSettings,
  AiSettingsPatch,
  AiUsageReport,
} from "./ai.ts";
import {
  ErrorGroup,
  MetricsFilter,
  MetricsView,
  RunDetail,
  RunFilter,
  RunPage,
  TelemetryBatch,
} from "./telemetry.ts";
import { EventNameSchema } from "../manifest/schema.ts";
import {
  Base64,
  Metadata,
  ResourceName,
  SecretName,
  SqlParam,
  SqlValue,
  Timestamp,
} from "./values.ts";

/*
 * The operations of host-api/1, wave 1 of C3: database, kv, blob, queue, schedule, secret.
 * Each op names its resource kind, its arguments and its result. Arguments are strict: a host
 * refuses an argument it does not know rather than ignore it, since ignoring one (a condition,
 * a TTL) would silently change what the call does. A later minor version adds only optional
 * arguments.
 */

export const limits = {
  /** D1 allows 100 bound parameters and statements of 100 KB. */
  sql_params: 100,
  sql_bytes: 100_000,
  /** The writes of one action: they go out as one batch, and with its later reads (`pending`). */
  batch_statements: 1000,
  /** Reads a batch asks the host to check again (`database.batch`, `reads`). */
  batch_reads: 1000,
  /** database.search: the text asked for, the fields searched, the rows given. */
  search_text: 500,
  search_fields: 16,
  search_limit: 100,
  /** Runs a batch may start, and cancel, with its writes (`database.batch`, `work`). */
  batch_runs: 1000,
  /** Steps and waits of one run, and how many times one is tried before it is given up. */
  run_steps: 1000,
  run_tries: 9,
  /** Workers KV: keys of 512 bytes. Values stay under 1 MiB so every target can hold them. */
  kv_key_bytes: 512,
  kv_value_bytes: 1_048_576,
  kv_list_limit: 1000,
  /** A blob sent inside JSON (the recording form); the HTTP binding streams up to blob_bytes. */
  blob_json_bytes: 8_388_608,
  blob_bytes: 104_857_600,
  blob_key_bytes: 1024,
  /** The longest an address from blob.url works, in seconds. */
  blob_url_seconds: 3600,
  /** The most bytes one blob.get answers: past it, read ranges or hand out an address. */
  blob_read_bytes: 16_777_216,
  /** The largest file, sent in parts (blob.upload). */
  blob_file_bytes: 549_755_813_888,
  /** The size of a part, unless the file would then need more than `blob_parts` of them. */
  blob_part_bytes: 8_388_608,
  blob_parts: 10_000,
  /** The longest an upload in parts stays open, in seconds. */
  blob_upload_seconds: 604_800,
  /** A picture that `blob.resize` reads, and the longest side of what it writes. */
  image_bytes: 33_554_432,
  image_side: 4096,
  /** A document that `blob.pdf` writes: its HTML, its header or its footer, all its images and fonts. */
  document_html_bytes: 4_194_304,
  document_band_bytes: 65_536,
  document_files_bytes: 16_777_216,
  document_files: 100,
  document_attachments: 10,
  /** Queues: messages of 128 KB, batches of 100. */
  queue_message_bytes: 131_072,
  queue_batch: 100,
  queue_delay_seconds: 43_200,
  call_timeout_ms: 30_000,
  /** A durable step's value, as JSON. */
  step_value_bytes: 1_048_576,
  /** Mail: 50 addresses across to, cc and bcc (SES, Cloudflare, Resend, Postmark). */
  email_recipients: 50,
  /** A whole message, attachments decoded, under the smallest of the providers (Postmark). */
  email_bytes: 10_485_760,
  email_attachments: 10,
  /** people.get: ids per call. */
  people_ids: 100,
  /** people.search: people per page. */
  people_search_limit: 50,
  /** A person's preferences for one app, as JSON. */
  preferences_bytes: 65_536,
  /** The longest window of a rate limit: a year. */
  rate_window_seconds: 31_536_000,
  /** A secret's value in the Vault (keys, tokens, a PEM certificate). */
  secret_bytes: 16_384,
  /** A realtime message's data, as JSON: a notice, not a document (Pusher allows 10 KB, Ably 64). */
  realtime_message_bytes: 32_768,
  /** http.fetch: the body sent, and the body received, each. */
  http_body_bytes: 8_388_608,
  /** connector.query: the values of a statement, the rows it gives, the time it takes. */
  connector_params: 1000,
  connector_rows: 10_000,
  connector_statement_ms: 25_000,
} as const;

const Statement = z.strictObject({
  sql: z.string().min(1).max(limits.sql_bytes),
  params: z.array(SqlValue).max(limits.sql_params).default([]),
});

/** What an admin calls an agent. */
const AgentName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

/** The headers of a call outside, in order; those of the connection (host...) are left out. */
const CallHeaders = z
  .array(
    z.strictObject({
      name: z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_|~-]{1,128}$/),
      value: z
        .string()
        .max(16_384)
        .regex(/^[\t -~]*$/),
    }),
  )
  .max(100)
  .default([]);

/** What an address answered. */
const CallAnswer = z.strictObject({
  status: z.int().min(100).max(599),
  /** Names in lower case; a name may come back (`set-cookie`). */
  headers: z.array(z.strictObject({ name: z.string(), value: z.string() })),
  /** Decoded: a compressed answer comes back as its text. At most http_body_bytes. */
  body: Base64,
});

const ColumnName = z
  .string()
  .max(128)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/);

/**
 * What a tracked read saw, for `database.batch` to check that it still holds. Both are the
 * host's own marks: an app hands them back as they are and never reads anything into them.
 */
const ReadMark = z.strictObject({
  /** The state of the database at the read: the same mark means nothing was written since. */
  revision: z.string().min(1).max(128),
  /** The rows the read gave. */
  digest: z.string().min(1).max(128),
});

const QueryMeta = z.strictObject({
  changes: z.int().nonnegative(),
  last_row_id: z.union([z.int(), z.null()]),
  rows_read: z.int().nonnegative(),
  rows_written: z.int().nonnegative(),
  duration_ms: z.number().nonnegative(),
});

/** Rows come as arrays in the order of `columns`: half the bytes of objects, and no lost duplicate names. */
const QueryResult = z.strictObject({
  columns: z.array(z.string()),
  rows: z.array(z.array(SqlValue)),
  meta: QueryMeta,
  /** Only when the call asks for it (`track`). */
  read: ReadMark.optional(),
});

const KvKey = z.string().min(1).max(limits.kv_key_bytes);
const Encoding = z.enum(["utf8", "base64"]);
const BlobKey = z.string().min(1).max(limits.blob_key_bytes);

const BlobUploadId = z.strictObject({ id: z.string().min(1).max(128) });

/** A file on its way, sent in parts of the same size (the last may be shorter). */
const BlobUpload = z.strictObject({
  id: z.string(),
  key: BlobKey,
  /** Null when it was not known at the start (a stream). */
  size: z.int().nonnegative().nullable(),
  part_bytes: z.int().positive(),
  /** How many parts make the file; null when its size is not known. */
  parts: z.int().nonnegative().nullable(),
  /** The parts the host has, in order: an interrupted upload sends the others. */
  received: z.array(z.int().positive()),
  /** The file is whole and in place: nothing is left to send. */
  complete: z.boolean(),
  expires_at: Timestamp,
  /**
   * Where the parts go, straight from a browser: `PUT ?part=<n>`, then `POST` to finish; `GET`
   * says what arrived, `DELETE` gives up. Null when the size is not known or when this host
   * hands out no addresses: the parts then go through `blob.upload_part`.
   */
  url: z.string().nullable(),
});

const BlobObject = z.strictObject({
  key: BlobKey,
  size: z.int().nonnegative(),
  etag: z.string(),
  content_type: z.string().nullable(),
  uploaded_at: Timestamp,
  metadata: Metadata,
});

const QueueMessage = z.strictObject({
  body: z.json(),
  delay_seconds: z.int().min(0).max(limits.queue_delay_seconds).optional(),
  /** Two sends with the same key within 24 hours enqueue one message. */
  dedup_key: z.string().max(128).optional(),
});

/** A plain address: no display name, no comment, one `@`. Checked again by the provider. */
const EmailAddress = z
  .string()
  .max(254)
  .regex(/^[^\s@<>()",;:]+@[^\s@<>()",;:]+$/);
const Mailbox = z.strictObject({
  email: EmailAddress,
  name: z.string().min(1).max(128).optional(),
});
/**
 * Who a mail goes to: an address, or a person of the Organization that the host resolves to
 * the address it knows. An app writes to a member without reading anyone's address.
 */
const Recipient = z.union([Mailbox, z.strictObject({ person: z.string().min(1).max(128) })]);

const GuestId = z.string().regex(/^gst_[0-9A-Z]{26}$/);
const LinkId = z.string().regex(/^lnk_[0-9A-Z]{26}$/);
const LinkPath = z
  .string()
  .max(2048)
  .regex(/^\/(?![/\\])[!"$-[\]-~]*$/);
const GuestView = z.strictObject({
  id: GuestId,
  email: z.string(),
  created_at: Timestamp,
  /** The day of their last visit, or when they were invited. */
  seen_at: Timestamp,
});

/** What `notify` tells one person, whatever the ways it takes: drawn by the SDK. */
const MessageId = z.string().regex(/^msg_[A-Za-z0-9_-]{1,64}$/);
/**
 * A mail that says the same as a notification. The host asks what the person and the admin chose
 * for it, and with `wait` gives the person time to see the notification first.
 */
const MessageMail = z.strictObject({
  id: MessageId,
  /** When the app said it. */
  at: Timestamp,
  /** A notification went with it, and the caller comes back at `retry_at`. */
  wait: z.boolean(),
});

/** A number as it is dialled from any country (E.164): `+33612345678`. */
const PhoneNumber = z.string().regex(/^\+[1-9][0-9]{6,14}$/);
/** The SDK draws it before the text message leaves, so that the app can keep it. */
const SmsId = z.string().regex(/^sms_[A-Za-z0-9_-]{1,64}$/);

/** A channel in the app's own words, which an admin connects to a real one. */
const ChatChannel = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
/** The SDK draws it before the mail leaves, so that the app can keep it with its own rows. */
const MailId = z.string().regex(/^eml_[A-Za-z0-9_-]{1,64}$/);
const MailThread = z.string().min(1).max(200);
const ReceivedMailId = z.string().regex(/^rcv_[A-Za-z0-9_-]{1,64}$/);
const MailAddressName = z.string().regex(MAIL_ADDRESS);

/**
 * What became of a mail for one recipient. `captured`: a development host kept it. `sent`: the
 * provider took it. `delivered`: the recipient's server did. `delayed`: it is tried again.
 * `blocked`: it did not leave, the Organization no longer writes to that address.
 */
export const MailStatus = z.enum([
  "queued",
  "captured",
  "sent",
  "delivered",
  "delayed",
  "bounced",
  "complained",
  "blocked",
  "failed",
]);
export type MailStatus = z.infer<typeof MailStatus>;

const Attachment = z.strictObject({
  filename: z.string().min(1).max(255),
  content_type: z.string().min(1).max(255),
  content: Base64,
  /** Set to show the file inside the HTML (`<img src="cid:logo">`) instead of attaching it. */
  inline_id: z.string().min(1).max(128).optional(),
});

/**
 * What a resource is. `job` names a run of a cron (`manifest.jobs`), a timer schedule or a
 * queue consumer: the durable steps of that run belong to it.
 */
export const ResourceKind = z.enum([
  "database",
  "kv",
  "blob",
  "queue",
  "schedule",
  "secret",
  "job",
  "realtime",
  "connector",
]);

/** A person of the Organization: `per_<ULID>` on a server, any short id in tests and in dev. */
const PersonId = z.string().min(1).max(128);
/** A team: `admin`, `sales`. */
const TeamId = z.string().regex(/^[a-z][a-z0-9-]{1,33}$/);

/**
 * A person as an app sees them (C10). `teams` only with `directory.teams.read`; never an
 * address: mail a person with `email.send` and `{ person }`.
 */
const PersonView = z.strictObject({
  id: PersonId,
  kind: z.enum(["member", "guest"]),
  name: z.string(),
  /** A path on the app's own host (`/_sf/avatar/<id>`), or null. */
  avatar: z.string().nullable(),
  locale: z.string().nullable(),
  time_zone: z.string().nullable(),
  teams: z.array(TeamId).optional(),
});

/** Administration (P2-14): a person as the admin sees them, address included. */
const AdminPerson = z.strictObject({
  id: PersonId,
  email: z.string(),
  name: z.string().nullable(),
  kind: z.enum(["member", "guest"]),
  teams: z.array(TeamId),
  disabled: z.boolean(),
  /** When one of their sessions was last used, to the hour; null when they never signed in. */
  last_seen_at: Timestamp.nullable().optional(),
  /** Whether a Forgeron account is linked, which signs them in. */
  linked: z.boolean().optional(),
  /** How many passkeys they made here. */
  passkeys: z.int().nonnegative().optional(),
});

/** The ways to sign in besides a passkey and a mailed code. */
const SignInSettings = z.strictObject({
  /** Sign in with Forgeron; null where there is none (a server of one's own). */
  forgeron: z.boolean().nullable(),
  /**
   * The company's own accounts, once declared (`stackforge sign-in company`). `required`: everyone
   * but the admins signs in with them only.
   */
  company: z.strictObject({ name: z.string(), required: z.boolean() }).nullable(),
});

const AdminInvitation = z.strictObject({
  id: z.string(),
  email: z.string(),
  teams: z.array(TeamId),
  invited_by: PersonId.nullable(),
  expires_at: Timestamp,
});

/** Who an app's access line is for: `everyone`, `team:<id>` or `person:<id>`. */
const AccessSubject = z.string().min(1).max(135);

/** What a subject gets in an app: every level, a profile the app declares, chosen levels, nothing. */
const AccessGrant = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all") }),
  z.strictObject({ kind: z.literal("profile"), profile: z.string().min(1).max(64) }),
  z.strictObject({ kind: z.literal("custom"), levels: z.array(z.string().min(1).max(64)) }),
  z.strictObject({ kind: z.literal("none") }),
]);

/** An app of the Organization, by its address label (`notes` for notes.<domain>). */
const AppId = z.string().min(1).max(63);
/** The origin of a site that may show the app in a frame: what a CSP takes, and nothing more. */
const EmbedSite = z
  .string()
  .max(264)
  .regex(
    /^(?:https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*|http:\/\/(?:[a-z0-9-]+\.)?localhost)(?::[0-9]{1,5})?$/,
  );
const EmbedSites = z.strictObject({ sites: z.array(EmbedSite).max(50) });

/** What Forgeron revoked under a version, and why. */
const Revoked = z.strictObject({
  kind: z.string(),
  subject: z.string(),
  reason: z.string(),
  at: Timestamp,
});

/** A version of an app as the admin sees it (C7 install state). */
const AdminVersion = z.strictObject({
  version: z.string(),
  digest: z.string(),
  received_at: Timestamp,
  live_since: Timestamp.nullable(),
  sealed_by: z.array(z.string()),
  distribution: z.string(),
  /** Official, Partner or Developer (C9): the badge shown beside the version. */
  trust_level: z.enum(["official", "partner", "developer"]).optional(),
  /** SF6017 or SF6018 when a Partner approval did not apply, or ended since. */
  trust_note: z.string().optional(),
  /**
   * Set when Forgeron revoked something this version stands on (SF6005). A live version keeps
   * serving: an admin decides, from the reason.
   */
  revoked: Revoked.optional(),
});

/** What the admins ask of every version that installs here. */
const TrustPolicy = z.strictObject({
  only_trusted: z.boolean(),
  official_builds_only: z.boolean(),
  /**
   * Isolation mode: only versions Forgeron built install, no development or unsigned one does,
   * and an exceptional permission (`system.*`, `feature.*`) is refused unless `allow` lists it.
   * Official apps are not concerned.
   */
  isolation: z.strictObject({ on: z.boolean(), allow: z.array(z.string()).max(64) }),
});

/** One permission of a waiting version, against the live one. */
const PermissionChange = z.strictObject({
  permission: z.string(),
  level: z.string().nullable(),
  why: z.string().nullable(),
  /** `new`: the live version did not ask for it; `widened`: more targets; `same`: unchanged. */
  change: z.enum(["new", "widened", "same"]),
});

/** admin.audit.search: events per page. Not in `limits`: only Administration calls it. */
const AUDIT_SEARCH_LIMIT = 500;

/**
 * How many times one app may lead another to work: past it, an app calls and tells no other, so
 * that two apps that answer each other stop. The host counts, in its tickets and its runs: an app
 * neither says nor sees where it is.
 */
export const BRIDGE_HOPS = 8;

/** The person a run is for, as the app wrote it when it started the run. */
export const RunPerson = z.strictObject({
  kind: z.enum(["user", "job", "app", "none"]),
  id: z.string(),
  levels: z.array(z.string()),
  name: z.string().nullable(),
  teams: z.array(z.string()),
});

const RunId = z.string().min(1).max(256);
const StepName = z.string().min(1).max(128);

/**
 * The run, of kind `event`, that sends what an action or a step asked to send once its writes were
 * saved. The SDK does it: no handler has this name, and the app declares no queue for it.
 */
export const SEND_RUN = "_sf.send";

/**
 * A run: a piece of work the host keeps until the app did it, and tries again when it fails. The
 * handler of an event, a timer of a schedule, a workflow; the host starts those of the crons
 * itself.
 */
const RunStart = z.strictObject({
  /** Chosen by the app, which knows it before the batch goes out. */
  id: RunId,
  kind: z.enum(["event", "timer", "workflow"]),
  /** The handler, the schedule or the workflow it runs. */
  name: z.string().min(1).max(128),
  /** One run per key and name: a second start is ignored, or takes the place of one that waits. */
  key: RunId.optional(),
  replace: z.boolean().optional(),
  /** Runs of one name and one `order` go one after the other, in the order they were started. */
  order: RunId.optional(),
  /** Not before; default: at once. */
  at: Timestamp.optional(),
  input: z.json(),
  /** Who the work is for, given back to the app with it. */
  person: RunPerson.optional(),
});

/** A path of the app itself (`/deals/dl_1`), never another address. */
const AppPath = z
  .string()
  .max(1024)
  .regex(/^\/([^\s/\\][^\s\\]*)?$/);

/**
 * A question to people, kept by the host and not by the app: who may answer is checked when they
 * do. One "no" declines it; it is approved once `need` people said yes.
 */
const Approval = z.strictObject({
  title: z.string().min(1).max(200),
  /** What they decide on, by label: `{ amount: 5000 }`. */
  show: z.record(z.string().min(1).max(64), z.json()).optional(),
  /** Where they see what it is about: a path of this app. */
  link: AppPath.optional(),
  /** Who may answer: people, and those who are in a team when they answer. */
  to: z
    .array(z.union([z.strictObject({ person: PersonId }), z.strictObject({ team: TeamId })]))
    .min(1)
    .max(50),
  /** How many must say yes; default: one. */
  need: z.int().min(1).max(50).optional(),
  /** Whoever started the run may answer as well; they may not by default. */
  self: z.boolean().optional(),
  /**
   * A yes is signed with the person's passkey, on the sign-in address: never through the app. A
   * development host takes it unsigned; a host without passkeys refuses to ask.
   */
  sign: z.boolean().optional(),
});

const Answer = z.strictObject({
  person: z.string(),
  approved: z.boolean(),
  comment: z.string().nullable(),
  at: Timestamp,
  /** Given with the person's passkey: the host keeps the signature. */
  signed: z.literal(true).optional(),
});

/** A file in the folder of a compute, as the manifest writes them. */
const ComputeFile = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/);

/** A compute of the manifest to run, apart from the app. */
const ComputeAsk = z.strictObject({
  name: z.string().min(1).max(128),
  /** Given to it as `input.json`. */
  input: z.json(),
  /** The files of the app put in its folder, by the name they have there. */
  files: z.record(ComputeFile, BlobKey),
  /** Where the files it leaves go among those of the app. The others are lost. */
  save: z.record(ComputeFile, BlobKey),
});

/**
 * What the step of a compute gives. The files are kept once it ended well, all of them or none. A
 * failure is final: what the script would do again. The host tries again by itself what is its own.
 */
export const ComputeAnswer = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("done"),
    /** What it wrote in `output.json`; null when it wrote none. */
    output: z.json(),
    /** The files kept, by the name they had in its folder, with their size in bytes. */
    files: z.record(z.string(), z.int().nonnegative()),
  }),
  z.strictObject({
    status: z.literal("failed"),
    error: z.string(),
    /** The end of what it wrote on its error output. */
    log: z.string(),
  }),
]);
export type ComputeAnswer = z.infer<typeof ComputeAnswer>;

/**
 * What a run waits for, under the name of the step that waits: a time, an event, an approval, one
 * of these two until a time, or a compute. The host then saves the step: the payload of the event,
 * `null` once it is late; for an approval its `status` and its `answers`; a `ComputeAnswer`.
 */
const RunWait = z
  .strictObject({
    step: StepName,
    at: Timestamp.optional(),
    event: z
      .strictObject({
        name: z.string().min(1).max(128),
        /** The fields its payload must have, first level only. */
        match: z
          .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
          .optional(),
      })
      .optional(),
    approval: Approval.optional(),
    compute: ComputeAsk.optional(),
  })
  .refine(
    (w) =>
      (w.at ?? w.event ?? w.approval ?? w.compute) !== undefined &&
      [w.event, w.approval, w.compute].filter((one) => one !== undefined).length < 2 &&
      (w.compute === undefined || w.at === undefined),
    {
      message: "give a time, an event, an approval or a compute; a time goes with the first two",
      path: ["at"],
    },
  );

/**
 * What is saved in the same transaction as the statements of a batch: all of it, or nothing. A
 * crash can then neither lose an event nor run a finished step again.
 */
const Work = z.strictObject({
  /** The attempt of a run these writes come from; refused once another attempt took over. */
  run: z.strictObject({ id: RunId, attempt: z.int().positive() }).optional(),
  /** The step of that run they finish, with its result. */
  step: z
    .strictObject({
      name: StepName,
      value: z.json(),
      /** The step was given up: `value` says why, and it is not tried again. */
      failed: z.boolean().optional(),
    })
    .optional(),
  /** What that run waits for from now on; one it waits for already keeps its time. */
  waits: z.array(RunWait).max(limits.run_steps).optional(),
  /** Nothing else to do for now: the run stops here until one of its waits is over. */
  park: z.boolean().optional(),
  /** These are the last writes of that run: it is done, or failed when `error` says why. */
  end: z.boolean().optional(),
  /** What the run gives back, kept with it. */
  output: z.json().optional(),
  error: z.string().max(4096).optional(),
  /** Events for the runs that wait for them, now or later in their course. */
  signal: z
    .array(z.strictObject({ name: z.string().min(1).max(128), payload: z.json() }))
    .max(limits.batch_runs)
    .optional(),
  /** Timers that no longer have to run, and workflows that must stop. */
  cancel: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(128),
        id: RunId.optional(),
        key: RunId.optional(),
        kind: z.enum(["timer", "workflow"]).optional(),
      }),
    )
    .max(limits.batch_runs)
    .optional(),
  start: z.array(RunStart).max(limits.batch_runs).optional(),
  /**
   * An action that must happen once, however many times it is asked (`Idempotency-Key`). `take`
   * says whether it was done, or goes on elsewhere, and else gives it to `attempt`. `keep` saves
   * its answer with the writes of the batch, and refuses them (`unavailable`) once another
   * attempt took it. `drop` gives it back, when it failed.
   */
  once: z
    .strictObject({
      do: z.enum(["take", "keep", "drop"]),
      key: z.string().min(1).max(1024),
      attempt: z.string().min(1).max(64),
      /** What was asked, for `take`: the same key for something else is a mistake. */
      digest: z.string().max(128).optional(),
      /** The answer, for `keep`; absent when there is none. */
      result: z.json().optional(),
    })
    .optional(),
});

/** The methods an app may use: CONNECT and TRACE open or show a connection, never a call. */
const HttpMethod = z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

/** An http or https address, without a user name or a password in it (they go in a header). */
function isCallAddress(text: string): boolean {
  if (!URL.canParse(text)) return false;
  const url = new URL(text);
  return /^https?:$/.test(url.protocol) && url.username === "" && url.password === "";
}

/** One entry per op: the resource kind it acts on, its arguments, its result. */
/** Values to close, by field, as JSON text: 20 at most. */
const EnclaveValues = z
  .record(z.string().min(1).max(63), z.string().min(1).max(8192))
  .refine((values) => {
    const fields = Object.keys(values).length;
    return fields >= 1 && fields <= 20;
  }, "1 to 20 fields");

export const operations = {
  "host.hello": {
    kind: "host",
    args: z.strictObject({}),
    result: z.strictObject({
      api: z.literal("host-api/1"),
      host_version: z.string(),
      app: z.strictObject({ id: z.string(), version: z.string() }),
      resources: z.array(
        z.strictObject({
          kind: ResourceKind,
          name: z.string(),
        }),
      ),
      limits: z.record(z.string(), z.number()),
      /** What the host knows of its own integrity (Trust): `official` runs every op. */
      integrity: z.strictObject({
        status: z.enum(["official", "community", "modified", "development"]),
        banner: z.string().nullable(),
      }),
    }),
  },
  "database.query": {
    kind: "database",
    args: Statement.extend({
      /** Gives the mark of this read, to name it later in the `reads` of a batch. */
      track: z.boolean().optional(),
      /**
       * The writes the caller keeps for its next batch. The host applies them, in order, runs
       * the query, then undoes them: the caller reads its own writes, nobody else sees them. The
       * query itself then writes nothing (`forbidden_statement`).
       */
      pending: z.array(Statement).max(limits.batch_statements).optional(),
    }),
    result: QueryResult,
  },
  "database.batch": {
    kind: "database",
    /** Every statement in one transaction: all apply or none (D1 batch). */
    args: z
      .strictObject({
        /** At least one, unless there is `work`. */
        statements: z.array(Statement).max(limits.batch_statements),
        /**
         * What the writes were decided on. When the database moved past `revision`, the host runs
         * each query again inside the transaction, at its place (`after`), and refuses the batch
         * with `precondition_failed` unless every one still gives the rows of its `digest`: two
         * callers that read the same row cannot both write over it. No query listed: any write
         * since `revision` refuses the batch.
         */
        reads: z
          .strictObject({
            revision: ReadMark.shape.revision,
            queries: z
              .array(
                Statement.extend({
                  digest: ReadMark.shape.digest,
                  /** How many of `statements` were pending at the read; it runs again after them. */
                  after: z.int().min(0).max(limits.batch_statements).optional(),
                }),
              )
              .max(limits.batch_reads),
          })
          .optional(),
        /** Runs started, moved or ended with these writes: only on the database `main`. */
        work: Work.optional(),
      })
      .refine((a) => a.statements.length > 0 || a.work !== undefined, {
        message: "give a statement, or work",
        path: ["statements"],
      }),
    result: z.strictObject({
      results: z.array(QueryResult),
      /** For `take`: `digest` is what the first one asked, `result` what it answered. */
      once: z
        .strictObject({
          state: z.enum(["new", "running", "done"]),
          digest: z.string(),
          result: z.json().optional(),
        })
        .optional(),
    }),
  },
  "database.search": {
    kind: "database",
    /**
     * Full-text search of one table, on the index the host builds and keeps for it: accents,
     * capitals and plurals do not count, the last word may be a beginning, and what is written
     * with a mistake is found after what matches exactly. The table has a column `id`.
     */
    args: z.strictObject({
      table: ColumnName,
      /** The columns searched, and what a word found in each weighs. */
      fields: z
        .record(ColumnName, z.number().positive().max(1000))
        .refine((f) => Object.keys(f).length >= 1 && Object.keys(f).length <= limits.search_fields),
      /** What a person typed. Every word is wanted; words between quotes are taken as they are. */
      text: z.string().max(limits.search_text),
      /** False: only the words as written, for a reference or a code. */
      typos: z.boolean().default(true),
      /** A condition on the columns of the table, as in `SELECT ... WHERE`. */
      where: Statement.optional(),
      limit: z.int().min(1).max(limits.search_limit).default(20),
      /** As in `database.query`. */
      pending: z.array(Statement).max(limits.batch_statements).optional(),
    }),
    result: z.strictObject({
      /** The best first: the rows themselves are the caller's to read. */
      hits: z.array(
        z.strictObject({
          id: SqlValue,
          /** Found only by allowing typing mistakes. */
          approximate: z.boolean(),
        }),
      ),
      /**
       * The words the search came down to, without accents or capitals, the nearest first; `*`
       * ends one that is a beginning. They show the caller where a row answers.
       */
      words: z.array(z.string()),
    }),
  },
  /** The run of a name by its id, or the last one of its key; `null` once the host forgot it. */
  "database.run": {
    kind: "database",
    args: z.union([
      z.strictObject({ name: z.string().min(1).max(128), id: RunId }),
      z.strictObject({ name: z.string().min(1).max(128), key: RunId }),
    ]),
    result: z.strictObject({
      run: z
        .strictObject({
          id: z.string(),
          state: z.enum(["ready", "running", "waiting", "done", "failed", "cancelled"]),
          /** When it runs next; `null` when only an event, or the run before it, can tell. */
          at: Timestamp.nullable(),
          attempts: z.int().nonnegative(),
          /** What it gave back, once it is done. */
          output: z.json().optional(),
          /** Why it failed, the last time. */
          error: z.string().optional(),
        })
        .nullable(),
    }),
  },
  /** The approvals this app asks for that wait for the person of the ticket. */
  "approval.list": {
    kind: "database",
    args: z.strictObject({}),
    result: z.strictObject({
      approvals: z.array(
        z.strictObject({
          run: z.string(),
          step: z.string(),
          /** The workflow that asks. */
          name: z.string(),
          title: z.string(),
          show: z.record(z.string(), z.json()),
          link: z.string().nullable(),
          /** Who started the workflow; null when nobody did (a cron, a webhook). */
          asked_by: z.string().nullable(),
          asked_at: Timestamp,
          /** After it, it is too late to answer. */
          until: Timestamp.nullable(),
          need: z.int(),
          answers: z.array(Answer),
          /** A yes takes the person's passkey, at `sign_at`. */
          sign: z.literal(true).optional(),
          /** Where they read it and sign; absent on a development host, which takes any answer. */
          sign_at: z.url().optional(),
        }),
      ),
    }),
  },
  /**
   * The answer of the person of the ticket: one of those asked, now, and not who started the run
   * unless the approval says so. `precondition_failed` for a yes that must be signed.
   */
  "approval.answer": {
    kind: "database",
    args: z.strictObject({
      run: RunId,
      step: StepName,
      approved: z.boolean(),
      comment: z.string().max(2000).optional(),
    }),
    result: z.strictObject({
      status: z.enum(["open", "approved", "declined"]),
      /** How many more must say yes. */
      missing: z.int().nonnegative(),
    }),
  },
  "kv.get": {
    kind: "kv",
    args: z.strictObject({ key: KvKey, encoding: Encoding.default("utf8") }),
    result: z.strictObject({
      value: z.string().nullable(),
      metadata: Metadata.nullable(),
      expires_at: Timestamp.nullable(),
    }),
  },
  "kv.put": {
    kind: "kv",
    args: z
      .strictObject({
        key: KvKey,
        value: z.string(),
        encoding: Encoding.default("utf8"),
        /** At least 60 seconds, as Workers KV. Give one of the two, or neither. */
        ttl_seconds: z.int().min(60).optional(),
        expires_at: Timestamp.optional(),
        metadata: Metadata.optional(),
      })
      .refine((a) => a.ttl_seconds === undefined || a.expires_at === undefined, {
        message: "give ttl_seconds or expires_at, not both",
      }),
    result: z.strictObject({}),
  },
  "kv.delete": {
    kind: "kv",
    args: z.strictObject({ key: KvKey }),
    result: z.strictObject({ deleted: z.boolean() }),
  },
  "kv.list": {
    kind: "kv",
    args: z.strictObject({
      prefix: z.string().default(""),
      cursor: z.string().nullable().default(null),
      limit: z.int().min(1).max(limits.kv_list_limit).default(limits.kv_list_limit),
    }),
    result: z.strictObject({
      keys: z.array(
        z.strictObject({
          key: z.string(),
          metadata: Metadata.nullable(),
          expires_at: Timestamp.nullable(),
        }),
      ),
      /** Null once the list is complete. */
      cursor: z.string().nullable(),
    }),
  },
  "blob.head": {
    kind: "blob",
    args: z.strictObject({ key: BlobKey }),
    result: z.strictObject({ object: BlobObject.nullable() }),
  },
  "blob.get": {
    kind: "blob",
    args: z.strictObject({
      key: BlobKey,
      range: z
        .strictObject({ offset: z.int().nonnegative(), length: z.int().positive().optional() })
        .optional(),
    }),
    result: z.strictObject({ object: BlobObject.nullable(), body: Base64.nullable() }),
  },
  "blob.put": {
    kind: "blob",
    args: z.strictObject({
      key: BlobKey,
      body: Base64,
      content_type: z.string().optional(),
      metadata: Metadata.optional(),
      /** Refuse with `precondition_failed` unless the current etag matches (`*`: must not exist). */
      if_match: z.string().optional(),
      if_none_match: z.literal("*").optional(),
    }),
    result: z.strictObject({ object: BlobObject }),
  },
  /**
   * A picture made smaller, written beside the one it comes from: the bytes never pass through
   * the app. JPEG, PNG and WebP; what a phone hides in a photo (the place, the camera) does not
   * follow. `constraint_failed`: not a picture; `too_large`: more pixels than a host reads.
   */
  "blob.resize": {
    kind: "blob",
    args: z.strictObject({
      key: BlobKey,
      /** Where the picture goes, in place of the file there. */
      to: BlobKey,
      width: z.int().min(1).max(limits.image_side).optional(),
      height: z.int().min(1).max(limits.image_side).optional(),
      /** `cover` fills the width and the height, and cuts what goes past them. */
      fit: z.enum(["inside", "cover"]).default("inside"),
      /** Absent: a PNG when something shows through, a JPEG otherwise. */
      format: z.enum(["jpeg", "png", "webp"]).optional(),
      /** Of a JPEG. */
      quality: z.int().min(1).max(100).default(80),
      metadata: Metadata.optional(),
    }),
    result: z.strictObject({
      object: BlobObject,
      width: z.int().min(1),
      height: z.int().min(1),
    }),
  },
  /**
   * A document written as a PDF among the files of the app: HTML with its styles, laid out in pages
   * by an engine that reaches no address. `constraint_failed`: what a PDF cannot hold, an image
   * that is not one; `precondition_failed`: a file that is not there; `too_large`: past a limit.
   */
  "blob.pdf": {
    kind: "blob",
    args: z.strictObject({
      /** Where the PDF goes, in place of the file there. */
      to: BlobKey,
      html: z.string().max(limits.document_html_bytes),
      /** Repeated on every page; an element of the class `pageNumber` or `totalPages` gets the number. */
      header: z.string().max(limits.document_band_bytes).optional(),
      footer: z.string().max(limits.document_band_bytes).optional(),
      size: z.enum(["A3", "A4", "A5", "Letter"]).default("A4"),
      landscape: z.boolean().default(false),
      /** In millimetres, on the four sides. */
      margin: z.number().min(0).max(100).default(15),
      title: z.string().max(500).optional(),
      author: z.string().max(500).optional(),
      /** A BCP 47 tag: `fr`, `en-GB`. */
      language: z.string().max(35).optional(),
      /** A PDF/A-3a, made to be kept for years. */
      archive: z.boolean().default(false),
      /** The files the `<img>` of the document name, and the fonts it is written with. */
      images: z.array(BlobKey).max(limits.document_files).default([]),
      fonts: z.array(BlobKey).max(limits.document_files).default([]),
      attachments: z
        .array(
          z.strictObject({
            name: z.string().min(1).max(255),
            content_type: z.string().min(1).max(255),
            /** Text: an electronic invoice is XML. */
            content: z.string().max(limits.document_html_bytes),
            description: z.string().max(500).optional(),
            relationship: z
              .enum(["source", "data", "alternative", "supplement"])
              .default("supplement"),
          }),
        )
        .max(limits.document_attachments)
        .default([]),
      metadata: Metadata.optional(),
    }),
    result: z.strictObject({ object: BlobObject }),
  },
  /**
   * A short-lived address a browser (or any HTTP client) can GET or PUT the file at, with no
   * token and without the bytes passing through the app: for an upload or a download of a file
   * larger than a JSON call carries (`blob_json_bytes`). The host checks the app's declared size
   * and types when the address is used, and refuses a PUT that breaks them.
   */
  "blob.url": {
    kind: "blob",
    args: z.strictObject({
      key: BlobKey,
      method: z.enum(["GET", "PUT"]),
      /** How long the address works; at most `blob_url_seconds`. */
      expires_seconds: z.int().min(1).max(limits.blob_url_seconds).default(300),
      /** For PUT: the media type the upload must declare (checked against the app's types). */
      content_type: z.string().min(1).max(255).optional(),
      /** For GET: the browser saves the file under this name instead of showing it. */
      filename: z.string().min(1).max(255).optional(),
    }),
    result: z.strictObject({
      url: z.string(),
      method: z.enum(["GET", "PUT"]),
      expires_at: Timestamp,
    }),
  },
  /**
   * Opens an upload in parts, for a file of any size up to `blob_file_bytes`. The declared size
   * and type are checked now, each part's size when it arrives. The file shows only once every
   * part is there; an upload left behind goes by itself when it expires.
   */
  "blob.upload": {
    kind: "blob",
    args: z.strictObject({
      key: BlobKey,
      size: z.int().nonnegative().max(limits.blob_file_bytes).optional(),
      content_type: z.string().min(1).max(255).optional(),
      metadata: Metadata.optional(),
      /** Refuse, now and at the end, when the key already holds a file. */
      if_none_match: z.literal("*").optional(),
      expires_seconds: z.int().min(60).max(limits.blob_upload_seconds).default(86_400),
    }),
    result: z.strictObject({ upload: BlobUpload }),
  },
  /** Where an upload stands, with its address; null when it is unknown, given up or expired. */
  "blob.upload_status": {
    kind: "blob",
    args: BlobUploadId,
    result: z.strictObject({ upload: BlobUpload.nullable() }),
  },
  /** One part sent by the app itself; the same number again replaces it. */
  "blob.upload_part": {
    kind: "blob",
    args: BlobUploadId.extend({ part: z.int().min(1).max(limits.blob_parts), body: Base64 }),
    result: z.strictObject({ etag: z.string() }),
  },
  /** Puts the file in place; `precondition_failed` while a part is missing. Safe to repeat. */
  "blob.upload_complete": {
    kind: "blob",
    args: BlobUploadId,
    result: z.strictObject({ object: BlobObject }),
  },
  "blob.upload_abort": {
    kind: "blob",
    args: BlobUploadId,
    result: z.strictObject({ aborted: z.boolean() }),
  },
  "blob.delete": {
    kind: "blob",
    args: z.strictObject({ keys: z.array(BlobKey).min(1).max(1000) }),
    result: z.strictObject({ deleted: z.int().nonnegative() }),
  },
  "blob.list": {
    kind: "blob",
    args: z.strictObject({
      prefix: z.string().default(""),
      delimiter: z.string().optional(),
      cursor: z.string().nullable().default(null),
      limit: z.int().min(1).max(1000).default(1000),
    }),
    result: z.strictObject({
      objects: z.array(BlobObject),
      prefixes: z.array(z.string()),
      cursor: z.string().nullable(),
    }),
  },
  "queue.send": {
    kind: "queue",
    args: QueueMessage,
    result: z.strictObject({ message_id: z.string(), deduplicated: z.boolean() }),
  },
  "queue.send_batch": {
    kind: "queue",
    args: z.strictObject({ messages: z.array(QueueMessage).min(1).max(limits.queue_batch) }),
    result: z.strictObject({ message_ids: z.array(z.string()) }),
  },
  "schedule.at": {
    kind: "schedule",
    /** A one-off timer on a declared schedule; crons are declared in the manifest and fired by the host. */
    args: z.strictObject({
      run_at: Timestamp,
      payload: z.json().default(null),
      /** One timer per key: a second `at` with the same key moves it. */
      key: z.string().max(256).optional(),
    }),
    result: z.strictObject({ id: z.string(), replaced: z.boolean() }),
  },
  "schedule.cancel": {
    kind: "schedule",
    args: z.union([z.strictObject({ id: z.string() }), z.strictObject({ key: z.string() })]),
    result: z.strictObject({ cancelled: z.boolean() }),
  },
  "secret.get": {
    kind: "secret",
    args: z.strictObject({}),
    result: z.strictObject({ value: z.string() }),
  },
  /**
   * A call through a connector the app declares: the host finds where it leads and what proves
   * who calls (given by an admin, kept in the Vault), adds it, and makes the call. The app gives
   * a path and never sees either. `not_connected` until an admin gave them. Like `http.fetch`:
   * no redirect followed, each call audited with the connector's name alone.
   */
  "connector.fetch": {
    kind: "connector",
    args: z
      .strictObject({
        /**
         * What follows the connector's address (`/orders?status=open`), or a whole address under
         * it, as an API gives for its next page.
         */
        path: z
          .string()
          .min(1)
          .max(8192)
          .regex(/^(\/|https?:\/\/)/),
        method: HttpMethod.default("GET"),
        headers: CallHeaders,
        body: Base64.optional(),
      })
      .refine((a) => a.body === undefined || (a.method !== "GET" && a.method !== "HEAD"), {
        message: "a GET or a HEAD sends no body",
      }),
    result: CallAnswer,
  },
  /**
   * One statement on the database a connector leads to (`postgres`, `mysql`), with its values
   * apart. It reads only, unless the connector declares `write`. What the database refuses is
   * `sql_error`, `constraint_failed` or `forbidden_statement`; an answer past `connector_rows` or
   * `http_body_bytes` is `too_large`, never cut. Audited with the connector's name alone.
   */
  "connector.query": {
    kind: "connector",
    args: z.strictObject({
      sql: z.string().min(1).max(limits.sql_bytes),
      params: z.array(SqlParam).max(limits.connector_params),
    }),
    result: z.strictObject({
      columns: z.array(z.string()),
      /**
       * The values of each row, in the order of the columns. A whole number JavaScript does not
       * hold exactly and a decimal are text, bytes are `{ $blob }`, an instant is ISO 8601 with a `Z`.
       */
      rows: z.array(z.array(z.json())),
      /** The rows it read or changed. */
      affected: z.number().int().nonnegative(),
      /** The number MySQL gave the first row inserted. */
      inserted: z.union([z.number(), z.string()]).nullable(),
    }),
  },
  /**
   * Whether a call through the connector has an account to use: the app's, or for a connector
   * each person connects (`delegated`) the account of the ticket's person.
   */
  "connector.status": {
    kind: "connector",
    args: z.strictObject({}),
    result: z.strictObject({
      connected: z.boolean(),
      /** The address of the account, when its service tells it. */
      account: z.string().nullable(),
      /** The path of the app where the person connects their account, for `delegated`. */
      connect: z.string().nullable(),
    }),
  },
  /**
   * Durable steps of a job run (P1-17): the SDK's `step("name", fn)` reads the step, and runs fn
   * then writes its value only when the step was never completed in this run. A run that is
   * retried (same `run_id`) skips the steps it already completed.
   */
  "step.get": {
    kind: "job",
    args: z.strictObject({ run_id: RunId, step: StepName }),
    result: z.strictObject({ found: z.boolean(), value: z.json() }),
  },
  "step.put": {
    kind: "job",
    /** A step completes once: a second put of the same step keeps the first value. */
    args: z.strictObject({ run_id: RunId, step: StepName, value: z.json() }),
    result: z.strictObject({ stored: z.boolean() }),
  },
  /**
   * Publishes a message on a realtime channel the manifest declares (M03): to everyone who joined
   * the channel, or one instance of it (`key`, like an issue's id). The host adds who sent it
   * (the app); `delivered` counts the connections it reached, none being a success.
   */
  "realtime.publish": {
    kind: "realtime",
    args: z.strictObject({
      key: z
        .string()
        .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/)
        .optional(),
      event: z.string().regex(/^[a-z][a-zA-Z0-9_.-]{0,63}$/),
      data: z.json().default(null),
    }),
    result: z.strictObject({ delivered: z.int().nonnegative() }),
  },
  /**
   * Sends a mail from the Organization's address (P2-07). No resource: the op is guarded by the
   * Trust permission `email.send` the manifest asks for and the Organization grants. The host
   * picks the sender; the app gives only the name shown. Delivery is asynchronous: `queued`
   * once a provider took it, `captured` when a development host kept it instead of sending.
   */
  "email.send": {
    kind: "email",
    args: z
      .strictObject({
        to: z.array(Recipient).min(1).max(limits.email_recipients),
        cc: z.array(Recipient).max(limits.email_recipients).optional(),
        bcc: z.array(Recipient).max(limits.email_recipients).optional(),
        reply_to: Mailbox.optional(),
        /** The name shown beside the Organization's address; the app's name when absent. */
        from_name: z.string().min(1).max(64).optional(),
        subject: z.string().min(1).max(998),
        /** At least one of the two. */
        text: z.string().max(limits.email_bytes).optional(),
        html: z.string().max(limits.email_bytes).optional(),
        attachments: z.array(Attachment).max(limits.email_attachments).optional(),
        /** A short label for the reports (`invitation`, `deal-reminder`): never a person's data. */
        tag: z
          .string()
          .regex(/^[a-z][a-z0-9_.-]{0,63}$/)
          .optional(),
        /** Two sends with the same key within 24 hours send one mail. */
        idempotency_key: z.string().min(1).max(256).optional(),
        /** The id the mail takes, drawn by the SDK: a second send with it sends nothing. */
        id: MailId.optional(),
        /**
         * What the mail is about, in the app's own words (the id of an invoice). Where the host
         * receives mail, an answer comes back to the app with it.
         */
        thread: MailThread.optional(),
        /** One of the addresses the app receives mail at, to send from. */
        from: MailAddressName.optional(),
        /** The mail received that this one answers. */
        in_reply_to: ReceivedMailId.optional(),
        /** The mail of a message (`notify`), to one person: they may not want it, or need it. */
        message: MessageMail.optional(),
      })
      .refine(
        (a) =>
          a.message === undefined ||
          (a.to.length === 1 && "person" in a.to[0]! && a.cc === undefined && a.bcc === undefined),
        { message: "the mail of a message goes to one person" },
      )
      .refine((a) => a.text !== undefined || a.html !== undefined, {
        message: "give text, html or both",
      })
      .refine(
        (a) => a.to.length + (a.cc?.length ?? 0) + (a.bcc?.length ?? 0) <= limits.email_recipients,
        { message: `at most ${limits.email_recipients} recipients across to, cc and bcc` },
      ),
    result: z.strictObject({
      message_id: z.string(),
      deduplicated: z.boolean(),
      /**
       * `held`: the person may still see the notification, ask again at `retry_at`. `skipped`:
       * they saw it, or want no such mail. Either way no mail exists.
       */
      status: z.enum(["queued", "captured", "held", "skipped"]),
      retry_at: Timestamp.optional(),
    }),
  },
  /** What became of a mail of this app, for 30 days: null when it knows none of this id. */
  "email.get": {
    kind: "email",
    args: z.strictObject({ id: MailId }),
    result: z.strictObject({
      mail: z
        .strictObject({
          id: z.string(),
          at: Timestamp,
          subject: z.string(),
          tag: z.string().nullable(),
          thread: z.string().nullable(),
          /** The state that asks for the most attention among the recipients'. */
          status: MailStatus,
          recipients: z.array(
            z.strictObject({
              /** One or the other: a person's address stays unknown to the app. */
              email: z.string().optional(),
              person: PersonId.optional(),
              status: MailStatus,
              at: Timestamp,
              /** What the recipient's server or the provider said. */
              reason: z.string().nullable(),
            }),
          ),
        })
        .nullable(),
    }),
  },
  /**
   * An address of its own for a subject of the app (a project, a client): what is written to it
   * reaches the trigger of the address `to`, with that `thread`. The same two give the same
   * address. `unavailable` on a host that receives no mail.
   */
  "email.address": {
    kind: "email",
    args: z.strictObject({ to: MailAddressName, thread: MailThread }),
    result: z.strictObject({ address: z.string() }),
  },
  /**
   * Leaves a notification in the inbox a person has in the Organization, across its apps, under
   * the Trust permission `notifications.in-app`. An unknown or disabled person is
   * `precondition_failed`, as for a mail.
   */
  "notification.send": {
    kind: "notification",
    args: z.strictObject({
      person: PersonId,
      title: z.string().min(1).max(200),
      body: z.string().max(1000).optional(),
      /** Where it opens: a path of this app (`/deals/dl_1`), never another address. */
      link: AppPath.optional(),
      /** Whose action it comes from, as the app says; left out: nobody's (a job). */
      by: PersonId.optional(),
      /** The message of the app it comes from (`deal.stale`): never a person's data. */
      tag: z
        .string()
        .regex(/^[a-z][a-z0-9_.-]{0,63}$/)
        .optional(),
      /** The mail with the same id leaves only if this one stays unread. */
      message: MessageId.optional(),
      /**
       * Shows it on the phones and computers its person added too, guarded by the Trust permission
       * `notifications.push`. It opens the same `link`, and waits a minute for the person to see
       * the notification in the app first.
       */
      push: z
        .strictObject({
          title: z.string().min(1).max(100),
          body: z.string().max(300).optional(),
          /** Takes the place of the one shown with the same tag (`deal-42`). */
          tag: z.string().min(1).max(64).optional(),
          /** Leaves at once, and may wake a sleeping phone. */
          urgent: z.boolean().optional(),
        })
        .optional(),
    }),
    result: z.strictObject({
      id: z.string(),
      /** `captured`: this host has no Organization (development), so nobody's inbox has it. */
      status: z.enum(["delivered", "captured"]),
    }),
  },
  /**
   * Posts in a chat tool (Slack, Teams), guarded by the Trust permission `chat.send`. The app
   * names a channel of its own (`sales`); an admin connects it to a real one, whose address the
   * app never sees. The message waits in the host's queue: nobody connected the channel, or the
   * tool refuses, and the admin sees it (`stackforge chat list`).
   */
  "chat.send": {
    kind: "chat",
    args: z
      .strictObject({
        channel: ChatChannel,
        title: z.string().min(1).max(150).optional(),
        /** Shown as it is written: neither Markdown nor a mention of someone. */
        text: z.string().min(1).max(3000).optional(),
        /** Short facts, in their order (`Late`, `12 days`). */
        fields: z
          .array(
            z.strictObject({
              name: z.string().min(1).max(60),
              value: z.string().min(1).max(200),
            }),
          )
          .max(10)
          .optional(),
        /** Where it opens: a path of this app, never another address. */
        link: z
          .strictObject({
            text: z.string().min(1).max(75),
            path: z
              .string()
              .max(1024)
              .regex(/^\/([^\s/\\][^\s\\]*)?$/),
          })
          .optional(),
        /** The message of the app it comes from (`deal.stale`): never a person's data. */
        tag: z
          .string()
          .regex(/^[a-z][a-z0-9_.-]{0,63}$/)
          .optional(),
        /** Drawn by the SDK: a second send with it posts nothing. */
        id: z
          .string()
          .regex(/^cht_[A-Za-z0-9_-]{1,64}$/)
          .optional(),
      })
      .refine((a) => a.title !== undefined || a.text !== undefined, {
        message: "give a title, a text or both",
      }),
    result: z.strictObject({
      id: z.string(),
      /** `captured`: this host posts nothing (development, tests), and kept it instead. */
      status: z.enum(["queued", "captured"]),
    }),
  },
  /**
   * Sends a text message, guarded by the Trust permission `sms.send`, through the Organization's
   * own account at a provider. `person`: the number they gave and proved, which the app never
   * sees. The message waits in the host's queue: when no account is connected, the country is
   * not open or the app sent all it may this month, it fails there, and `sms.get` says why.
   */
  "sms.send": {
    kind: "sms",
    args: z
      .strictObject({
        to: z.union([PhoneNumber, z.strictObject({ person: z.string().min(1).max(128) })]),
        /** Sent in parts of 160 characters, or 70 with one outside the GSM alphabet. */
        text: z.string().min(1).max(1000),
        /** The message of the app it comes from (`site.down`): never a person's data. */
        tag: z
          .string()
          .regex(/^[a-z][a-z0-9_.-]{0,63}$/)
          .optional(),
        /** Drawn by the SDK: a second send with it sends nothing. */
        id: SmsId.optional(),
        /** The text of an urgent message (`notify`): not sent if its notification was read. */
        message: MessageMail.optional(),
      })
      .refine((a) => a.message === undefined || typeof a.to === "object", {
        message: "the text of a message goes to a person",
      }),
    result: z.strictObject({
      id: z.string(),
      /** What the provider bills: a long text is several messages. */
      parts: z.int().min(1),
      /**
       * `held`: the person may still see the notification, ask again at `retry_at`. `skipped`:
       * they saw it, or gave no number. `captured`: this host sends nothing, and kept it instead.
       */
      status: z.enum(["queued", "captured", "held", "skipped"]),
      retry_at: Timestamp.optional(),
    }),
  },
  /** What became of a text message of this app, for 30 days: null when it knows none of this id. */
  "sms.get": {
    kind: "sms",
    args: z.strictObject({ id: SmsId }),
    result: z.strictObject({
      sms: z
        .strictObject({
          id: z.string(),
          tag: z.string().nullable(),
          at: Timestamp,
          /** `sent`: the provider took it; some never say more. */
          status: z.enum(["queued", "sent", "delivered", "failed"]),
          reason: z.string().nullable(),
        })
        .nullable(),
    }),
  },
  /**
   * Calls an address outside the Organization. No resource: the op is guarded by the Trust
   * permission `network.fetch`, whose `targets` name the hosts the app may reach
   * (`api.stripe.com`, `*.stripe.com`) and which an admin approved at install. https on its
   * usual port only, never an IP address nor a name of a private network; a development host
   * also reaches a declared `localhost`, over http and on any port. The host never follows a
   * redirect: it returns it, and each hop is a call of its own, checked again. Every call is
   * audited with the host name alone: the path and the query may hold personal data.
   */
  "http.fetch": {
    kind: "http",
    args: z
      .strictObject({
        url: z
          .string()
          .min(1)
          .max(8192)
          .refine(isCallAddress, { message: "an http(s) address, without credentials" }),
        method: HttpMethod.default("GET"),
        /** In order; the ones the connection sets (host, content-length...) are left out. */
        headers: CallHeaders,
        body: Base64.optional(),
      })
      .refine((a) => a.body === undefined || (a.method !== "GET" && a.method !== "HEAD"), {
        message: "a GET or a HEAD sends no body",
      }),
    result: CallAnswer,
  },
  /**
   * The directory of the Organization (P2-13, C10), read under the Trust permission
   * `directory.members.read`. Ids the directory does not know come back in `missing`.
   */
  "people.get": {
    kind: "people",
    args: z.strictObject({ ids: z.array(PersonId).min(1).max(limits.people_ids) }),
    result: z.strictObject({ people: z.array(PersonView), missing: z.array(PersonId) }),
  },
  /** People whose name starts with a word of `query` (any case), by name; an empty query lists. */
  "people.search": {
    kind: "people",
    args: z.strictObject({
      query: z.string().max(128).default(""),
      team: TeamId.optional(),
      limit: z.int().min(1).max(limits.people_search_limit).default(20),
    }),
    result: z.strictObject({ people: z.array(PersonView) }),
  },
  /**
   * Makes a guest of the app out of an address, and mails it the way in: a page of the public
   * address, where they sign in with a code. An address that is a guest already keeps its id and
   * gets the mail again, 5 times an hour at most (`rate_limited`).
   */
  "guests.invite": {
    kind: "guests",
    args: z.strictObject({
      email: EmailAddress,
      /** The page the mail leads to. */
      path: z
        .string()
        .max(2048)
        .regex(/^\/(?![/\\])[!-[\]-~]*$/)
        .default("/"),
    }),
    result: z.strictObject({ id: GuestId }),
  },
  /** A guest of the app; null when there is none, or they left. */
  "guests.get": {
    kind: "guests",
    args: z.strictObject({ id: GuestId }),
    result: z.strictObject({
      guest: GuestView.nullable(),
    }),
  },
  /** The guests of the app, in the order of their ids: those after `after`, `limit` at most. */
  "guests.list": {
    kind: "guests",
    args: z.strictObject({
      after: GuestId.optional(),
      /** Only those who did not come since. */
      seen_before: Timestamp.optional(),
      limit: z.int().min(1).max(100).default(50),
    }),
    result: z.strictObject({ guests: z.array(GuestView) }),
  },
  /** Signs a guest out everywhere and forgets them. Their rows are the app's to delete. */
  "guests.remove": {
    kind: "guests",
    args: z.strictObject({ id: GuestId }),
    result: z.strictObject({ removed: z.boolean() }),
  },
  /**
   * Makes an address that opens one page of the public address for whoever holds it, without an
   * account, until it expires or is ended. The secret is in its fragment, which no server gets by
   * opening it: the page gives it with its calls, and the app is told of `page` and `params`.
   */
  "guests.link": {
    kind: "guests",
    args: z.strictObject({
      /** The page as the app declares it (`/quotes/:id`), and its address with `params` in it. */
      page: LinkPath,
      path: LinkPath,
      params: z.record(z.string().min(1).max(64), z.string().min(1).max(256)),
      /** A year at most. */
      seconds: z.int().min(60).max(31_622_400),
    }),
    result: z.strictObject({ id: LinkId, url: z.string() }),
  },
  /** Ends a link: it opens nothing any more. */
  "guests.unlink": {
    kind: "guests",
    args: z.strictObject({ id: LinkId }),
    result: z.strictObject({ removed: z.boolean() }),
  },
  /**
   * Calls an operation another app publishes (Bridges v1). The resource is the name under which
   * the manifest consumes it (`bridges.consumes`); the op is guarded by the Trust permission
   * `bridges.consume` and needs the ticket of a person, since the provider runs the operation
   * with that person's own access. With the ticket of a job, the app calls by itself: both apps
   * must say so (`unattended`), under the Trust permission `bridges.unattended`, and the provider
   * runs the operation for the app, with the one access level it asks for. An app called this way
   * calls no other in turn. The server finds the provider in the Organization and checks
   * its major version and hash first: absent, `unavailable`; changed, `precondition_failed`.
   * A refusal of the provider itself (its access, its input, a rule of its domain) comes back
   * as `error`, with the provider's code. Input and output hold at most step_value_bytes of JSON.
   */
  "bridge.call": {
    kind: "bridge",
    args: z.strictObject({ input: z.json() }),
    result: z.strictObject({
      output: z.json().optional(),
      error: z
        .strictObject({
          /** The provider's error code (`NOT_FOUND`, `FORBIDDEN`, `INVALID_INPUT`...). */
          code: z.string().min(1).max(64),
          message: z.string().max(1000),
        })
        .optional(),
    }),
  },
  /**
   * Tells the other apps of an event the app publishes. The resource is its name in
   * `bridges.provides`. Each installed app that consumes it with the same contract gets a run of
   * its own, once for one `id`: calling again is safe. No permission: the app gives, and each app
   * that receives was granted `bridges.consume`. `data` holds at most queue_message_bytes.
   */
  "bridge.publish": {
    kind: "bridge",
    args: z.strictObject({
      id: z.string().min(1).max(128),
      at: Timestamp,
      data: z.json(),
    }),
    /** How many apps are told. */
    result: z.strictObject({ delivered: z.int().nonnegative() }),
  },
  /** The teams of the Organization, by id, under `directory.teams.read`. */
  "teams.list": {
    kind: "people",
    args: z.strictObject({}),
    result: z.strictObject({
      teams: z.array(z.strictObject({ id: TeamId, name: z.string(), members: z.int() })),
    }),
  },
  /**
   * What the person of the ticket chose in this app (a view, a filter): no permission, since
   * it belongs to the person, but a person's ticket. `null` until something is stored.
   */
  "person.preferences.get": {
    kind: "person",
    args: z.strictObject({}),
    result: z.strictObject({ value: z.json() }),
  },
  "person.preferences.put": {
    kind: "person",
    /** Replaces the whole value; `null` forgets it. At most preferences_bytes as JSON. */
    args: z.strictObject({ value: z.json() }),
    result: z.strictObject({}),
  },
  /**
   * A business event of the app worth keeping (who approved a discount), written in the audit log
   * with the Trust decisions: the host adds the time, the person of the ticket and the request,
   * and the chain keeps it from being rewritten. No resource, no permission: the event's name is
   * the audit event's `resource`. `details` is JSON text, kept as it is.
   */
  "audit.record": {
    kind: "audit",
    args: z.strictObject({
      event: z.string().min(1).max(100),
      details: z.string().max(8192).optional(),
    }),
    result: z.strictObject({}),
  },
  /**
   * Closes the values of Enclave fields: the host alone holds the key, and what it answers opens
   * nowhere else, not for another field, not for another app. No resource: `field` is one that the
   * manifest names in `data` with `mode: "write"`, under an agreement of the Organization. A value
   * is JSON text.
   */
  "enclave.seal": {
    kind: "enclave",
    args: z.strictObject({
      table: z.string().min(1).max(63),
      values: EnclaveValues,
    }),
    result: z.strictObject({ sealed: z.record(z.string(), z.string()) }),
  },
  /**
   * Opens Enclave fields of one row for the person of the ticket, who says why. The host reads the
   * row itself, and writes in the audit log who opened what, of which row and why, never the value.
   * After it, nothing that leaves the Organization is sent under the same ticket. `null`: the field
   * is empty; `values` is empty when there is no such row.
   */
  "enclave.open": {
    kind: "enclave",
    args: z.strictObject({
      table: z.string().min(1).max(63),
      id: z.string().min(1).max(200),
      fields: z.array(z.string().min(1).max(63)).min(1).max(20),
      why: z.string().min(1).max(500),
    }),
    result: z.strictObject({ values: z.record(z.string(), z.string().nullable()) }),
  },
  /**
   * Sends an event of the app to the addresses an admin gave for it (webhooks, in the format of
   * Standard Webhooks). Without `to`, answers which of them listen to it; with `to`, sends it to
   * that one: a refusal or no answer is `unavailable`, for the SDK to try again. The app learns
   * neither the address nor the secret it is signed with. No resource: the manifest marks the
   * events that may leave (`events.emits.<name>.webhook`), and any other is `permission_denied`.
   */
  "webhook.send": {
    kind: "webhook",
    args: z.strictObject({
      event: EventNameSchema,
      /** The same for every try and every address: who receives it twice can tell. */
      id: z.string().regex(/^msg_[A-Za-z0-9_-]{1,64}$/),
      at: Timestamp,
      payload: z.json(),
      to: z.string().min(1).max(64).optional(),
    }),
    result: z.strictObject({ to: z.array(z.string()) }),
  },
  /**
   * Counts one call against a limit the app declares (`rateLimit` of an action), or refuses it.
   * Never more than `max` calls are allowed in any `window_seconds`; a refused call is not
   * counted. `key` names the counter, chosen by the SDK: the action, and the person when the
   * limit is theirs. No permission, not audited. The host keeps the count, so that it holds for
   * every process of the app and survives a restart.
   */
  "rate.take": {
    kind: "rate",
    args: z.strictObject({
      key: z.string().min(1).max(512),
      max: z.int().positive(),
      window_seconds: z.int().positive().max(limits.rate_window_seconds),
    }),
    result: z.strictObject({
      allowed: z.boolean(),
      /** Calls left before the next refusal. */
      remaining: z.int().nonnegative(),
      /** Seconds before a call is allowed again; 0 when this one was. */
      retry_after: z.int().nonnegative(),
    }),
  },
  /**
   * What was given to the app's settings and flags for whoever the ticket stands for: their own
   * values, those of their teams, the first in the order an admin chose first, and those of
   * everyone. Which one counts, and whether its schema takes it, is the SDK's to say. A job or a
   * call without a person reads those of everyone. No resource, no permission, not audited.
   */
  "settings.read": {
    kind: "settings",
    args: z.strictObject({}),
    result: z.strictObject({ values: z.array(GivenSetting) }),
  },
  /**
   * What the app says of the run it is in: its log lines, spans, counters, and the error it did
   * not expect. The host adds them to the run of `ctx.request_id`, takes out the secrets it gave,
   * and drops what is past the limits rather than refuse: a log never breaks an app. No resource,
   * no permission, not audited.
   */
  "telemetry.write": {
    kind: "telemetry",
    args: TelemetryBatch,
    result: z.strictObject({ dropped: z.int().nonnegative() }),
  },
  /**
   * Asks a model for an answer, under `ai.tokens`. The host finds who serves the model, refuses a
   * call that would pass a budget, and pays with the Organization's own key, which no app sees.
   * Audited with the model, the tokens and the cost, never what was said. Over the streaming
   * binding (`stream/ai.generate`), `AiEvent`s come before the reply.
   */
  "ai.generate": { kind: "ai", args: AiGenerateArgs, result: AiGenerateResult },
  /** The models the app may ask for. */
  "ai.models": {
    kind: "ai",
    args: z.strictObject({}),
    result: z.strictObject({ models: z.array(AiModelInfo) }),
  },
  /*
   * Administration (P2-14): the ops of the system app Administration, each guarded by a system
   * permission (a Clearance granted by Forgeron to one app id) and called with the ticket of the
   * admin who acts: the server checks that person's own rights too, and audits the call.
   */
  /** Every person and pending invitation, under `system.members.manage`. */
  "admin.members.list": {
    kind: "admin",
    args: z.strictObject({}),
    result: z.strictObject({
      people: z.array(AdminPerson),
      invitations: z.array(AdminInvitation),
    }),
  },
  /** Invites an address into teams: the server mails the link, valid 7 days. */
  "admin.members.invite": {
    kind: "admin",
    args: z.strictObject({
      email: z.string().min(3).max(254),
      teams: z.array(TeamId).max(20).default([]),
    }),
    result: z.strictObject({ invitation: AdminInvitation }),
  },
  /** Turns a person off (their sessions end) or back on. */
  "admin.members.set_disabled": {
    kind: "admin",
    args: z.strictObject({ person: PersonId, disabled: z.boolean() }),
    result: z.strictObject({}),
  },
  /** Withdraws a waiting invitation: its link stops working. */
  "admin.members.cancel_invitation": {
    kind: "admin",
    args: z.strictObject({ invitation: z.string().min(1).max(64) }),
    result: z.strictObject({}),
  },
  /** Mails a new link, valid 7 days, in place of a waiting invitation's. */
  "admin.members.renew_invitation": {
    kind: "admin",
    args: z.strictObject({ invitation: z.string().min(1).max(64) }),
    result: z.strictObject({ invitation: AdminInvitation }),
  },
  /** Ends every session of a person, on every device: they sign in again. */
  "admin.members.sign_out": {
    kind: "admin",
    args: z.strictObject({ person: PersonId }),
    result: z.strictObject({}),
  },
  /** Every team with its people. */
  "admin.teams.list": {
    kind: "admin",
    args: z.strictObject({}),
    result: z.strictObject({
      teams: z.array(z.strictObject({ id: TeamId, name: z.string(), people: z.array(PersonId) })),
    }),
  },
  /** Creates a team, or renames it. */
  "admin.teams.put": {
    kind: "admin",
    args: z.strictObject({ id: TeamId, name: z.string().min(1).max(64) }),
    result: z.strictObject({}),
  },
  /** Deletes a team: its people stay, what it opened closes. Never a built-in one. */
  "admin.teams.delete": {
    kind: "admin",
    args: z.strictObject({ id: TeamId }),
    result: z.strictObject({}),
  },
  /** Puts a person in a team (`member: true`) or takes them out. */
  "admin.teams.set_member": {
    kind: "admin",
    args: z.strictObject({ team: TeamId, person: PersonId, member: z.boolean() }),
    result: z.strictObject({}),
  },
  /** The ways to sign in besides a passkey and a mailed code, under `system.members.manage`. */
  "admin.sign_in.get": { kind: "admin", args: z.strictObject({}), result: SignInSettings },
  /** Turns Sign in with Forgeron on or off. The accounts already linked are kept. */
  "admin.sign_in.set": {
    kind: "admin",
    args: z.strictObject({ forgeron: z.boolean() }),
    result: SignInSettings,
  },
  /** The assistants people connected to the Organization's MCP address, the latest first. */
  "admin.assistants.list": {
    kind: "admin",
    args: z.strictObject({}),
    result: z.strictObject({
      connections: z.array(
        z.strictObject({
          id: z.string(),
          person: PersonId,
          /** The name the assistant gave itself. */
          client: z.string(),
          created_at: Timestamp,
          last_used_at: Timestamp,
        }),
      ),
    }),
  },
  /** Ends one of them: it stops working at once, and its person can connect it again. */
  "admin.assistants.disconnect": {
    kind: "admin",
    args: z.strictObject({ connection: z.string().min(1).max(64) }),
    result: z.strictObject({}),
  },
  /** The apps of the Organization, their roles and who gets which, under `system.roles.manage`. */
  "admin.apps.list": {
    kind: "admin",
    args: z.strictObject({}),
    result: z.strictObject({
      apps: z.array(
        z.strictObject({
          id: AppId,
          /** The id its manifest declares (`forgeron.notes`), as the audit names it. */
          app_id: z.string(),
          name: z.string(),
          version: z.string(),
          /** The levels the app's code checks. */
          levels: z.array(z.string()),
          /** The roles the app declares: named sets of levels. */
          profiles: z.array(
            z.strictObject({
              name: z.string(),
              label: z.string(),
              levels: z.array(z.string()),
              default: z.boolean(),
            }),
          ),
          access: z.array(
            z.strictObject({
              subject: AccessSubject,
              grant: AccessGrant,
              /** When it ends by itself; absent when it does not. */
              until: Timestamp.optional(),
            }),
          ),
          /** Installed from sealed bundles: it has versions, and can wait for approval. */
          installed: z.boolean(),
          waiting: z.boolean(),
        }),
      ),
    }),
  },
  /** Gives a subject a role (or levels, or nothing) in an app, for good or `until` a time. */
  "admin.apps.set_access": {
    kind: "admin",
    args: z.strictObject({
      app: AppId,
      subject: AccessSubject,
      grant: AccessGrant,
      until: Timestamp.optional(),
    }),
    result: z.strictObject({}),
  },
  /** The versions of an installed app, and the one waiting with its permission diff. */
  "admin.apps.versions": {
    kind: "admin",
    args: z.strictObject({ app: AppId }),
    result: z.strictObject({
      live: AdminVersion.nullable(),
      kept: z.array(AdminVersion),
      waiting: z
        .strictObject({
          version: AdminVersion,
          /** What it asks for beyond the live version, in the installer's words. */
          added: z.array(z.string()),
          permissions: z.array(PermissionChange),
        })
        .nullable(),
      history: z.array(z.json()),
    }),
  },
  /** What the admins ask of every version that installs here (everything off by default). */
  "admin.trust.get": { kind: "admin", args: z.strictObject({}), result: TrustPolicy },
  /**
   * Turns "only Official and Partner apps" on or off, and, when given, "only apps built by
   * Forgeron Cloud" and isolation mode. Apps already installed keep running.
   */
  "admin.trust.set": {
    kind: "admin",
    args: z.strictObject({
      only_trusted: z.boolean(),
      official_builds_only: z.boolean().optional(),
      isolation: TrustPolicy.shape.isolation.optional(),
    }),
    result: TrustPolicy,
  },
  /**
   * Checks every installed version (live, kept, waiting) against Forgeron's latest revocation
   * list, read again first where the server can. `sequence` is 0 while it holds none.
   */
  "admin.trust.check": {
    kind: "admin",
    args: z.strictObject({}),
    result: z.strictObject({
      sequence: z.int().min(0),
      issued_at: Timestamp.nullable(),
      next_update: Timestamp.nullable(),
      /** The list is more than 30 days late: what was revoked since is not known (SF6010). */
      stale: z.boolean(),
      versions: z.array(
        z.strictObject({
          app: AppId,
          version: z.string(),
          digest: z.string(),
          state: z.enum(["live", "kept", "waiting"]),
          revoked: Revoked.nullable(),
        }),
      ),
    }),
  },
  /** Puts the waiting version live, as the admin of the ticket. */
  "admin.apps.approve": {
    kind: "admin",
    args: z.strictObject({ app: AppId }),
    result: z.strictObject({ version: z.string() }),
  },
  /** Drops the waiting version; the live one keeps serving. */
  "admin.apps.decline": {
    kind: "admin",
    args: z.strictObject({ app: AppId }),
    result: z.strictObject({}),
  },
  /** Goes back to a kept version: code only, or the data too (`before-migration`). */
  "admin.apps.rollback": {
    kind: "admin",
    args: z.strictObject({
      app: AppId,
      to: z.string().min(1),
      restore: z.enum(["code-only", "before-migration"]).default("code-only"),
    }),
    result: z.strictObject({ version: z.string() }),
  },
  /**
   * The Forgeron apps the Organization can install, what each asks for, and the requests of its
   * members. Any person may ask: an admin (`marketplace.write`) sees every request, anyone else
   * only their own.
   */
  "admin.marketplace.list": {
    kind: "admin",
    args: z.strictObject({}),
    result: z.strictObject({
      apps: z.array(
        z.strictObject({
          app_id: z.string(),
          name: z.string(),
          summary: z.string(),
          version: z.string(),
          /** Who published it: `forgeron` for the apps Forgeron seals itself. */
          publisher: z.string(),
          /** What it asks for, in the manifest's words. */
          permissions: z.array(
            z.strictObject({
              permission: z.string(),
              level: z.string().nullable(),
              why: z.string().nullable(),
            }),
          ),
          installed: z.boolean(),
          /** Whether the person of the ticket asked for it. */
          requested: z.boolean(),
          /** How many people asked for it (an admin sees the number, others 0 or 1). */
          requests: z.int().min(0),
        }),
      ),
      requests: z.array(
        z.strictObject({
          app_id: z.string(),
          person: PersonId,
          note: z.string(),
          requested_at: z.string(),
        }),
      ),
    }),
  },
  /** Installs a Forgeron app, as an admin (`marketplace.write`): its requests are answered. */
  "admin.marketplace.install": {
    kind: "admin",
    args: z.strictObject({ app_id: z.string().min(1) }),
    result: z.strictObject({ version: z.string() }),
  },
  /** Asks the admins for an app, as any person of the Organization. */
  "admin.marketplace.request": {
    kind: "admin",
    args: z.strictObject({ app_id: z.string().min(1), note: z.string().max(280).default("") }),
    result: z.strictObject({}),
  },
  /** Drops the requests for an app, as an admin (`marketplace.write`). */
  "admin.marketplace.dismiss": {
    kind: "admin",
    args: z.strictObject({ app_id: z.string().min(1) }),
    result: z.strictObject({}),
  },
  /**
   * The secrets an app declares (`resources.secrets`) and whether each has a value, under
   * `system.apps.manage`. A value is never shown again once set: the Vault writes, it does not read
   * back.
   */
  "admin.secrets.list": {
    kind: "admin",
    args: z.strictObject({ app: AppId }),
    result: z.strictObject({
      secrets: z.array(
        z.strictObject({
          name: SecretName,
          why: z.string(),
          set: z.boolean(),
          updated_at: Timestamp.nullable(),
          updated_by: PersonId.nullable(),
        }),
      ),
    }),
  },
  /** Gives a declared secret of the app its value, or replaces it. Kept sealed, audited. */
  "admin.secrets.set": {
    kind: "admin",
    args: z.strictObject({
      app: AppId,
      name: SecretName,
      value: z.string().min(1).max(limits.secret_bytes),
    }),
    result: z.strictObject({ updated_at: Timestamp }),
  },
  /** Removes the value of a secret of the app: `secret.get` answers `unavailable` again. */
  "admin.secrets.delete": {
    kind: "admin",
    args: z.strictObject({ app: AppId, name: SecretName }),
    result: z.strictObject({ deleted: z.boolean() }),
  },
  /**
   * The settings and flags of an app, with what was given to each: the teams in the order that
   * counts. A value kept under the name it had before is shown under the one it has now.
   */
  "admin.settings.list": {
    kind: "admin",
    args: z.strictObject({ app: AppId }),
    result: z.strictObject({
      settings: z.array(
        z.strictObject({
          name: SettingName,
          label: z.string(),
          description: z.string().nullable(),
          scope: z.enum(["instance", "team", "person"]),
          /** It has no default: reading it fails until it has a value. */
          required: z.boolean(),
          /** The JSON Schema of its values, with the default of the code. */
          schema: z.json(),
          values: z.array(SetValue),
        }),
      ),
      flags: z.array(
        z.strictObject({
          name: SettingName,
          description: z.string(),
          default: z.boolean(),
          until: z.string().nullable(),
          values: z.array(SetValue),
        }),
      ),
    }),
  },
  /**
   * Gives a setting or a flag its value for everyone, a team or a person, in place of the one
   * before. A flag turned off for good is `false`, for everyone, `locked`.
   */
  "admin.settings.set": {
    kind: "admin",
    args: z.strictObject({ app: AppId, ...GivenSetting.shape }),
    result: z.strictObject({}),
  },
  /** Takes a value away: the next one that counts does, or the default of the code. */
  "admin.settings.delete": {
    kind: "admin",
    args: z.strictObject({ app: AppId, name: SettingName, to: SettingSubject }),
    result: z.strictObject({ deleted: z.boolean() }),
  },
  /** Says which team counts first for somebody who is in several. */
  "admin.settings.order": {
    kind: "admin",
    args: z.strictObject({
      app: AppId,
      name: SettingName,
      teams: z.array(z.string().max(120)).max(200),
    }),
    result: z.strictObject({}),
  },
  /**
   * The connectors an app declares, and where each leads. What proves who calls is never shown
   * again once set: only its kind.
   */
  "admin.connectors.list": {
    kind: "admin",
    args: z.strictObject({ app: AppId }),
    result: z.strictObject({
      connectors: z.array(
        z.strictObject({
          name: ResourceName,
          type: z.string(),
          why: z.string(),
          connected: z.boolean(),
          url: z.string().nullable(),
          auth: z.enum(connectionAuthKinds).nullable(),
          mode: z.enum(["application", "delegated"]),
          /** For a database: whether the app may change what is in it. */
          write: z.boolean(),
          /** The account an admin connected for the whole app, when its service tells it. */
          account: z.string().nullable(),
          updated_at: Timestamp.nullable(),
          updated_by: PersonId.nullable(),
        }),
      ),
    }),
  },
  /** Says where a connector of the app leads, and how to prove who calls. Kept sealed, audited. */
  "admin.connectors.set": {
    kind: "admin",
    args: z.strictObject({
      app: AppId,
      name: ResourceName,
      url: Connection.shape.url,
      auth: Connection.shape.auth,
    }),
    result: z.strictObject({ updated_at: Timestamp }),
  },
  /**
   * Starts connecting an account for the whole app (`application`): the admin opens `url`, says
   * yes at the service, and comes back to the Organization's own address.
   */
  "admin.connectors.connect": {
    kind: "admin",
    args: z.strictObject({ app: AppId, name: ResourceName }),
    result: z.strictObject({ url: z.string() }),
  },
  /** Forgets all of it, the account too: `connector.fetch` answers `not_connected` again. */
  "admin.connectors.delete": {
    kind: "admin",
    args: z.strictObject({ app: AppId, name: ResourceName }),
    result: z.strictObject({ deleted: z.boolean() }),
  },
  /**
   * The clients registered at Google and Microsoft, for every app of the Organization.
   * `callback_url` is the address to register there.
   */
  "admin.oauth.list": {
    kind: "admin",
    args: z.strictObject({}),
    result: z.strictObject({
      callback_url: z.string(),
      clients: z.array(
        z.strictObject({
          provider: z.enum(oauthProviders),
          client_id: z.string(),
          tenant: z.string().nullable(),
          updated_at: Timestamp,
          updated_by: PersonId,
        }),
      ),
    }),
  },
  /** Gives a client. The accounts connected with another one are to connect again. */
  "admin.oauth.set": {
    kind: "admin",
    args: z.strictObject({ provider: z.enum(oauthProviders), ...OAuthClient.shape }),
    result: z.strictObject({ updated_at: Timestamp }),
  },
  "admin.oauth.delete": {
    kind: "admin",
    args: z.strictObject({ provider: z.enum(oauthProviders) }),
    result: z.strictObject({ deleted: z.boolean() }),
  },
  /**
   * The agents that open the Organization's own network to the connectors (`agent://<name>/...`):
   * a program that runs there and calls `url`. `connected`: how many of it are there now.
   */
  "admin.agents.list": {
    kind: "admin",
    args: z.strictObject({}),
    result: z.strictObject({
      url: z.string(),
      agents: z.array(
        z.strictObject({
          name: AgentName,
          connected: z.int().nonnegative(),
          created_at: Timestamp,
          created_by: PersonId,
        }),
      ),
    }),
  },
  /** Names an agent and gives its token, once. For a name in use, the token before is over. */
  "admin.agents.create": {
    kind: "admin",
    args: z.strictObject({ name: AgentName }),
    result: z.strictObject({ url: z.string(), token: z.string() }),
  },
  "admin.agents.delete": {
    kind: "admin",
    args: z.strictObject({ name: AgentName }),
    result: z.strictObject({ deleted: z.boolean() }),
  },
  /**
   * The audit log of every app, newest first, under `system.audit.read`. `before` pages: the
   * `at` of the last event of the previous page.
   */
  "admin.audit.search": {
    kind: "admin",
    args: z.strictObject({
      app: AppId.optional(),
      person: PersonId.optional(),
      decision: z.enum(["allow", "deny"]).optional(),
      before: Timestamp.optional(),
      limit: z.int().min(1).max(AUDIT_SEARCH_LIMIT).default(100),
    }),
    result: z.strictObject({ events: z.array(z.json()), more: z.boolean() }),
  },
  /** The runs of an app with their log lines, newest first, under `system.logs.read`. */
  "admin.logs.search": {
    kind: "admin",
    args: z.strictObject({ app: AppId, ...RunFilter.shape }),
    result: RunPage,
  },
  /** One run in full: its calls to the host and its spans; null once it is no longer kept. */
  "admin.logs.run": {
    kind: "admin",
    args: z.strictObject({ app: AppId, run: z.string().min(1).max(256) }),
    result: z.strictObject({ detail: RunDetail.nullable() }),
  },
  /** How much an app runs, how fast, how often it fails, by minute or by hour. */
  "admin.metrics.get": {
    kind: "admin",
    args: z.strictObject({ app: AppId, ...MetricsFilter.shape }),
    result: MetricsView,
  },
  /** The errors of an app, the same ones grouped, the latest first. */
  "admin.errors.list": {
    kind: "admin",
    args: z.strictObject({ app: AppId }),
    result: z.strictObject({ errors: z.array(ErrorGroup) }),
  },
  /** Who serves the Organization's models and what may be spent, never a key. */
  "admin.ai.get": { kind: "admin", args: z.strictObject({}), result: AiSettings },
  /** Changes the fields given and leaves the others. Keys are kept sealed, never shown again. */
  "admin.ai.set": { kind: "admin", args: AiSettingsPatch, result: AiSettings },
  /** What a month cost, by app, person and model; the current month by default. */
  "admin.ai.usage": {
    kind: "admin",
    args: z.strictObject({ month: AiMonth.optional() }),
    result: AiUsageReport,
  },
  /** What an app may use here and what it used, quota by quota, under `system.logs.read`. */
  "admin.quotas.get": {
    kind: "admin",
    args: z.strictObject({ app: AppId }),
    result: z.strictObject({ quotas: z.array(QuotaView) }),
  },
  /**
   * Limits one app further, up to the platform's ceiling; `limit: null` goes back to it. Under
   * `system.apps.manage`. Refused for the apps an admin acts with: they are never limited.
   */
  "admin.quotas.set": {
    kind: "admin",
    args: z.strictObject({
      app: AppId,
      name: QuotaName,
      limit: z.int().nonnegative().nullable(),
    }),
    result: QuotaView,
  },
  /** The sites that may show the `embed` pages of an app in a frame, under `system.logs.read`. */
  "admin.embeds.get": {
    kind: "admin",
    args: z.strictObject({ app: AppId }),
    result: EmbedSites,
  },
  /** Replaces that list; empty, no other site shows them. Under `system.apps.manage`. */
  "admin.embeds.set": {
    kind: "admin",
    args: z.strictObject({ app: AppId, ...EmbedSites.shape }),
    result: EmbedSites,
  },
  /**
   * The addresses the apps no longer write to, latest first: the ones that do not exist
   * (`bounced`) and the people who reported a mail as spam (`complained`). Writing to them again
   * costs every app of the Organization its reputation. Under `system.logs.read`.
   */
  "admin.mail.blocked": {
    kind: "admin",
    args: z.strictObject({
      /** Only the addresses that hold this text. */
      search: z.string().min(1).max(254).optional(),
      limit: z.int().min(1).max(500).optional(),
    }),
    result: z.strictObject({
      addresses: z.array(
        z.strictObject({
          email: z.string(),
          why: z.enum(["bounced", "complained"]),
          /** What the recipient's server or the provider said. */
          reason: z.string().nullable(),
          /** The app whose mail came back. */
          app: z.string(),
          at: Timestamp,
        }),
      ),
      more: z.boolean(),
    }),
  },
  /** Lets the apps write to an address again. Under `system.apps.manage`. */
  "admin.mail.unblock": {
    kind: "admin",
    args: z.strictObject({ email: z.string().min(3).max(254) }),
    result: z.strictObject({ unblocked: z.boolean() }),
  },
} as const;

/** The ops guarded by a Trust permission instead of a declared resource, and that permission. */
export const permissionOps = {
  "email.send": "email.send",
  "email.get": "email.send",
  "email.address": "email.receive",
  "notification.send": "notifications.in-app",
  "chat.send": "chat.send",
  "sms.send": "sms.send",
  "sms.get": "sms.send",
  "http.fetch": "network.fetch",
  "people.get": "directory.members.read",
  "people.search": "directory.members.read",
  "teams.list": "directory.teams.read",
  "guests.invite": "guests.sign-in",
  "guests.get": "guests.sign-in",
  "guests.list": "guests.sign-in",
  "guests.remove": "guests.sign-in",
  "guests.link": "guests.sign-in",
  "guests.unlink": "guests.sign-in",
  "ai.generate": "ai.tokens",
  "ai.models": "ai.tokens",
  "admin.members.list": "system.members.manage",
  "admin.members.invite": "system.members.manage",
  "admin.members.set_disabled": "system.members.manage",
  "admin.members.cancel_invitation": "system.members.manage",
  "admin.members.renew_invitation": "system.members.manage",
  "admin.members.sign_out": "system.members.manage",
  "admin.sign_in.get": "system.members.manage",
  "admin.sign_in.set": "system.members.manage",
  "admin.assistants.list": "system.members.manage",
  "admin.assistants.disconnect": "system.members.manage",
  "admin.teams.list": "system.members.manage",
  "admin.teams.put": "system.members.manage",
  "admin.teams.delete": "system.members.manage",
  "admin.teams.set_member": "system.members.manage",
  "admin.apps.list": "system.roles.manage",
  "admin.apps.set_access": "system.roles.manage",
  "admin.apps.versions": "system.apps.manage",
  "admin.trust.get": "system.apps.manage",
  "admin.trust.set": "system.apps.manage",
  "admin.apps.approve": "system.apps.manage",
  "admin.apps.decline": "system.apps.manage",
  "admin.apps.rollback": "system.apps.manage",
  "admin.marketplace.list": "system.apps.manage",
  "admin.marketplace.install": "system.apps.manage",
  "admin.marketplace.request": "system.apps.manage",
  "admin.marketplace.dismiss": "system.apps.manage",
  "admin.secrets.list": "system.apps.manage",
  "admin.secrets.set": "system.apps.manage",
  "admin.secrets.delete": "system.apps.manage",
  "admin.settings.list": "system.apps.manage",
  "admin.settings.set": "system.apps.manage",
  "admin.settings.delete": "system.apps.manage",
  "admin.settings.order": "system.apps.manage",
  "admin.connectors.list": "system.apps.manage",
  "admin.connectors.set": "system.apps.manage",
  "admin.connectors.connect": "system.apps.manage",
  "admin.connectors.delete": "system.apps.manage",
  "admin.oauth.list": "system.apps.manage",
  "admin.oauth.set": "system.apps.manage",
  "admin.oauth.delete": "system.apps.manage",
  "admin.agents.list": "system.apps.manage",
  "admin.agents.create": "system.apps.manage",
  "admin.agents.delete": "system.apps.manage",
  "admin.audit.search": "system.audit.read",
  "admin.logs.search": "system.logs.read",
  "admin.logs.run": "system.logs.read",
  "admin.metrics.get": "system.logs.read",
  "admin.errors.list": "system.logs.read",
  "admin.ai.get": "system.usage.manage",
  "admin.ai.set": "system.usage.manage",
  "admin.ai.usage": "system.usage.manage",
  "admin.quotas.get": "system.logs.read",
  "admin.quotas.set": "system.apps.manage",
  "admin.embeds.get": "system.logs.read",
  "admin.embeds.set": "system.apps.manage",
  "admin.mail.blocked": "system.logs.read",
  "admin.mail.unblock": "system.apps.manage",
} as const satisfies Partial<Record<keyof typeof operations, string>>;

/** The ops of the person of the ticket: no resource, no permission, a person's ticket. */
export const personOps = ["person.preferences.get", "person.preferences.put"] as const;

export type OpName = keyof typeof operations;
export const OpName = z.enum(Object.keys(operations) as [OpName, ...OpName[]]);
export type OpArgs<O extends OpName> = z.input<(typeof operations)[O]["args"]>;
export type OpResult<O extends OpName> = z.infer<(typeof operations)[O]["result"]>;

/** The resource field of a call: a declared name, a secret name for `secret.get`, null for an op without resource. */
export const resourceSchemaFor = (op: OpName) =>
  op === "host.hello" ||
  op === "audit.record" ||
  op === "enclave.seal" ||
  op === "enclave.open" ||
  op === "rate.take" ||
  op === "webhook.send" ||
  op === "settings.read" ||
  op === "telemetry.write" ||
  op in permissionOps ||
  (personOps as readonly string[]).includes(op)
    ? z.null()
    : op === "secret.get"
      ? SecretName
      : ResourceName;

/**
 * Every op's arguments and result in one schema: what the JSON Schema export and the generated
 * Rust types read, since a call's `args` is checked against its op at run time.
 */
export const HostOps = z.strictObject(
  Object.fromEntries(
    Object.entries(operations).map(([op, { args, result }]) => [
      op,
      z.strictObject({ args, result }),
    ]),
  ),
);
