/**
 * host-api/1 (C4) in TypeScript: the order of the Trust checks, the audit, and every op, on a
 * SQLite driver. The in-memory host of tests (HostFake) and the App Host of Forgeron Cloud run
 * this same code; the Rust host of the Local Runtime answers the same, which the conformance
 * suite checks.
 */
import {
  BRIDGE_HOPS,
  HostCall,
  SEND_RUN,
  hostError,
  limits,
  operations,
  permissionOps,
  personOps,
  type AuditEvent,
  type Connection,
  type GivenSetting,
  type HostReply,
  type OpName,
  type OpResult,
  type RecordingHeader,
  type OpArgs,
} from "@stackforge/contracts/host-api";
import type { ConsumedBridge, MailTrigger } from "@stackforge/contracts/manifest";
import type { Json } from "@stackforge/contracts/realtime";
import type { z } from "zod";

import type { AiService, Listener } from "./ai/index.ts";
import type { OutgoingChat } from "./chat.ts";
import { smsParts, type OutgoingSms, type SmsState } from "./sms.ts";
import { byteLength, fromBase64, toBase64 } from "./bytes.ts";
import { canonicalJson } from "./canonical.ts";
import type { AppDatabase } from "./database.ts";
import { sha256 } from "./digest.ts";
import { checkFile, fileOp, putFile } from "./file-ops.ts";
import { Failure } from "./failure.ts";
import { typeOfName, type FileLimits, type FileStore } from "./files.ts";
import type { DocumentAsk, DocumentFiles, DocumentRefusal } from "./documents/engine.ts";
import type { Picture, PictureAsk, PictureRefusal } from "./images/engine.ts";
import type { Guests } from "./guests.ts";
import {
  AUTO_ANSWERS_A_DAY,
  MAILS_RECEIVED_A_DAY,
  fileNameOf,
  isAutomatic,
  receivedAddresses,
  receivedId,
  receivedMail,
  receivedTrigger,
  refusalOf,
  type IncomingMail,
  type MailAnswer,
  type Mailbox,
} from "./mail-in.ts";
import { stateFiles } from "./state-files.ts";
import { CONNECT_PATH } from "./accounts.ts";
import { agentAddress, type AgentCall } from "./agents.ts";
import type { DatabaseAddress, DatabaseQuery, SqlAnswer } from "./sql/index.ts";
import {
  connectionAddress,
  connectionBase,
  databaseAddress,
  hiddenOf,
  refusedDatabase,
  withProof,
} from "./connectors.ts";
import {
  outgoingHeaders,
  refusedAddress,
  refusedHost,
  type HttpHeader,
  type Outside,
} from "./http.ts";
import { Enclave, type EnclaveSource, leaves, Opened, sealedIn } from "./enclave.ts";
import { webhookRequest, type WebhookTargets } from "./webhooks-out.ts";
import type { Quotas } from "./quotas.ts";
import type { HostState } from "./state.ts";
import type { Telemetry } from "./telemetry.ts";
import { givenTo } from "./settings.ts";
import { Uploads, type NewUpload, type UploadState } from "./uploads.ts";
import type { Member, Start, Work } from "./work.ts";

export type Resource = RecordingHeader["resources"][number];
export type Actor = AuditEvent["actor"];
/** Who a ticket is for, and how many apps led each other to the work it is for. */
export type Ticketed = Actor & { hops?: number };
export type Integrity = RecordingHeader["integrity"];
type Call = z.infer<typeof HostCall>;
type EnclaveUse = Pick<RecordingHeader["enclave"][number], "domain" | "mode" | "fields">;

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** A person the directory lists, disabled ones too (the recording header's shape). */
export type ListedPerson = RecordingHeader["people"][string];

/** The organization's directory, as the host reads it. */
export interface DirectorySource {
  people: Record<string, ListedPerson>;
  teams: Record<string, { name: string }>;
}

/** A mail the host accepted, addresses resolved. */
export interface OutgoingMail {
  message_id: string;
  at: string;
  from: Mailbox;
  to: Mailbox[];
  cc: Mailbox[];
  bcc: Mailbox[];
  reply_to: Mailbox | null;
  subject: string;
  text: string | null;
  html: string | null;
  attachments: {
    filename: string;
    content_type: string;
    content: Uint8Array;
    inline_id: string | null;
  }[];
  tag: string | null;
  /** What makes it part of a conversation, and tells a robot's mail: checked by the host. */
  headers: Record<string, string>;
  request_id: string | null;
  actor: Actor;
}

/** A notification of the app for a person of the Organization (`notification.send`). */
export interface OutgoingNotification {
  person: string;
  title: string;
  body: string | null;
  /** A path of the app, or an address of the Organization for what the host itself sends. */
  link: string | null;
  /** Whose action it comes from, as the app says. */
  by: string | null;
  tag: string | null;
  /** The message it tells (`msg_…`): its mail leaves only if this stays unread. */
  message: string | null;
  /** What the devices of the person show, when the app asked for it. */
  push?: OutgoingPush;
}

export interface OutgoingPush {
  title: string;
  body: string | null;
  tag: string | null;
  urgent: boolean;
}

/** When the mail of a message leaves: once the notification stayed unread, at once, or never. */
export const MAIL_CHOICES = ["wait", "now", "never"] as const;
export type MailChoice = (typeof MAIL_CHOICES)[number];

/** How long a person has to see a notification before its mail leaves. */
const MAIL_WAIT_MS = 5 * 60_000;
/** How long before the text message of an urgent one leaves. */
const SMS_WAIT_MS = 15 * 60_000;

/** What the Organization says of the mail of a message for one person. */
export interface MessageNotice {
  mail: MailChoice;
  /** They saw the notification that went with it. */
  read: boolean;
}

/** What the installation says of the app: fixed for the life of a host. */
export interface HostSetup {
  app: { id: string; version: string };
  hostVersion: string;
  resources: Resource[];
  /** Signed agreements of the organization, by data domain. */
  agreements: string[];
  /** Its Enclave fields, by data domain (`data` of the manifest). */
  enclave?: readonly EnclaveUse[];
  /** Trust permissions granted to the app (`email.send`). */
  grants: string[];
  integrity: Integrity;
  /** The files the app may keep (`resources.blob` of the manifest): absent, no limit. */
  files?: FileLimits;
  /** The manifest's `bridges.consumes`: the operations of other apps it may call. */
  bridges?: Record<string, ConsumedBridge>;
  /** The names of the events it tells other apps of (`bridges.provides`). */
  publishes?: string[];
  /** The hosts `network.fetch` names (`targets`), approved at install: what `http.fetch` reaches. */
  network?: string[];
  /** The events that may leave as webhooks (`events.emits` of the manifest, marked `webhook`). */
  leaving?: readonly string[];
  /** The computes the app may ask for (`resources.computes`); absent, this host runs none. */
  computes?: readonly string[];
  /** The triggers of its mails (`mail` of the manifest): the addresses it receives at. */
  mail?: Readonly<Record<string, MailTrigger>>;
}

/** One call of another app's operation, once the host passed its Trust checks. */
export interface BridgeCall {
  /** The calling app. */
  from: string;
  /** The name it consumes the operation under. */
  name: string;
  consumed: ConsumedBridge;
  input: unknown;
  /** The person of the ticket: the provider runs with their access. Null: the app, by itself. */
  person: string | null;
  /** How many times one app led another to work before this call. */
  hops: number;
  request_id: string | null;
}

/** An event the app tells the others of. */
export interface BridgeEvent {
  /** The app that publishes it. */
  from: string;
  /** Its name in `bridges.provides`. */
  name: string;
  /** One run in each app that consumes it, however often the same id comes. */
  id: string;
  at: string;
  data: Json;
  hops: number;
}

/** What the provider answered: its output, or its own refusal. */
export type BridgeAnswer = { output: unknown } | { error: { code: string; message: string } };

/** Where the audit goes: the host only appends, chained by hash. */
export interface AuditLog {
  lastHash(): string | null;
  nextSeq(): number;
  append(event: AuditEvent): void;
}

/** A database resource: the in-memory host runs it here, a cloud host in its own object. */
export interface DatabaseAccess {
  query(name: string, args: unknown): unknown;
  /**
   * `by`: the person of the ticket, who starts the runs of the batch. `hops`: how many apps led
   * each other to this batch, which the host keeps with those runs.
   */
  batch(name: string, args: unknown, by: string | null, hops: number): unknown;
  search(name: string, args: unknown): unknown;
  /** The run of a name, by its id or its key (`database.run`). */
  run(name: string, args: unknown): unknown;
  /** The approvals that wait for a person (`approval.list`), and their answer. */
  approvals(name: string, by: Member): unknown;
  /** Those of `among` who may answer an approval, by id. */
  asked(
    name: string,
    approval: { run: string; step: string; among: Member[] },
  ): string[] | Promise<string[]>;
  /** `signature`: what the person signed, or whether a yes needs none here. */
  answer(name: string, args: unknown, by: Member, signature: string | boolean): unknown;
}

/** What an address from `blob.url` lets its holder do, for the host to sign. */
export interface FileUrlGrant {
  resource: string;
  key: string;
  /** `UPLOAD`: the parts of one upload. */
  method: "GET" | "PUT" | "UPLOAD";
  /** Until when it works, as the host's clock writes it. */
  expiresAt: string;
  /** For a PUT: the media type the upload must declare, when the app asked for one. */
  contentType?: string;
  /** For a GET: the name the file is saved under, when the app gave one. */
  filename?: string;
  /** For an UPLOAD: its id. */
  upload?: string;
}

export interface HostDeps {
  state: HostState;
  /** What the app may use here, and what it used. */
  quotas: Quotas;
  /** Where the runs, their logs and the counters are kept. */
  telemetry: Telemetry;
  /**
   * Signs an address for a file (`blob.url`): the platform that serves it checks the signature,
   * the expiry and the app's declared limits. Absent, the host hands out no address.
   */
  fileUrl?(grant: FileUrlGrant): string | Promise<string>;
  /**
   * Makes a picture smaller (`blob.resize`), given how to read the file. Absent: this host works
   * on none.
   */
  picture?(
    file: { resource: string; key: string; size: number; read(): Promise<Uint8Array> },
    ask: PictureAsk,
  ): Promise<Picture | PictureRefusal>;
  /** Writes a PDF (`blob.pdf`). Absent: this host writes none. */
  document?(ask: DocumentAsk, files: DocumentFiles): Promise<Uint8Array | DocumentRefusal>;
  /** Where the files (`blob.*`) are kept; absent, `state` keeps them in its SQLite. */
  files?: FileStore;
  databases: DatabaseAccess;
  /** Who keeps its Enclave fields; absent, nobody does. */
  enclave?: EnclaveSource;
  audit: AuditLog;
  now(): string;
  nextId(prefix: string): string;
  /** Who a ticket stands for, or undefined when the host does not know it (or its MAC fails). */
  actor(ticket: string): Ticketed | undefined | Promise<Ticketed | undefined>;
  /**
   * A secret's value from the Vault: the app's, or `person`'s own for a secret of scope `person`.
   * Undefined when it has none yet.
   */
  secret(name: string, person?: string): string | undefined | Promise<string | undefined>;
  /**
   * Where a connector leads and with what proof; undefined, it is not connected. `person`: whose
   * account, for a connector each person connects. `stale`: the token the service just refused.
   */
  connection?(
    name: string,
    person: string | null,
    stale?: string,
  ): Connection | undefined | Promise<Connection | undefined>;
  /**
   * Everything given to the settings and flags of the app, the teams of each in the order an
   * admin chose. Absent: nothing was, and the app reads its own defaults.
   */
  settings?(): readonly GivenSetting[];
  /** Runs a statement on a database outside. Absent: no database is reachable from this host. */
  database?(query: DatabaseQuery): Promise<SqlAnswer>;
  /** Has an agent of the Organization make a call from its network. Absent: there is none. */
  agents?(agent: string, call: AgentCall): Promise<object>;
  /**
   * The address of a person the directory does not list (testApp gives every person one).
   * Listed people come from `directory`.
   */
  person(id: string): Mailbox | undefined;
  /** The directory: people and teams of the organization. Absent: no one is listed. */
  directory?(): DirectorySource;
  /** The address the app sends from: the host chooses it, the app only names itself. */
  sender(appId: string, fromName: string | undefined): Mailbox;
  /**
   * The whole address of a box of the app (`support`, `r-…`), what is written to it reaching
   * `Host.receiveMail`. Absent: this host receives no mail.
   */
  mailbox?(box: string): string;
  /** Whether this host sends mail on (`queued`) or keeps it (`captured`, development). */
  mailStatus: "queued" | "captured";
  /** Takes a mail the host accepted; throws a `Failure` to refuse it (`rate_limited`). */
  mail(message: OutgoingMail): void;
  /**
   * Leaves a notification in a person's inbox, for an active person of the directory; returns
   * its id. Absent: the host has no Organization, and keeps nothing.
   */
  notify?(notification: OutgoingNotification): string | Promise<string>;
  /** The page where a person signs their yes to an approval, outside of the app. */
  signAt?(run: string, step: string): string | null;
  /**
   * What the person and the admin chose for the mail of a message named `tag`, and whether the
   * person saw its notification. Absent: every such mail leaves at once.
   */
  notice?(
    person: string,
    message: { id: string; tag: string | null },
  ): MessageNotice | Promise<MessageNotice>;
  /**
   * Keeps a message until the chat tool takes it, once for each id; throws a `Failure` to refuse
   * it. `captured`: this host posts nothing.
   */
  chat?(message: OutgoingChat): "queued" | "captured";
  /** The number a person gave and proved; null when they gave none. */
  phone?(person: string): string | null | Promise<string | null>;
  /**
   * Keeps a text message until the provider takes it, once for each id; throws a `Failure` to
   * refuse it. `captured`: this host sends nothing.
   */
  sms?(message: OutgoingSms): "queued" | "captured";
  /** What became of a text message; null when none is known by this id. */
  smsState?(id: string): SmsState | null;
  /**
   * The server side of the Administration ops (`admin.*`, P2-14), as the person `by`: it checks
   * that person's own rights and acts. Throws a `Failure` to refuse. Absent: unavailable.
   */
  admin?(op: string, args: unknown, by: string): unknown;
  /**
   * Runs a bridge call in the provider: finds it in the Organization, checks its
   * major version and hash (`resolveBridge`), runs the operation as the person. Throws a
   * `Failure` (`unavailable`, `precondition_failed`) when the provider cannot be reached as
   * built. Absent: no other app is reachable from this host.
   */
  bridge?(call: BridgeCall): Promise<BridgeAnswer> | BridgeAnswer;
  /**
   * Starts a run in each installed app that consumes the event with the same contract: how many.
   * Absent: this host has no other app.
   */
  publish?(event: BridgeEvent): Promise<number> | number;
  /**
   * Hands the app's message to whoever joined the channel (realtime.publish): how many
   * connections it reached. Absent: nobody is connected to this host.
   */
  realtime?(channel: string, key: string | undefined, event: string, data: Json): number;
  /** The guests of the app, and the mail that invites one. Absent: it takes none. */
  guests?: {
    known: Guests;
    /** Mails `to` the way to the page `path` of the public address. */
    mail(to: string, path: string): void | Promise<void>;
    /** The public address of the app, with no `/` at its end. */
    origin(): string;
  };
  /** Serves the models of the Organization (`ai.*`). Absent: it has not set up AI. */
  ai?: AiService | undefined;
  /** Makes an app's call outside (`http.fetch`), once checked. Absent: nothing is reachable. */
  outside?: Outside;
  /** Where the webhooks of the app go (`webhook.send`). Absent: nobody listens. */
  webhooks?: WebhookTargets;
  /** The platform's own domains, which no app reaches through `http.fetch`. */
  ownDomains?: readonly string[];
  /** Whether an app of this platform answers at a name outside `ownDomains`: refused as they are. */
  servedHere?(host: string): Promise<boolean>;
  /**
   * Runs the work of a call that passed every check, or something in its place: how a test makes
   * a call fail as it would in production. A host that serves people never sets it.
   */
  around?(call: CheckedCall, run: () => unknown): unknown;
}

/** A call that passed the checks of the host. */
export interface CheckedCall {
  op: OpName;
  /** The resource it is about; for `http.fetch`, the host name it calls. */
  target: string | null;
  request_id: string | null;
}

/** A database executor on one database of this host, sync on SQLite in memory. */
export function localDatabases(
  databases: Map<string, AppDatabase>,
  now: () => string,
): DatabaseAccess {
  const get = (name: string) => {
    const db = databases.get(name);
    if (!db) throw new Failure(hostError("internal", `No database \`${name}\` in this host.`));
    return db;
  };
  return {
    query: (name, args) => get(name).query(args as never),
    batch: (name, args, by, hops) => get(name).batch(args as never, Date.parse(now()), by, hops),
    run: (name, args) => get(name).run(args as never),
    approvals: (name, by) => get(name).approvals(by),
    asked: (name, approval) => get(name).asked(approval),
    answer: (name, args, by, signature) =>
      get(name).answer(args as never, by, Date.parse(now()), signature),
    search: (name, args) => get(name).search(args as never),
  };
}

const tooFar = () =>
  fail(
    "precondition_failed",
    `${BRIDGE_HOPS} apps already led each other to this work: it stops here, or it might never end.`,
  );

const ok = (result: unknown): HostReply => ({ ok: true, result });
const fail = (...args: Parameters<typeof hostError>): HostReply => ({
  ok: false,
  error: hostError(...args),
});

function readOp(input: unknown): OpName | null {
  if (typeof input !== "object" || input === null || !("op" in input)) return null;
  const op = input.op;
  return typeof op === "string" && op in operations ? (op as OpName) : null;
}

/** What a trace shows of a call: what it is about, never the values it carries. */
function seenOf(op: OpName, resource: unknown, input: unknown) {
  const args = (typeof input === "object" && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const url = typeof args.url === "string" && URL.canParse(args.url) ? new URL(args.url) : null;
  const target =
    op === "http.fetch"
      ? (url?.hostname ?? null)
      : op === "ai.generate"
        ? String(args.model).slice(0, 128)
        : op === "webhook.send"
          ? String(args.event).slice(0, 128)
          : typeof resource === "string"
            ? resource.slice(0, 128)
            : null;
  const statements = Array.isArray(args.statements) ? args.statements : [];
  const sql = op === "database.batch" ? (statements[0] as { sql?: unknown })?.sql : args.sql;
  const more = statements.length > 1 ? `(${statements.length} statements) ` : "";
  // What was looked for is a value: a trace shows only where.
  if (op === "database.search")
    return { target, detail: typeof args.table === "string" ? args.table.slice(0, 128) : null };
  return { target, detail: typeof sql === "string" ? `${more}${sql}` : null };
}

/** The database that keeps the runs of the app: the host gives every app one of this name. */
export const WORK_DATABASE = "main";

const writes = new Set([
  "kv.put",
  "kv.delete",
  "blob.put",
  "blob.resize",
  "blob.pdf",
  "blob.delete",
  "blob.upload",
  "blob.upload_part",
  "blob.upload_complete",
  "blob.upload_abort",
]);

export class Host {
  readonly #opened = new Opened();
  readonly #setup: HostSetup;
  readonly #deps: HostDeps;
  /** The files themselves, behind no check: the platform serves the signed addresses from it. */
  readonly files: FileStore;
  /** The files on their way in parts: the platform notes here those a browser sends. */
  readonly uploads: Uploads;

  constructor(setup: HostSetup, deps: HostDeps) {
    this.#setup = setup;
    this.#deps = deps;
    this.files = deps.files ?? stateFiles(deps.state);
    this.uploads = new Uploads(
      deps.state.uploads,
      this.files,
      setup.files,
      { now: () => deps.now(), nextId: (prefix) => deps.state.nextId(prefix) },
      (bytes, written) => deps.quotas.files(bytes, () => this.fileBytes(), written),
    );
  }

  get setup(): HostSetup {
    return this.#setup;
  }

  /**
   * Answers one call. Never throws for a refusal: every failure is a HostReply. `listener` hears
   * what `ai.generate` gives before its reply.
   */
  async call(input: unknown, listener?: Listener): Promise<HostReply> {
    const op = readOp(input);
    // What the app says of itself, and its first hello, are not work it asks of the host.
    if (op === null || op === "telemetry.write" || op === "host.hello") return this.#answer(input);
    const { telemetry } = this.#deps;
    const at = telemetry.now();
    let error: string | null = "internal";
    try {
      const reply = await this.#answer(input, listener);
      error = reply.ok ? null : reply.error.kind;
      return reply;
    } finally {
      const { args, resource, ctx } = input as Partial<Call>;
      telemetry.call(typeof ctx?.request_id === "string" ? ctx.request_id : undefined, {
        op,
        ...seenOf(op, resource, args),
        at,
        ms: telemetry.now() - at,
        error,
      });
    }
  }

  async #answer(input: unknown, listener?: Listener): Promise<HostReply> {
    const op = readOp(input);
    if (op === null) return fail("unknown_op", "The op is not part of host-api/1.");
    const parsed = HostCall.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return fail(
        "malformed_call",
        `Invalid call to ${op}${issue ? ` at ${issue.path.join(".")}` : ""}.`,
      );
    }
    const call = parsed.data;
    // Audit holds the Trust decisions only; a failed query or a missing blob goes to the logs.
    const deny = (reply: HostReply, actor: Actor, resource?: Resource) => {
      if (!reply.ok)
        this.#record(
          call,
          "deny",
          reply.error.kind,
          actor,
          resource,
          reply.error.permission ?? null,
        );
      return reply;
    };

    // Sent when the run is over: its ticket may have ended with it, and nothing here needs one.
    if (call.op === "telemetry.write") {
      const batch = operations["telemetry.write"].args.parse(call.args);
      return ok({ dropped: this.#deps.telemetry.write(call.ctx?.request_id, batch) });
    }

    let actor: Actor = { kind: "none", id: null };
    let hops = 0;
    if (call.ctx?.ticket !== undefined) {
      const known = await this.#deps.actor(call.ctx.ticket);
      if (!known) return deny(fail("ticket_invalid", "The ticket is unknown or expired."), actor);
      actor = { kind: known.kind, id: known.id } as Actor;
      hops = known.hops ?? 0;
    }
    if (call.op === "host.hello") return ok(this.#hello());

    // The app's own events: nothing to allow, only to keep.
    if (call.op === "audit.record") {
      const { event, details } = operations["audit.record"].args.parse(call.args);
      this.#record({ ...call, resource: event }, "allow", null, actor, undefined, null, details);
      return ok({});
    }

    // What was opened stays here: a mail or a request would carry it out.
    if (leaves(call) && this.#opened.has(call.ctx?.ticket))
      return deny(
        fail(
          "permission_denied",
          "This run opened Enclave fields: it sends nothing outside any more.",
        ),
        actor,
      );
    if (call.op === "enclave.seal" || call.op === "enclave.open") return this.#enclave(call, actor);

    if (call.op === "webhook.send") return this.#webhook(call, actor);

    // A limit the app declares on itself: nothing to allow, only to count.
    if (call.op === "rate.take") {
      const args = operations["rate.take"].args.parse(call.args);
      return this.#guard(call, () =>
        // Under a name of its own: the app never counts on the host's counters.
        this.#deps.state.takeRate({ ...args, key: `app:${args.key}` }),
      );
    }

    // What the app reads to know how it is set: nothing to allow, like its own configuration.
    if (call.op === "settings.read") {
      const id = actor.kind === "user" ? actor.id : null;
      const known = id === null ? null : this.#active(id);
      const person = id === null ? null : { id, teams: known?.teams ?? [] };
      const { settings } = this.#deps;
      return this.#guard(call, () => ({ values: givenTo(settings?.() ?? [], person) }));
    }

    // The person's own ops: no permission, not audited, but a person's ticket.
    if ((personOps as readonly string[]).includes(call.op)) {
      const id = actor.kind === "user" ? actor.id : null;
      if (id === null || this.#active(id) === null) {
        return fail(
          "person_unknown",
          "This call needs the ticket of a person of the organization.",
        );
      }
      return this.#guard(call, () => this.#preferences(call.op, id, call.args));
    }

    // An op without resource is guarded by its Trust permission, and is a sensitive access.
    const permission = (permissionOps as Record<string, string | undefined>)[call.op];
    if (permission !== undefined) {
      const pushes =
        call.op === "notification.send" && (call.args as { push?: unknown }).push !== undefined;
      const missing = [permission, ...(pushes ? ["notifications.push"] : [])].find(
        (needed) => !this.#setup.grants.includes(needed),
      );
      if (missing !== undefined) {
        return deny(
          fail("permission_denied", `The permission \`${missing}\` is not granted to this app.`, {
            permission: missing,
          }),
          actor,
        );
      }
      if (this.#setup.integrity === "modified") {
        const sends = ["email.", "notification.", "chat.", "sms."];
        const what = sends.some((start) => call.op.startsWith(start))
          ? "sending"
          : call.op === "http.fetch"
            ? "calling outside"
            : call.op.startsWith("ai.")
              ? "AI"
              : "sensitive data";
        return deny(
          fail("integrity_degraded", `This installation was modified: ${what} is paused.`),
          actor,
        );
      }
      if (call.op.startsWith("admin.")) return this.#admin(call, actor, permission);
      if (call.op === "http.fetch") return this.#fetch(call, actor, permission);
      if (call.op === "ai.generate") return this.#generate(call, actor, permission, listener);
      this.#record(call, "allow", null, actor, undefined, permission);
      const withTeams = this.#setup.grants.includes("directory.teams.read");
      if (call.op === "people.get") return this.#guard(call, () => this.#get(call.args, withTeams));
      if (call.op === "people.search")
        return this.#guard(call, () => this.#search(call.args, withTeams));
      if (call.op === "ai.models")
        return this.#guard(call, async () => ({ models: (await this.#deps.ai?.models()) ?? [] }));
      if (call.op === "teams.list") return this.#guard(call, () => this.#teams());
      if (call.op.startsWith("guests."))
        return this.#guard(call, () => this.#guests(call.op, call.args));
      if (call.op === "notification.send")
        return this.#guard(call, () => this.#notification(call.args));
      if (call.op === "chat.send")
        return this.#guard(call, () => {
          const { id = this.#deps.nextId("cht"), ...rest } = operations["chat.send"].args.parse(
            call.args,
          );
          const status = this.#deps.chat?.({ ...rest, id }) ?? "captured";
          return { id, status };
        });
      if (call.op === "sms.send") return this.#guard(call, () => this.#sms(call));
      if (call.op === "sms.get")
        return this.#guard(call, () => ({
          sms: this.#deps.smsState?.(operations["sms.get"].args.parse(call.args).id) ?? null,
        }));
      if (call.op === "email.get")
        return this.#guard(call, () => ({
          mail: this.#deps.state.mail(operations["email.get"].args.parse(call.args).id),
        }));
      if (call.op === "email.address")
        return this.#guard(call, () => {
          const { to, thread } = operations["email.address"].args.parse(call.args);
          return { address: this.#threadAddress(to, thread) };
        });
      return this.#guard(call, () => this.#mail(call, actor));
    }

    if (call.op === "bridge.call") return this.#bridge(call, actor, hops);
    if (call.op === "bridge.publish") return this.#publish(call, actor, hops);

    const kind = operations[call.op].kind;
    const resource = this.#setup.resources.find((r) => r.kind === kind && r.name === call.resource);
    if (!resource) {
      return deny(
        fail(
          "resource_not_declared",
          `The ${kind} \`${call.resource}\` is not declared in the manifest.`,
          { permission: `${kind}:${call.resource}` },
        ),
        actor,
      );
    }
    if (resource.data_domain !== undefined) {
      const domain = resource.data_domain;
      if (!this.#setup.agreements.includes(domain)) {
        return deny(
          fail(
            "data_agreement_missing",
            `No signed agreement covers the data domain \`${domain}\`.`,
            { data_domain: domain },
          ),
          actor,
          resource,
        );
      }
      if (actor.kind === "none") {
        return deny(
          fail("ticket_invalid", `A call on the data domain \`${domain}\` needs a ticket.`),
          actor,
          resource,
        );
      }
    }
    if (resource.data_mode === "read" && writes.has(call.op)) {
      return deny(
        fail(
          "permission_denied",
          `The data domain \`${resource.data_domain}\` is granted for reading only.`,
          { data_domain: resource.data_domain },
        ),
        actor,
        resource,
      );
    }
    // A person's secret is read with that person's ticket only: a job or a call without ticket
    // has no person to read it for.
    let person: string | undefined;
    if (
      (resource.kind === "secret" || resource.kind === "connector") &&
      resource.scope === "person"
    ) {
      const id = actor.kind === "user" ? actor.id : null;
      if (id === null || this.#active(id) === null) {
        return deny(
          fail(
            "person_unknown",
            `The ${resource.kind} \`${resource.name}\` is each person's own: use it with the ticket of a person of the organization.`,
          ),
          actor,
          resource,
        );
      }
      person = id;
    }
    // Who answers is who the ticket stands for, with the teams they have now: never what the app says.
    if (call.op === "approval.list" || call.op === "approval.answer")
      return this.#approval(call, actor, resource, this.#setup.integrity === "development");
    if (resource.kind === "connector")
      return this.#connector(call, actor, resource, person ?? null).catch((error: unknown) => {
        if (Failure.is(error)) return { ok: false, error: error.error };
        throw error;
      });
    const sensitive = resource.data_domain !== undefined || call.op === "secret.get";
    if (sensitive && this.#setup.integrity === "modified") {
      return deny(
        fail("integrity_degraded", "This installation was modified: sensitive data is paused."),
        actor,
        resource,
      );
    }

    // A sensitive access is audited once it passes the Trust checks, whatever the op then returns.
    if (sensitive) this.#record(call, "allow", null, actor, resource, null);
    const args = operations[call.op].args.parse(call.args) as Record<string, unknown>;
    const reply = await this.#guard(call, () =>
      call.op === "secret.get"
        ? this.#secret(resource, person)
        : this.#execute(call.op, resource, args, actor, hops),
    );
    return !reply.ok && reply.error.kind === "permission_denied"
      ? deny(reply, actor, resource)
      : reply;
  }

  async #batch(
    name: string,
    args: Record<string, unknown>,
    by: string | null,
    hops: number,
  ): Promise<unknown> {
    const done = await this.#deps.databases.batch(name, args, by, hops);
    const { run, waits = [] } = (args.work ?? {}) as Work;
    if (run !== undefined)
      for (const { step, approval } of waits)
        if (approval !== undefined) await this.#tellAsked(name, run.id, step, approval);
    return done;
  }

  /** Tells those asked, in their inbox. The approval is kept: a failure here undoes nothing. */
  async #tellAsked(
    name: string,
    run: string,
    step: string,
    { title, link, to, sign }: NonNullable<NonNullable<Work["waits"]>[number]["approval"]>,
  ): Promise<void> {
    const { databases, notify, signAt } = this.#deps;
    if (notify === undefined) return;
    const among = Object.entries(this.#directory().people)
      .filter(([id, { disabled, teams }]) =>
        to.some(
          (one) =>
            ("person" in one ? one.person === id : teams.includes(one.team)) && disabled !== true,
        ),
      )
      .map(([person, { teams }]) => ({ person, teams }));
    try {
      const at = (sign === true ? signAt?.(run, step) : null) ?? link ?? null;
      for (const person of await databases.asked(name, { run, step, among }))
        await notify({
          person,
          title,
          body: null,
          link: at,
          by: null,
          tag: "approval",
          message: null,
        });
    } catch (error) {
      console.error(JSON.stringify({ event: "approval.notify", error: String(error) }));
    }
  }

  async #approval(
    call: Call,
    actor: Actor,
    resource: Resource,
    signature: string | boolean,
  ): Promise<HostReply> {
    const refuse = (reply: HostReply): HostReply => {
      if (!reply.ok) this.#record(call, "deny", reply.error.kind, actor, resource, null);
      return reply;
    };
    const id = actor.kind === "user" ? actor.id : null;
    const member = id === null ? null : this.#active(id);
    if (id === null || member === null)
      return refuse(
        fail("person_unknown", "An approval needs the ticket of a person of the organization."),
      );
    const by = { person: id, teams: member.teams };
    const { databases } = this.#deps;
    if (call.op === "approval.list")
      return this.#guard(call, () => databases.approvals(resource.name, by));
    const args = operations["approval.answer"].args.parse(call.args);
    const reply = await this.#guard(call, () =>
      databases.answer(resource.name, args, by, signature),
    );
    if (reply.ok) this.#record(call, "allow", null, actor, resource, null);
    return !reply.ok && reply.error.kind === "permission_denied" ? refuse(reply) : reply;
  }

  /**
   * An approval as the sign-in address handles it, outside of the app: what waits for a person,
   * or their answer with what they signed (`signature`, checked by the caller).
   */
  async approvalFor(
    person: string,
    signed: { args: OpArgs<"approval.answer">; signature: string } | null,
  ): Promise<HostReply> {
    const resource = this.#setup.resources.find(
      (r) => r.kind === "database" && r.name === WORK_DATABASE,
    );
    if (resource === undefined) return fail("resource_not_declared", "This app has no database.");
    const op = signed === null ? "approval.list" : "approval.answer";
    const call = { op, resource: WORK_DATABASE, args: signed?.args ?? {} } as Call;
    const actor: Actor = { kind: "user", id: person };
    return this.#approval(call, actor, resource, signed?.signature ?? false);
  }

  /** The guests of the app, told by their id: no address goes to the audit. */
  async #guests(op: string, args: unknown): Promise<unknown> {
    const { guests } = this.#deps;
    if (guests === undefined)
      throw new Failure(hostError("unavailable", "This app takes no guests."));
    if (op === "guests.invite") {
      const { email, path } = operations["guests.invite"].args.parse(args);
      const guest = guests.known.inviteByMail(email);
      if (guest === null)
        throw new Failure(
          hostError("rate_limited", "This address was invited too often: try again in an hour.", {
            retry_after: 3600,
          }),
        );
      await guests.mail(guest.email, path);
      return { id: guest.id };
    }
    if (op === "guests.link") {
      const { page, path, params, seconds } = operations["guests.link"].args.parse(args);
      const origin = guests.origin();
      const { id, token } = guests.known.link(page, params, seconds);
      return { id, url: `${origin}${path}#link=${token}` };
    }
    if (op === "guests.unlink") {
      const { id } = operations["guests.unlink"].args.parse(args);
      return { removed: guests.known.unlink(id) };
    }
    if (op === "guests.remove") {
      const { id } = operations["guests.remove"].args.parse(args);
      return { removed: guests.known.remove(id) };
    }
    const at = (seconds: number) =>
      new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const view = (guest: NonNullable<ReturnType<Guests["get"]>>) => ({
      id: guest.id,
      email: guest.email,
      created_at: at(guest.created),
      seen_at: at(guest.seen),
    });
    if (op === "guests.list") {
      const { after, seen_before, limit } = operations["guests.list"].args.parse(args);
      const before = seen_before === undefined ? undefined : Date.parse(seen_before) / 1000;
      return { guests: guests.known.list({ after, before, limit }).map(view) };
    }
    const found = guests.known.get(operations["guests.get"].args.parse(args).id);
    return { guest: found === null ? null : view(found) };
  }

  /** Work goes with the app's own database, and starts only what the manifest declares. */
  #checkWork(database: string, work: Work | undefined): void {
    if (work === undefined) return;
    if (database !== WORK_DATABASE)
      throw new Failure(
        hostError("malformed_call", `Work goes with the database \`${WORK_DATABASE}\` only.`),
      );
    for (const { compute } of work.waits ?? []) {
      if (compute === undefined) continue;
      if (this.#setup.computes?.includes(compute.name) !== true)
        throw new Failure(
          hostError(
            "resource_not_declared",
            `The compute \`${compute.name}\` is not declared in the manifest.`,
            { permission: `compute:${compute.name}` },
          ),
        );
      const files = Object.keys(compute.files).length + Object.keys(compute.save).length;
      if (files > 0 && this.#setup.files === undefined)
        throw new Failure(
          hostError(
            "resource_not_declared",
            "The files of the app (`resources.blob`) are not declared in the manifest.",
            { permission: `blob:${WORK_DATABASE}` },
          ),
        );
    }
    for (const { kind, name } of work.start ?? []) {
      if (kind === "event" && name === SEND_RUN) continue;
      // The events of an app wait in its queue, which is one for all its handlers.
      const needs = { timer: "schedule", workflow: "job", event: "queue" }[kind];
      const called = kind === "event" ? WORK_DATABASE : name;
      if (this.#setup.resources.some((r) => r.kind === needs && r.name === called)) continue;
      throw new Failure(
        hostError(
          "resource_not_declared",
          `The ${needs} \`${called}\` is not declared in the manifest.`,
          { permission: `${needs}:${called}` },
        ),
      );
    }
  }

  /** `enclave.seal` and `enclave.open`: the checks, then the audit event, then the work. */
  async #enclave(call: Call, actor: Actor): Promise<HostReply> {
    const open =
      call.op === "enclave.open" ? operations["enclave.open"].args.parse(call.args) : null;
    const seal = open === null ? operations["enclave.seal"].args.parse(call.args) : null;
    const table = (open ?? seal)!.table;
    const fields = open?.fields ?? Object.keys(seal!.values);
    const of = { ...call, resource: table };
    const details = open === null ? { fields } : { fields, row: open.id, why: open.why };
    const { reply, uses } = this.#mayUse(table, fields, open === null, actor);
    const domains = uses.length === 0 ? [null] : uses.map((use) => use.domain);
    for (const domain of domains)
      this.#record(
        of,
        reply === null ? "allow" : "deny",
        reply === null || reply.ok ? null : reply.error.kind,
        actor,
        undefined,
        null,
        canonicalJson(details),
        domain,
      );
    if (reply !== null) return reply;
    const { enclave: source, databases, state } = this.#deps;
    return this.#guard(call, async () => {
      if (source === undefined)
        throw new Failure(hostError("unavailable", "This host keeps no Enclave fields."));
      const enclave = await Enclave.with(await source.key());
      const name = (field: string) => [this.#setup.app.id, table, field];
      if (seal !== null) {
        const sealed: Record<string, string> = {};
        for (const [field, value] of Object.entries(seal.values))
          sealed[field] = await enclave.seal(name(field), value);
        return { sealed };
      }
      const ticket = call.ctx?.ticket;
      if (ticket !== undefined) this.#opened.add(ticket);
      for (const { domain } of uses) {
        const max = source.agreement(domain)?.per_day;
        if (max === undefined) continue;
        const taken = state.takeRate({ key: `enclave:${domain}`, max, window_seconds: 86_400 });
        if (!taken.allowed)
          throw new Failure(
            hostError(
              "rate_limited",
              `The agreement on \`${domain}\` opens ${max} rows a day at most.`,
            ),
          );
      }
      const found = (await databases.query("main", {
        sql: `SELECT ${open!.fields.map(quoted).join(", ")} FROM ${quoted(table)} WHERE "id" = ?`,
        params: [open!.id],
      })) as { rows: unknown[][] };
      const values: Record<string, string | null> = {};
      for (const [index, cell] of (found.rows[0] ?? []).entries()) {
        const field = open!.fields[index]!;
        values[field] = cell === null ? null : await enclave.open(name(field), sealedIn(cell));
      }
      return { values };
    });
  }

  /** The agreements these fields come under, or why they are not used. */
  #mayUse(
    table: string,
    fields: readonly string[],
    write: boolean,
    actor: Actor,
  ): { reply: HostReply | null; uses: EnclaveUse[] } {
    const uses = new Map<string, EnclaveUse>();
    for (const field of fields) {
      const use = this.#setup.enclave?.find((one) => one.fields.includes(`${table}.${field}`));
      if (use === undefined)
        return {
          reply: fail(
            "resource_not_declared",
            `\`${table}.${field}\` is in no \`data\` of the manifest.`,
          ),
          uses: [],
        };
      uses.set(use.domain, use);
    }
    const all = [...uses.values()];
    const refuse = (reply: HostReply) => ({ reply, uses: all });
    const now = this.#deps.now();
    for (const { domain, mode } of all) {
      const given = this.#deps.enclave?.agreement(domain) ?? null;
      const asked = fields.map((field) => `${table}.${field}`);
      if (
        given === null ||
        (given.until !== undefined && given.until <= now) ||
        asked.some(
          (name) => uses.get(domain)!.fields.includes(name) && !given.fields.includes(name),
        )
      )
        return refuse(
          fail(
            "data_agreement_missing",
            `No agreement of the Organization covers these fields of the data domain \`${domain}\`.`,
            { data_domain: domain },
          ),
        );
      if (write && (mode === "read" || given.mode === "read"))
        return refuse(
          fail("permission_denied", `The data domain \`${domain}\` is granted for reading only.`, {
            data_domain: domain,
          }),
        );
    }
    if (!write && (actor.kind !== "user" || actor.id === null || this.#active(actor.id) === null))
      return refuse(fail("person_unknown", "Enclave fields open for a person who is signed in."));
    if (this.#setup.integrity === "modified")
      return refuse(
        fail("integrity_degraded", "This installation was modified: sensitive data is paused."),
      );
    return { reply: null, uses: all };
  }

  /** The value of a secret from the Vault: the app's, or the person's when `person` is given. */
  async #secret(resource: Resource, person: string | undefined): Promise<{ value: string }> {
    const value = await this.#deps.secret(resource.name, person);
    if (value === undefined) {
      throw new Failure(
        hostError(
          "unavailable",
          person === undefined
            ? `The secret \`${resource.name}\` is declared but has no value yet.`
            : `The person has not given the secret \`${resource.name}\` yet: they set it in their account.`,
        ),
      );
    }
    this.#deps.telemetry.hide(value);
    return { value };
  }

  /** `blob.url`: an address for one file, for a GET of a file that exists or for a PUT. */
  async #fileUrl(resource: Resource, a: Record<string, unknown>): Promise<unknown> {
    const sign = this.#deps.fileUrl;
    if (sign === undefined)
      throw new Failure(hostError("unavailable", "This host hands out no file addresses."));
    const method = a.method as "GET" | "PUT";
    const key = a.key as string;
    const contentType = a.content_type as string | undefined;
    if (method === "PUT") {
      if (resource.data_mode === "read")
        throw new Failure(
          hostError("permission_denied", "The data domain is granted for reading only."),
        );
      if (contentType !== undefined) checkFile(this.#setup.files, 0, contentType);
      // Its size is known once it is sent: a full app gets no address.
      await this.#deps.quotas.files(1, () => this.fileBytes(), false);
      this.#deps.quotas.filesChanged(true);
    } else {
      const found = await this.files.head(resource.name, key);
      if (found === null)
        throw new Failure(hostError("precondition_failed", `The blob \`${key}\` does not exist.`));
    }
    const expiresAt = new Date(Date.parse(this.#deps.now()) + (a.expires_seconds as number) * 1000)
      .toISOString()
      .replace(".000Z", "Z");
    const url = await sign({
      resource: resource.name,
      key,
      method,
      expiresAt,
      ...(contentType === undefined ? {} : { contentType }),
      ...(method === "GET" && a.filename !== undefined ? { filename: a.filename as string } : {}),
    });
    return { url, method, expires_at: expiresAt };
  }

  /** The ops `blob.upload*`: a file in parts, sent by the app or by a browser. */
  async #upload(op: OpName, resource: string, a: Record<string, unknown>): Promise<unknown> {
    const id = a.id as string;
    switch (op) {
      case "blob.upload":
        return {
          upload: await this.#addressed(
            resource,
            await this.uploads.open(resource, a as unknown as NewUpload),
          ),
        };
      case "blob.upload_status": {
        const state = this.uploads.status(id, resource);
        return { upload: state === null ? null : await this.#addressed(resource, state) };
      }
      case "blob.upload_part": {
        const body = fromBase64(a.body as string);
        if (body.length > limits.blob_json_bytes)
          throw new Failure(
            hostError(
              "too_large",
              `A part sent through the host holds at most ${limits.blob_json_bytes} bytes.`,
            ),
          );
        return { etag: await this.uploads.part(resource, id, a.part as number, body) };
      }
      case "blob.upload_complete":
        return { object: await this.uploads.complete(id, resource) };
      default:
        return { aborted: await this.uploads.abort(id, resource) };
    }
  }

  /** An upload with the address a browser sends its parts to, while there is something to send. */
  async #addressed(
    resource: string,
    state: UploadState,
  ): Promise<UploadState & { url: string | null }> {
    const sign = this.#deps.fileUrl;
    const url =
      sign === undefined || state.size === null || state.complete
        ? null
        : await sign({
            resource,
            key: state.key,
            method: "UPLOAD",
            expiresAt: state.expires_at,
            upload: state.id,
          });
    return { ...state, url };
  }

  #guard(call: Call, run: () => unknown): Promise<HostReply> {
    const { around } = this.#deps;
    if (around === undefined) return this.#attempt(run);
    const { target } = seenOf(call.op, call.resource, call.args);
    const checked = { op: call.op, target, request_id: call.ctx?.request_id ?? null };
    return this.#attempt(() => around(checked, run));
  }

  /** What `run` returns, or the refusal it throws. */
  async #attempt(run: () => unknown): Promise<HostReply> {
    try {
      return ok(await run());
    } catch (error) {
      if (!Failure.is(error)) throw error;
      return { ok: false, error: error.error };
    }
  }

  /**
   * An Administration op: the ticket of a person, audited with what it acts on (an app, a team,
   * a person; never an address), then the server's answer.
   */
  async #admin(call: Call, actor: Actor, permission: string): Promise<HostReply> {
    const args = call.args as Record<string, unknown>;
    const target = ["app", "team", "person"]
      .map((key) => args[key])
      .find((value): value is string => typeof value === "string");
    const audited: Call = { ...call, resource: target ?? null };
    const deny = (reply: HostReply) => {
      if (!reply.ok)
        this.#record(
          audited,
          "deny",
          reply.error.kind,
          actor,
          undefined,
          reply.error.permission ?? null,
        );
      return reply;
    };
    const id = actor.kind === "user" ? actor.id : null;
    if (id === null || this.#active(id) === null) {
      return deny(
        fail("person_unknown", "This call needs the ticket of a person of the organization."),
      );
    }
    const admin = this.#deps.admin;
    if (admin === undefined) {
      return deny(
        fail(
          "unavailable",
          "This server does not run an Organization: there is nothing to administer.",
        ),
      );
    }
    const reply = await this.#guard(call, () =>
      admin(call.op, operations[call.op].args.parse(call.args), id),
    );
    if (!reply.ok && reply.error.kind === "permission_denied") return deny(reply);
    this.#record(audited, "allow", null, actor, undefined, permission);
    return reply;
  }

  /**
   * A bridge call: a declared consumed operation, the permission `bridges.consume`, an
   * unmodified host and a person's ticket; then the provider, audited either way with the name
   * of the operation as the resource. A job may call too, for the app itself, when the manifest
   * says so (`unattended`) and `bridges.unattended` is granted. An app called that way may not.
   */
  async #bridge(call: Call, actor: Actor, hops: number): Promise<HostReply> {
    const permission = "bridges.consume";
    const deny = (reply: HostReply) => {
      if (!reply.ok)
        this.#record(
          call,
          "deny",
          reply.error.kind,
          actor,
          undefined,
          reply.error.permission ?? permission,
        );
      return reply;
    };
    const name = call.resource ?? "";
    const consumed = this.#setup.bridges?.[name];
    if (consumed === undefined)
      return deny(
        fail("resource_not_declared", `The bridge \`${name}\` is not consumed in the manifest.`, {
          permission: `bridge:${name}`,
        }),
      );
    if (!this.#setup.grants.includes(permission))
      return deny(
        fail("permission_denied", `The permission \`${permission}\` is not granted to this app.`, {
          permission,
        }),
      );
    if (this.#setup.integrity === "modified")
      return deny(
        fail("integrity_degraded", "This installation was modified: bridges are paused."),
      );
    const person = actor.kind === "user" ? actor.id : null;
    const alone = actor.kind === "job" && consumed.unattended === true;
    if (!alone && (person === null || this.#active(person) === null))
      return deny(
        fail(
          "person_unknown",
          "A bridge call needs the ticket of a person of the organization, or a job of an app that consumes the operation as `unattended`.",
        ),
      );
    if (alone && !this.#setup.grants.includes("bridges.unattended"))
      return deny(
        fail(
          "permission_denied",
          "The permission `bridges.unattended` is not granted to this app.",
          { permission: "bridges.unattended" },
        ),
      );
    if (consumed.event === true)
      return deny(
        fail(
          "precondition_failed",
          `${consumed.app} / ${consumed.operation} is an event: nobody calls it.`,
        ),
      );
    const args = operations["bridge.call"].args.parse(call.args);
    if (hops >= BRIDGE_HOPS) return deny(tooFar());
    if (byteLength(canonicalJson(args.input ?? null)) > limits.step_value_bytes)
      return fail(
        "too_large",
        `A bridge input holds at most ${limits.step_value_bytes} bytes of JSON.`,
      );
    const bridge = this.#deps.bridge;
    if (bridge === undefined)
      return deny(fail("unavailable", "No other app is reachable from this server."));
    const reply = await this.#guard(call, () =>
      bridge({
        from: this.#setup.app.id,
        name,
        consumed,
        input: args.input ?? null,
        person,
        hops,
        request_id: call.ctx?.request_id ?? null,
      }),
    );
    if (!reply.ok) return deny(reply);
    this.#record(call, "allow", null, actor, undefined, alone ? "bridges.unattended" : permission);
    return reply;
  }

  /** An event of the app for the others: one it publishes, from an unmodified host. */
  async #publish(call: Call, actor: Actor, hops: number): Promise<HostReply> {
    const deny = (reply: HostReply) => {
      if (!reply.ok)
        this.#record(
          call,
          "deny",
          reply.error.kind,
          actor,
          undefined,
          reply.error.permission ?? null,
        );
      return reply;
    };
    const name = call.resource ?? "";
    if (!this.#setup.publishes?.includes(name))
      return deny(
        fail("resource_not_declared", `The event \`${name}\` is not published in the manifest.`, {
          permission: `bridge:${name}`,
        }),
      );
    if (this.#setup.integrity === "modified")
      return deny(
        fail("integrity_degraded", "This installation was modified: bridges are paused."),
      );
    const { id, at, data } = operations["bridge.publish"].args.parse(call.args);
    if (hops >= BRIDGE_HOPS) return deny(tooFar());
    if (byteLength(canonicalJson(data)) > limits.queue_message_bytes)
      return fail(
        "too_large",
        `An event for other apps holds at most ${limits.queue_message_bytes} bytes of JSON.`,
      );
    const publish = this.#deps.publish;
    const reply = await this.#guard(call, async () => ({
      delivered:
        (await publish?.({ from: this.#setup.app.id, name, id, at, data: data as Json, hops })) ??
        0,
    }));
    if (reply.ok && (reply.result as { delivered: number }).delivered > 0)
      this.#record(call, "allow", null, actor, undefined, null);
    return reply;
  }

  /**
   * A call outside the Organization: an address among the declared hosts, then the call itself.
   * Audited either way with the host name as the resource, never the path nor the query.
   */
  async #fetch(call: Call, actor: Actor, permission: string): Promise<HostReply> {
    const args = operations["http.fetch"].args.parse(call.args);
    const url = new URL(args.url);
    const audited: Call = { ...call, resource: url.hostname };
    const { ownDomains, servedHere } = this.#deps;
    const targets = this.#setup.network ?? [];
    const development = this.#setup.integrity === "development";
    let refused = refusedAddress(url, targets, {
      development,
      ...(ownDomains === undefined ? {} : { ownDomains }),
    });
    if (refused === null && servedHere !== undefined) {
      const asked = await this.#attempt(() => servedHere(url.hostname));
      if (!asked.ok) return asked;
      if (asked.result === true)
        refused = refusedAddress(url, targets, { development, ownDomains: [url.hostname] });
    }
    if (refused !== null) {
      this.#record(audited, "deny", "permission_denied", actor, undefined, permission);
      return fail("permission_denied", refused, { permission });
    }
    return this.#outside(audited, call, args, url, actor, permission, (headers) => headers);
  }

  /** An event of the app, to one of the addresses an admin gave for it, or which they are. */
  async #webhook(call: Call, actor: Actor): Promise<HostReply> {
    const { to, ...message } = operations["webhook.send"].args.parse(call.args);
    const deny = (reply: HostReply) => {
      if (!reply.ok) this.#record(call, "deny", reply.error.kind, actor, undefined, null);
      return reply;
    };
    if (this.#setup.leaving?.includes(message.event) !== true)
      return deny(
        fail(
          "permission_denied",
          `The event \`${message.event}\` stays inside the app: mark it \`webhook: true\`.`,
        ),
      );
    const { webhooks, outside, ownDomains } = this.#deps;
    if (to === undefined)
      return this.#guard(call, async () => ({
        to: (await webhooks?.listening(message.event)) ?? [],
      }));
    if (this.#setup.integrity === "modified")
      return deny(fail("integrity_degraded", "This installation was modified: sending is paused."));
    return this.#guard(call, async () => {
      const target = await webhooks?.open(to, message.event);
      if (webhooks === undefined || target === undefined || target === null) return { to: [] };
      const url = new URL(target.url);
      // Checked when it was given too: what is refused may have changed since.
      const refused = refusedHost(url, {
        development: this.#setup.integrity === "development",
        anyPort: true,
        ...(ownDomains === undefined ? {} : { ownDomains }),
      });
      if (refused !== null) throw new Failure(hostError("permission_denied", refused));
      if (outside === undefined)
        throw new Failure(hostError("unavailable", "This host does not call outside addresses."));
      await this.#deps.quotas.take("http_calls");
      this.#record({ ...call, resource: url.hostname }, "allow", null, actor, undefined, null);
      const now = this.#deps.now();
      let status: number | null = null;
      try {
        ({ status } = await outside(await webhookRequest(target, message, Date.parse(now))));
      } finally {
        await webhooks.tried(to, { at: now, status });
      }
      if (status === 410 || (status >= 200 && status < 300)) return { to: [to] };
      throw new Failure(hostError("unavailable", `\`${url.hostname}\` answered ${status}.`));
    });
  }

  /** The call itself, counted and audited, once its address passed the checks. */
  async #outside(
    audited: Call,
    call: Call,
    args: { method: string; headers: HttpHeader[]; body?: string | undefined },
    url: URL,
    actor: Actor,
    permission: string,
    prove: (headers: HttpHeader[]) => HttpHeader[],
  ): Promise<HostReply> {
    const { outside } = this.#deps;
    const body = args.body === undefined ? null : fromBase64(args.body);
    if (body !== null && body.length > limits.http_body_bytes)
      return fail(
        "too_large",
        `A call outside sends at most ${limits.http_body_bytes} bytes of body.`,
      );
    const room = await this.#attempt(() => this.#deps.quotas.take("http_calls"));
    if (!room.ok) return room;
    this.#record(audited, "allow", null, actor, undefined, permission);
    return this.#guard(call, async () => {
      if (outside === undefined)
        throw new Failure(hostError("unavailable", "This host does not call outside addresses."));
      url.hash = "";
      const reply = await outside({
        url: url.href,
        method: args.method,
        headers: prove(outgoingHeaders(args.headers)),
        body,
      });
      return { status: reply.status, headers: reply.headers, body: toBase64(reply.body) };
    });
  }

  /**
   * A call through a connector: what the admin gave says where it goes and with what proof, and
   * the app learns neither.
   */
  async #connector(
    call: Call,
    actor: Actor,
    resource: Resource,
    person: string | null,
  ): Promise<HostReply> {
    const permission = "connectors.use";
    const deny = (reply: HostReply) => {
      if (!reply.ok) this.#record(call, "deny", reply.error.kind, actor, undefined, permission);
      return reply;
    };
    if (!this.#setup.grants.includes(permission))
      return deny(
        fail("permission_denied", `The permission \`${permission}\` is not granted to this app.`, {
          permission,
        }),
      );
    const find = async (stale?: string) => {
      const found = await this.#deps.connection?.(resource.name, person, stale);
      return found === undefined || found.auth.kind === "oauth2" ? null : found;
    };
    const connection = await find();
    if (call.op === "connector.status")
      return ok({
        connected: connection !== null,
        account: connection?.account?.label ?? null,
        connect: person === null ? null : `${CONNECT_PATH}${resource.name}`,
      });
    if (this.#setup.integrity === "modified")
      return deny(
        fail("integrity_degraded", "This installation was modified: calling outside is paused."),
      );
    const through = connection === null ? null : agentAddress(connection.url);
    if (through !== null)
      return this.#throughAgent(call, actor, permission, through, resource.write === true);
    const database = connection === null ? null : databaseAddress(connection.url);
    const base = connection === null ? null : connectionBase(connection.url);
    if (connection === null || (base === null && database === null))
      return fail(
        "not_connected",
        person === null
          ? `The connector \`${resource.name}\` is not connected yet: an admin does it in Administration.`
          : `This person has not connected \`${resource.name}\` yet: they do it at ${CONNECT_PATH}${resource.name}.`,
      );
    const { ownDomains } = this.#deps;
    const options = {
      development: this.#setup.integrity === "development",
      anyPort: true,
      ...(ownDomains === undefined ? {} : { ownDomains }),
    };
    const queries = call.op === "connector.query";
    if (base === null || queries) {
      if (database === null || !queries)
        return fail(
          "malformed_call",
          queries
            ? `The connector \`${resource.name}\` leads to an API: call it with fetch.`
            : `The connector \`${resource.name}\` leads to a database: call it with query.`,
        );
      const refused = refusedDatabase(database, options);
      if (refused !== null) return deny(fail("permission_denied", refused, { permission }));
      return this.#query(call, actor, permission, connection, database, resource.write === true);
    }
    const args = operations["connector.fetch"].args.parse(call.args);
    const url = connectionAddress(base, args.path, connection.account?.hosts);
    const refused =
      url === null
        ? `This path leads outside the connector \`${resource.name}\`.`
        : refusedHost(url, options);
    if (url === null || refused !== null)
      return deny(fail("permission_denied", refused ?? "", { permission }));
    const send = ({ auth }: Connection) => {
      for (const value of hiddenOf(auth)) this.#deps.telemetry.hide(value);
      return this.#outside(call, call, args, url, actor, permission, (headers) =>
        withProof(headers, auth),
      );
    };
    const reply = await send(connection);
    // The service took the access back early: it is renewed, and the call made once more. A 401
    // did nothing there.
    const refused401 = reply.ok && (reply.result as { status?: number }).status === 401;
    if (!refused401 || connection.account === undefined || connection.auth.kind !== "bearer")
      return reply;
    const { token } = connection.auth;
    const renewed = await find(token);
    return renewed?.auth.kind === "bearer" && renewed.auth.token !== token ? send(renewed) : reply;
  }

  /** A call an agent of the Organization makes from its network, audited like any call outside. */
  async #throughAgent(
    call: Call,
    actor: Actor,
    permission: string,
    { agent, target }: { agent: string; target: string },
    write: boolean,
  ): Promise<HostReply> {
    let sent: AgentCall;
    if (call.op === "connector.query") {
      const { sql, params } = operations["connector.query"].args.parse(call.args);
      sent = { target, op: "connector.query", write, sql, params };
    } else {
      const { path, method, headers, body } = operations["connector.fetch"].args.parse(call.args);
      if (body !== undefined && fromBase64(body).length > limits.http_body_bytes)
        return fail(
          "too_large",
          `A call outside sends at most ${limits.http_body_bytes} bytes of body.`,
        );
      const kept = outgoingHeaders(headers);
      sent = { target, op: "connector.fetch", path, method, headers: kept, body: body ?? null };
    }
    const room = await this.#attempt(() => this.#deps.quotas.take("http_calls"));
    if (!room.ok) return room;
    this.#record(call, "allow", null, actor, undefined, permission);
    return this.#guard(call, async () => {
      const { agents } = this.#deps;
      if (agents === undefined)
        throw new Failure(hostError("unavailable", "This host has no agents."));
      return { ...(await agents(agent, sent)) };
    });
  }

  /** One statement on a database, audited like any call outside. */
  async #query(
    call: Call,
    actor: Actor,
    permission: string,
    { auth }: Connection,
    address: DatabaseAddress,
    write: boolean,
  ): Promise<HostReply> {
    const { sql, params } = operations["connector.query"].args.parse(call.args);
    const { database } = this.#deps;
    for (const value of hiddenOf(auth)) this.#deps.telemetry.hide(value);
    const room = await this.#attempt(() => this.#deps.quotas.take("http_calls"));
    if (!room.ok) return room;
    this.#record(call, "allow", null, actor, undefined, permission);
    return this.#guard(call, async () => {
      if (database === undefined)
        throw new Failure(hostError("unavailable", "This host does not reach databases."));
      const [user, password] = auth.kind === "basic" ? [auth.username, auth.password] : ["", ""];
      return { ...(await database({ ...address, user, password, write, sql, params })) };
    });
  }

  /**
   * A call to a model. Audited once it is over, with the model, the tokens and the cost: a deny
   * when the Organization refused it (budget, unknown model), an allow once it left.
   */
  async #generate(
    call: Call,
    actor: Actor,
    permission: string,
    listener: Listener | undefined,
  ): Promise<HostReply> {
    const { key, ...args } = operations["ai.generate"].args.parse(call.args);
    const { ai, state } = this.#deps;
    const audited: Call = { ...call, resource: args.model };
    const digest = key === undefined ? "" : sha256(canonicalJson(args));
    const known = key === undefined ? null : state.aiAnswer(key);
    if (known !== null) {
      if (known.digest !== digest)
        return fail("precondition_failed", "This key was used for another call to a model.");
      const result = JSON.parse(known.result) as OpResult<"ai.generate">;
      for (const part of result.message.content) {
        if (part.type === "tool_call") listener?.emit(part);
        else if (part.text !== "") listener?.emit({ type: part.type, text: part.text });
      }
      return ok({ ...result, repeated: true });
    }
    return this.#guard(audited, async () => {
      let outcome;
      try {
        if (ai === undefined)
          throw new Failure(
            hostError("ai_not_configured", "The Organization has not set up AI yet."),
          );
        const person = actor.kind === "user" ? actor.id : null;
        outcome = await ai.generate({ app: this.#setup.app.id, person, args }, listener);
      } catch (error) {
        if (Failure.is(error))
          this.#record(audited, "deny", error.error.kind, actor, undefined, permission);
        throw error;
      }
      const { answer, details } = outcome;
      this.#record(audited, "allow", null, actor, undefined, permission, canonicalJson(details));
      if (!answer.ok) throw new Failure(answer.error);
      if (key !== undefined) state.rememberAiAnswer(key, digest, JSON.stringify(answer.result));
      return answer.result;
    });
  }

  #hello() {
    const integrity = this.#setup.integrity;
    return {
      api: "host-api/1",
      host_version: this.#setup.hostVersion,
      app: this.#setup.app,
      resources: this.#setup.resources.map(({ kind, name }) => ({ kind, name })),
      limits: { ...limits },
      integrity: {
        status: integrity,
        banner:
          integrity === "official"
            ? null
            : integrity === "modified"
              ? "This installation was modified."
              : integrity === "community"
                ? "Unofficial version of Stackforge, not verified by Forgeron."
                : "Development host.",
      },
    };
  }

  #execute(
    op: OpName,
    resource: Resource,
    a: Record<string, unknown>,
    actor: Actor,
    hops: number,
  ): unknown | Promise<unknown> {
    const { state, databases } = this.#deps;
    const name = resource.name;
    switch (op) {
      case "database.query":
        return databases.query(name, a);
      case "database.batch":
        this.#checkWork(name, a.work as Work | undefined);
        return this.#batch(name, a, actor.kind === "user" ? actor.id : null, hops);
      case "database.search":
        return databases.search(name, a);
      case "database.run":
        return databases.run(name, a);
      case "kv.get":
      case "kv.put":
      case "kv.delete":
      case "kv.list":
        return state.kv(op, name, a);
      case "blob.url":
        return this.#fileUrl(resource, a);
      case "blob.put":
        return this.#putFile(resource, a);
      case "blob.resize":
        return this.#resize(resource, a);
      case "blob.pdf":
        return this.#writePdf(resource, a);
      case "blob.delete":
        this.#deps.quotas.filesChanged();
        return fileOp(this.files, this.#setup.files, op, name, a);
      case "blob.head":
      case "blob.get":
      case "blob.list":
        return fileOp(this.files, this.#setup.files, op, name, a);
      case "blob.upload":
      case "blob.upload_status":
      case "blob.upload_part":
      case "blob.upload_complete":
      case "blob.upload_abort":
        return this.#upload(op, name, a);
      case "queue.send":
        return state.send(name, a);
      case "queue.send_batch": {
        const messages = a.messages as Array<Record<string, unknown>>;
        return { message_ids: messages.map((m) => state.send(name, m).message_id) };
      }
      case "schedule.at":
        return state.scheduleAt(name, a);
      case "schedule.cancel":
        return state.scheduleCancel(name, a);
      case "step.get":
        return state.stepGet(name, a);
      case "step.put":
        return state.stepPut(name, a);
      case "realtime.publish": {
        if (byteLength(JSON.stringify(a.data ?? null)) > limits.realtime_message_bytes) {
          throw new Failure(
            hostError(
              "too_large",
              `A realtime message holds at most ${limits.realtime_message_bytes} bytes of JSON.`,
            ),
          );
        }
        const key = typeof a.key === "string" ? a.key : undefined;
        return {
          delivered:
            this.#deps.realtime?.(name, key, String(a.event), (a.data ?? null) as Json) ?? 0,
        };
      }
      default:
        throw new Failure(hostError("unknown_op", `The op ${op} is not served by this host.`));
    }
  }

  async #putFile(resource: Resource, a: Record<string, unknown>): Promise<unknown> {
    const { length } = fromBase64(a.body as string);
    // What the app declared first: it says more than a limit of the host.
    checkFile(this.#setup.files, length, a.content_type as string | undefined);
    await this.#deps.quotas.files(length, () => this.fileBytes());
    return fileOp(this.files, this.#setup.files, "blob.put", resource.name, a);
  }

  async #resize({ name }: Resource, a: Record<string, unknown>): Promise<unknown> {
    const { picture, quotas } = this.#deps;
    if (picture === undefined)
      throw new Failure(hostError("unavailable", "This host works on no picture."));
    const key = a.key as string;
    const found = await this.files.head(name, key);
    if (found === null)
      throw new Failure(hostError("precondition_failed", `The blob \`${key}\` does not exist.`));
    if (found.size > limits.image_bytes)
      throw new Failure(
        hostError(
          "too_large",
          `A picture is read up to ${limits.image_bytes} bytes: this one is ${found.size}.`,
        ),
      );
    const read = async () => (await this.files.get(name, key))?.body ?? new Uint8Array();
    const small = await picture(
      { resource: name, key, size: found.size, read },
      {
        width: a.width as number | undefined,
        height: a.height as number | undefined,
        fit: a.fit as PictureAsk["fit"],
        format: a.format as PictureAsk["format"],
        quality: a.quality as number,
      },
    );
    if ("refused" in small) throw new Failure(hostError(small.refused, small.message));
    const { bytes, contentType, width, height } = small;
    checkFile(this.#setup.files, bytes.length, contentType);
    await quotas.files(bytes.length, () => this.fileBytes());
    const { object } = await putFile(this.files, this.#setup.files, name, a.to as string, bytes, {
      content_type: contentType,
      metadata: a.metadata,
    });
    return { object, width, height };
  }

  async #writePdf({ name }: Resource, a: Record<string, unknown>): Promise<unknown> {
    const { document, quotas, now } = this.#deps;
    if (document === undefined)
      throw new Failure(hostError("unavailable", "This host writes no PDF."));
    const { to, metadata, images, fonts, ...asked } = a as Omit<DocumentAsk, "at"> & {
      to: string;
      metadata?: unknown;
      images: string[];
      fonts: string[];
    };
    const contentType = "application/pdf";
    // What the app declared, before the work: a type it does not accept is never written.
    checkFile(this.#setup.files, 0, contentType);
    let left: number = limits.document_files_bytes;
    const read = async (keys: string[]) => {
      const files: DocumentFiles["images"] = [];
      for (const key of keys) {
        const found = await this.files.head(name, key);
        if (found === null)
          throw new Failure(
            hostError("precondition_failed", `The blob \`${key}\` does not exist.`),
          );
        left -= found.size;
        if (left < 0)
          throw new Failure(
            hostError(
              "too_large",
              `The images and the fonts of a document hold ${limits.document_files_bytes} bytes at most.`,
            ),
          );
        files.push([key, (await this.files.get(name, key))?.body ?? new Uint8Array()]);
      }
      return files;
    };
    const at = Math.floor(Date.parse(now()) / 1000);
    const files = { images: await read(images), fonts: await read(fonts) };
    const pdf = await document({ ...asked, at }, files);
    if ("refused" in pdf) throw new Failure(hostError(pdf.refused, pdf.message));
    checkFile(this.#setup.files, pdf.length, contentType);
    await quotas.files(pdf.length, () => this.fileBytes());
    const { object } = await putFile(this.files, this.#setup.files, name, to, pdf, {
      content_type: contentType,
      metadata,
    });
    return { object };
  }

  /** Refuses files a compute left: the size and type the app declared, and the room it has. */
  async checkComputed(files: { name: string; size: number }[]): Promise<void> {
    for (const { name, size } of files) checkFile(this.#setup.files, size, typeOfName(name));
    const bytes = files.reduce((sum, { size }) => sum + size, 0);
    await this.#deps.quotas.files(bytes, () => this.fileBytes());
  }

  /** The bytes of every file the app keeps, added up one by one. */
  async fileBytes(): Promise<number> {
    const { files, state } = this.#deps;
    if (files === undefined) return state.blobBytes();
    let bytes = 0;
    for (const { kind, name } of this.#setup.resources) {
      if (kind !== "blob") continue;
      let cursor: string | null = null;
      do {
        const page = await files.list(name, { prefix: "", cursor, limit: 1000 });
        for (const file of page.objects) bytes += file.size;
        cursor = page.cursor;
      } while (cursor !== null);
    }
    return bytes;
  }

  #directory(): DirectorySource {
    return this.#deps.directory?.() ?? { people: {}, teams: {} };
  }

  /** An active person: listed and not disabled, else one `person` gives, else null. */
  #active(id: string): ListedPerson | null {
    const listed = this.#directory().people[id];
    if (listed !== undefined) return listed.disabled ? null : listed;
    const mailbox = this.#deps.person(id);
    if (mailbox === undefined) return null;
    return { kind: "member", teams: [], disabled: false, ...mailbox };
  }

  #view(id: string, p: ListedPerson, withTeams: boolean) {
    return {
      id,
      kind: p.kind,
      name: p.name ?? id,
      avatar: null,
      locale: p.locale ?? null,
      time_zone: p.time_zone ?? null,
      ...(withTeams ? { teams: [...new Set(p.teams)].sort() } : {}),
    };
  }

  #get(input: unknown, withTeams: boolean) {
    const a = operations["people.get"].args.parse(input);
    const ids = [...new Set(a.ids)];
    const people = ids.flatMap((id) => {
      const p = this.#active(id);
      return p === null ? [] : [this.#view(id, p, withTeams)];
    });
    return { people, missing: ids.filter((id) => this.#active(id) === null) };
  }

  /** Every word of the query begins a word of the name, any case; by name then id. */
  #search(input: unknown, withTeams: boolean) {
    const a = operations["people.search"].args.parse(input);
    const words = a.query.toLowerCase().split(/\s+/).filter(Boolean);
    const nameOf = (id: string, p: ListedPerson) => (p.name ?? id).toLowerCase();
    const hits = Object.entries(this.#directory().people)
      .filter(([id, p]) => {
        if (p.disabled) return false;
        if (a.team !== undefined && !p.teams.includes(a.team)) return false;
        const name = nameOf(id, p).split(/\s+/).filter(Boolean);
        return words.every((w) => name.some((n) => n.startsWith(w)));
      })
      .sort(([ia, pa], [ib, pb]) => {
        const na = nameOf(ia, pa);
        const nb = nameOf(ib, pb);
        return na < nb ? -1 : na > nb ? 1 : ia < ib ? -1 : ia > ib ? 1 : 0;
      });
    return { people: hits.slice(0, a.limit).map(([id, p]) => this.#view(id, p, withTeams)) };
  }

  #teams() {
    const { people, teams } = this.#directory();
    const active = Object.values(people).filter((p) => !p.disabled);
    return {
      teams: Object.entries(teams)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([id, t]) => ({
          id,
          name: t.name,
          members: active.filter((p) => p.teams.includes(id)).length,
        })),
    };
  }

  #preferences(op: OpName, person: string, input: unknown) {
    const { state } = this.#deps;
    if (op === "person.preferences.get") {
      const stored = state.preferences(person);
      return { value: stored === null ? null : (JSON.parse(stored) as unknown) };
    }
    const value = operations["person.preferences.put"].args.parse(input).value ?? null;
    if (value === null) {
      state.setPreferences(person, null);
      return {};
    }
    const text = canonicalJson(value);
    if (byteLength(text) > limits.preferences_bytes) {
      throw new Failure(
        hostError(
          "too_large",
          `Preferences hold at most ${limits.preferences_bytes} bytes of JSON.`,
        ),
      );
    }
    state.setPreferences(person, text);
    return {};
  }

  async #notification(input: unknown) {
    const a = operations["notification.send"].args.parse(input);
    if (this.#active(a.person) === null) {
      throw new Failure(
        hostError("precondition_failed", `No person \`${a.person}\` in this organization.`),
      );
    }
    const { person, title, body = null, link = null, by = null, tag = null, message = null } = a;
    const push = a.push && {
      title: a.push.title,
      body: a.push.body ?? null,
      tag: a.push.tag ?? null,
      urgent: a.push.urgent ?? false,
    };
    const id = await this.#deps.notify?.({
      person,
      title,
      body,
      link,
      by,
      tag,
      message,
      ...(push && { push }),
    });
    return id === undefined
      ? { id: this.#deps.nextId("ntf"), status: "captured" }
      : { id, status: "delivered" };
  }

  /** The address the app receives mail at, whole; refused when it is none of the manifest's. */
  #mailbox(box: string): string {
    if (this.#deps.mailbox === undefined)
      throw new Failure(hostError("unavailable", "This host receives no mail."));
    if (!receivedAddresses(this.#setup.mail ?? {}).includes(box))
      throw new Failure(
        hostError(
          "precondition_failed",
          `The app receives no mail at \`${box}\`: add a trigger \`on.mail({ address: "${box}" })\`.`,
        ),
      );
    return this.#deps.mailbox(box);
  }

  #threadAddress(box: string, thread: string): string {
    // Refuses a box the app does not have.
    this.#mailbox(box);
    const secret = this.#deps.state.replySecret(box, thread);
    return this.#deps.mailbox?.(`r-${secret}`) ?? "";
  }

  /**
   * What the door read of a mail for this app. Accepted once it cannot be lost any more: `start`
   * keeps the run of its trigger. `member` finds an active person of the Organization by address.
   */
  async receiveMail(
    mail: IncomingMail,
    {
      member,
      start,
    }: {
      member(email: string): string | undefined;
      start(run: Start): void | Promise<void>;
    },
  ): Promise<MailAnswer> {
    const { state } = this.#deps;
    const refuse = (reason: string, later = false): MailAnswer => ({
      accepted: false,
      later,
      reason,
    });
    const answered = mail.box.startsWith("r-") ? state.repliedTo(mail.box.slice(2)) : null;
    const address = answered?.box ?? mail.box;
    const found = receivedTrigger(this.#setup.mail ?? {}, address);
    if (found === undefined) return refuse("There is no such address.");
    if (this.#setup.integrity === "modified") return refuse("This app is paused.", true);
    const [name, trigger] = found;
    const verified = mail.auth.dmarc === "pass";
    const person = verified ? member(mail.from.email.toLowerCase()) : undefined;
    const reason = refusalOf(mail, trigger, { verified, person }, answered !== null);
    if (reason !== null) return refuse(reason);
    if (trigger.auto_replies === "drop" && isAutomatic(mail)) return { accepted: true };

    const id = receivedId(mail);
    if (state.received(id) === null) {
      const day = 86_400;
      if (state.rateUsed("mail:received") >= MAILS_RECEIVED_A_DAY)
        return refuse("This address received too many mails today.", true);
      state.spendRate("mail:received", 1, day);
    }
    const attachments = [];
    for (const [i, file] of mail.attachments.entries()) {
      const filename = fileNameOf(file.filename, i + 1);
      attachments.push({
        filename,
        contentType: file.contentType,
        size: file.content.length,
        key: await this.#keepAttachment(`mail/${id}/${i + 1}/${filename}`, file),
        ...(file.inlineId === null ? {} : { inlineId: file.inlineId }),
      });
    }
    const input = receivedMail(mail, {
      id,
      receivedAt: this.#deps.now(),
      address,
      verified,
      thread: answered?.thread ?? null,
      person,
      attachments,
    });
    state.addReceived({
      id,
      box: address,
      sender: mail.from.email.toLowerCase(),
      messageId: input.messageId ?? null,
      references: mail.headers["references"] ?? null,
    });
    await start({
      id: crypto.randomUUID(),
      kind: "mail",
      name,
      key: id,
      input: input as unknown as Start["input"],
    });
    return { accepted: true };
  }

  /** Keeps a file of a mail among the app's own; null when the app takes no such file. */
  async #keepAttachment(
    key: string,
    file: IncomingMail["attachments"][number],
  ): Promise<string | null> {
    const store = this.#setup.resources.find((r) => r.kind === "blob");
    if (store === undefined) return null;
    try {
      checkFile(this.#setup.files, file.content.length, file.contentType);
      await this.#deps.quotas.files(file.content.length, () => this.fileBytes());
    } catch (error) {
      if (error instanceof Failure) return null;
      throw error;
    }
    await this.files.put(store.name, {
      key,
      body: file.content,
      contentType: file.contentType,
      metadata: {},
    });
    return key;
  }

  /** What puts an answer in the conversation of the mail received, and stops two robots. */
  #answerHeaders(id: string, actor: Actor): Record<string, string> {
    const { state } = this.#deps;
    const mail = state.received(id);
    if (mail === null) return {};
    const headers: Record<string, string> = {};
    if (mail.messageId !== null && /^<[^\s<>]{1,900}>$/.test(mail.messageId)) {
      headers["In-Reply-To"] = mail.messageId;
      const before = mail.references?.match(/<[^\s<>]+>/g) ?? [];
      const all = [...before.slice(0, 1), ...before.slice(1).slice(-10), mail.messageId];
      while (all.length > 1 && all.join(" ").length > 1900) all.shift();
      headers["References"] = all.join(" ");
    }
    if (actor.kind === "user") return headers;
    const key = `mail:answered:${mail.sender}`;
    const day = 86_400;
    if (state.rateUsed(key) >= AUTO_ANSWERS_A_DAY)
      throw new Failure({
        ...hostError(
          "rate_limited",
          `The app already answered ${AUTO_ANSWERS_A_DAY} mails of this address by itself today.`,
        ),
        retry_after: state.rateWait(key, AUTO_ANSWERS_A_DAY, 1, day),
      });
    state.spendRate(key, 1, day);
    return { ...headers, "Auto-Submitted": "auto-replied" };
  }

  /** The text of an urgent message leaves only when its person did not see the notification. */
  async #sms(call: Call) {
    const a = operations["sms.send"].args.parse(call.args);
    const { text, tag = null, id = this.#deps.nextId("sms") } = a;
    const { parts } = smsParts(text);
    const { notice, phone, sms, smsState } = this.#deps;
    // Sent before, and the answer was lost.
    if (smsState?.(id)) return { id, parts, status: "queued" };
    if (typeof a.to === "string")
      return { id, parts, status: sms?.({ id, to: a.to, text, tag, parts }) ?? "captured" };
    const { person } = a.to;
    if (this.#active(person) === null)
      throw new Failure(
        hostError("precondition_failed", `No person \`${person}\` in this organization.`),
      );
    if (a.message !== undefined && notice !== undefined) {
      const { read } = await notice(person, { id: a.message.id, tag });
      if (read) return { id, parts, status: "skipped" };
      const until = Date.parse(a.message.at) + SMS_WAIT_MS;
      if (a.message.wait && Date.parse(this.#deps.now()) < until)
        return { id, parts, status: "held", retry_at: new Date(until).toISOString() };
    }
    const to = phone === undefined ? person : await phone(person);
    if (to === null) return { id, parts, status: "skipped" };
    return { id, parts, status: sms?.({ id, to, text, tag, parts }) ?? "captured" };
  }

  /** The mail of a message leaves only when its person wants it, and did not see it elsewhere. */
  async #mail(call: Call, actor: Actor) {
    const a = operations["email.send"].args.parse(call.args);
    const to = a.to[0]!;
    const { notice, state } = this.#deps;
    if (a.message !== undefined && "person" in to && notice !== undefined) {
      const { id, at, wait } = a.message;
      if (state.sentMail(a.id, a.idempotency_key) === null) {
        const { mail, read } = await notice(to.person, { id, tag: a.tag ?? null });
        const none = { message_id: a.id ?? id, deduplicated: false };
        if (mail === "never" || (mail === "wait" && read)) return { ...none, status: "skipped" };
        const until = Date.parse(at) + MAIL_WAIT_MS;
        if (mail === "wait" && wait && Date.parse(this.#deps.now()) < until)
          return { ...none, status: "held", retry_at: new Date(until).toISOString() };
      }
    }
    return this.#email(call, actor, a);
  }

  #email(call: Call, actor: Actor, a: z.output<(typeof operations)["email.send"]["args"]>) {
    const { state } = this.#deps;
    const status = this.#deps.mailStatus;
    const known = state.sentMail(a.id, a.idempotency_key);
    if (known !== null) return { message_id: known, deduplicated: true, status };
    const resolve = (r: (typeof a.to)[number]): Mailbox => {
      if ("email" in r) return r;
      const found = this.#active(r.person);
      const person: Mailbox | null =
        found === null
          ? null
          : found.name === undefined
            ? { email: found.email }
            : { email: found.email, name: found.name };
      if (!person) {
        throw new Failure(
          hostError(
            "precondition_failed",
            `No person \`${r.person}\` with an address in this organization.`,
          ),
        );
      }
      return person;
    };
    const to = a.to.map(resolve);
    const cc = (a.cc ?? []).map(resolve);
    const bcc = (a.bcc ?? []).map(resolve);
    const files = (a.attachments ?? []).map((f) => ({
      filename: f.filename,
      content_type: f.content_type,
      content: fromBase64(f.content),
      inline_id: f.inline_id ?? null,
    }));
    const size =
      byteLength(a.subject) +
      byteLength(a.text ?? "") +
      byteLength(a.html ?? "") +
      files.reduce((sum, f) => sum + f.content.length, 0);
    if (size > limits.email_bytes) {
      throw new Failure(
        hostError("too_large", `A mail holds at most ${limits.email_bytes} bytes.`),
      );
    }
    // A host that receives no mail has one address to send from, and no answer to expect.
    const from: Mailbox = {
      ...this.#deps.sender(this.#setup.app.id, a.from_name),
      ...(a.from !== undefined && this.#deps.mailbox !== undefined
        ? { email: this.#mailbox(a.from) }
        : {}),
    };
    const [only, ...others] = receivedAddresses(this.#setup.mail ?? {});
    const box = a.from ?? (others.length === 0 ? only : undefined);
    const threaded =
      a.thread !== undefined && box !== undefined && this.#deps.mailbox !== undefined;
    const headers = a.in_reply_to === undefined ? {} : this.#answerHeaders(a.in_reply_to, actor);
    this.#deps.quotas.take("mail_recipients", to.length + cc.length + bcc.length);
    const id = a.id ?? this.#deps.nextId("eml");
    this.#deps.mail({
      message_id: id,
      at: this.#deps.now(),
      from,
      to,
      cc,
      bcc,
      reply_to: a.reply_to ?? (threaded ? { email: this.#threadAddress(box, a.thread!) } : null),
      subject: a.subject,
      text: a.text ?? null,
      html: a.html ?? null,
      attachments: files,
      tag: a.tag ?? null,
      headers,
      request_id: call.ctx?.request_id ?? null,
      actor,
    });
    // Once taken: a mail the host refused (its daily limit) can be sent again under its key.
    const asked = [...a.to, ...(a.cc ?? []), ...(a.bcc ?? [])];
    state.addMail(
      {
        id,
        key: a.idempotency_key ?? null,
        subject: a.subject,
        tag: a.tag ?? null,
        thread: a.thread ?? null,
      },
      [...to, ...cc, ...bcc].map(({ email }, i) => {
        const as = asked[i];
        return { email, person: as !== undefined && "person" in as ? as.person : null };
      }),
      status,
    );
    return { message_id: id, deduplicated: false, status };
  }

  /**
   * Writes to the audit log a change the runtime made for this app outside a call: a person
   * setting their own secret in their account (`account.secrets.set`), never its value.
   */
  note(op: string, resource: string | null, by: Actor): void {
    this.#record({ op, resource, args: {} } as unknown as Call, "allow", null, by, undefined, null);
  }

  #record(
    call: Call,
    decision: "allow" | "deny",
    reason: string | null,
    actor: Actor,
    resource: Resource | undefined,
    permission: string | null,
    details?: string,
    domain: string | null = resource?.data_domain ?? null,
  ) {
    const { audit } = this.#deps;
    const body = {
      seq: audit.nextSeq(),
      at: this.#deps.now(),
      app_id: this.#setup.app.id,
      app_version: this.#setup.app.version,
      op: call.op,
      resource: call.resource,
      decision,
      reason,
      actor,
      request_id: call.ctx?.request_id ?? null,
      data_domain: domain,
      permission,
      ...(details === undefined ? {} : { details }),
      prev_hash: audit.lastHash(),
    };
    audit.append({ ...body, hash: sha256(canonicalJson(body)) });
  }
}
