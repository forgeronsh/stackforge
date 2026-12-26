import {
  RecordingHeader,
  type AuditEvent,
  type ComputeAnswer,
  type HostReply,
  type QuotaName,
  type QuotaView,
} from "@stackforge/contracts/host-api";
import type { MailTrigger } from "@stackforge/contracts/manifest";
import {
  answerFile,
  aiLines,
  checkFile,
  AppDatabase,
  Guests,
  invitationMail,
  Host,
  HostState,
  MAIL_BLOCKED,
  MAIL_NOBODY,
  Quotas,
  Telemetry,
  WORK_DATABASE,
  WorkStore,
  localDatabases,
  recordedAi,
  mailBlocks,
  mailRuns,
  recordedBridge,
  recordedDatabase,
  recordedOutside,
  recordedWebhooks,
  scalar,
  typeOfName,
  type Actor,
  type Ticketed,
  type BridgeEvent,
  type LeasedCompute,
  type FileLimits,
  type FileUrlGrant,
  type HostDeps,
  type HostSetup,
  type IncomingMail,
  type MailAnswer,
  type Mailbox,
  type MailNews,
  type OutgoingChat,
  type OutgoingSms,
  type SmsState,
  type MailChoice,
  type OutgoingNotification,
  type Retention,
  type HoldReason,
  holdPeople,
  holdRow,
  releaseRow,
  recordedAgreement,
  retentionOf,
  setRetention,
  type SqlDriver,
} from "@stackforge/host-core";
import { writeHere } from "@stackforge/host-core/documents";
import { resizeHere } from "@stackforge/host-core/images";
import type { Json } from "@stackforge/contracts/realtime";
import type { z } from "zod";

import { Faults } from "./faults.ts";
import { memorySqlite } from "./sqlite.ts";

export type { Mailbox } from "@stackforge/host-core";

/** A mail a host kept instead of sending it: the development outbox. */
export interface CapturedMail {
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
  attachments: { filename: string; content_type: string; size: number; inline_id: string | null }[];
  tag: string | null;
  headers: Record<string, string>;
  request_id: string | null;
  actor: Actor;
}

/** What a script would leave: its `output.json`, and its files by name. */
export type ComputeRun = (
  asked: LeasedCompute,
  files: Record<string, Uint8Array>,
) => Promise<{ output: Json; files: Record<string, Uint8Array> }>;

/** The quotas of one app, as an admin reads and sets them. */
export interface AppQuotas {
  read(): Promise<QuotaView[]>;
  set(name: QuotaName, limit: number | null): void;
}

/** What the databases take together, free pages left out. */
const sizeOf = (drivers: SqlDriver[]): number =>
  drivers.reduce((sum, driver) => {
    const pragma = (name: string) => Number(scalar(driver.exec(`PRAGMA ${name}`)));
    return sum + (pragma("page_count") - pragma("freelist_count")) * pragma("page_size");
  }, 0);

const bytesOf = async (body: ReadableStream | null): Promise<Uint8Array> =>
  new Uint8Array(await new Response(body).arrayBuffer());

/** The address a development host sends from; on Forgeron Cloud, the Organization's own. */
export const devSender = (appId: string): string => `${appId}@apps.localhost`;
const devMailbox = (appId: string, box: string): string => `${box}.${devSender(appId)}`;

/**
 * An in-memory host that answers host-api/1 calls exactly as the Rust host must: the same order
 * of checks, the same errors, the same audit. It is host-core, the code of the cloud hosts, on
 * SQLite in memory with the fixed clock, tickets and secrets of a recording header. Tests of app
 * code use it instead of a real host, and the recordings of fixtures/host-api/ replay against it.
 */
/** The public address of an app under test. */
const PUBLIC_ORIGIN = "https://app-public.test";

export class HostFake {
  readonly audit: AuditEvent[] = [];
  /** Every mail sent, oldest first: a fake host never sends, it keeps them. */
  readonly outbox: CapturedMail[] = [];
  /** Every notification sent, oldest first. */
  readonly notifications: (OutgoingNotification & { id: string; at: string })[] = [];
  /** When the mails of the messages leave: by person, or by person and message (`lea late`). */
  readonly mailChoices = new Map<string, MailChoice>();
  /** Whether the devices of a person show the pushes, by person, or by person and message. */
  readonly pushChoices = new Map<string, "on" | "off">();
  /** The notifications their person saw. */
  readonly #read = new Set<string>();
  /** What the devices show, in the order it was sent; `at` is when they do. */
  readonly #pushes: { of: HostFake["notifications"][number]; at: number }[] = [];
  /** The person opens their inbox: every notification there is read. */
  readInbox(person: string): void {
    for (const n of this.notifications)
      if (n.person === person && n.message !== null) this.#read.add(`${person} ${n.message}`);
    const now = Date.parse(this.#now());
    for (let i = this.#pushes.length - 1; i >= 0; i -= 1)
      if (this.#pushes[i]!.of.person === person && this.#pushes[i]!.at > now)
        this.#pushes.splice(i, 1);
  }
  /** What the devices of the people show by now: a push waits a minute, unless it is urgent. */
  get pushes() {
    const now = Date.parse(this.#now());
    return this.#pushes
      .filter(({ at }) => at <= now)
      .map(({ of: { id, person, tag, link, push }, at }) => ({
        ...push!,
        id,
        person,
        message: tag,
        link,
        at: new Date(at).toISOString(),
      }));
  }
  /** Every message posted in a chat tool, oldest first. */
  readonly chats: (OutgoingChat & { at: string })[] = [];
  /** Every text message sent, oldest first; `to` is the id of a person the app wrote to. */
  readonly texts: (OutgoingSms & { at: string })[] = [];
  readonly #smsStates = new Map<string, SmsState>();
  /** What the provider would say of a text message later. */
  smsNews(id: string, status: SmsState["status"], reason: string | null = null): void {
    const state = this.#smsStates.get(id);
    if (state !== undefined) this.#smsStates.set(id, { ...state, status, reason });
  }
  /** Every realtime message the app published, oldest first, whoever was connected. */
  readonly published: { channel: string; key: string | null; event: string; data: unknown }[] = [];
  /** Every event the app told the others of, oldest first. */
  readonly told: BridgeEvent[] = [];
  /** What the host keeps of the runs: `telemetry.search(...)` reads what the app logged. */
  readonly telemetry: Telemetry;
  /** Says what became of a mail of the outbox, as the provider of a real host does. */
  readonly mailNews: (id: string, news: MailNews) => number;
  /** Hands the app a mail, as the door of a real host does with one that came from outside. */
  readonly receiveMail: (mail: IncomingMail) => Promise<MailAnswer>;
  /** The guests of the app, when its header lets it have some. */
  readonly guests: Guests;
  /** What the app may use (the header's `quotas`), and what it used. */
  readonly quotas: AppQuotas;
  /** The failures a test asks for: `host.faults.add("email.send", { times: 2 })`. */
  readonly faults = new Faults();
  readonly #host: Host;
  /** The addresses that sent a mail back: the next ones do not leave for them. */
  readonly #blocked = new Set<string>();
  readonly #heldPeople = new Map<string, HoldReason>();
  /** The database that keeps the app's runs, beside its tables. */
  #work: SqlDriver | undefined;
  #runs: WorkStore | undefined;
  readonly #files: FileLimits | undefined;
  readonly #now: () => string;
  /** Tickets issued by `ticket`, beside the header's. */
  readonly #tickets = new Map<string, Ticketed>();
  /** The request ids the test itself calls the host with. */
  readonly #own: ReadonlySet<string>;

  /**
   * `person` answers for the people the header does not list: testApp gives every person an
   * address, so that an app's test needs no directory. The recordings list them all.
   */
  constructor(
    header: z.input<typeof RecordingHeader>,
    options: {
      person?: (id: string) => Mailbox | undefined;
      /** The person an address of `person` belongs to. */
      personAt?: (email: string) => string | undefined;
      /** The host's clock; absent, the header's fixed instant. */
      now?: () => string;
      /** The server side of the Administration ops: an `OrgFake`'s `admin`. */
      admin?: (op: string, args: unknown, by: string) => unknown;
      /** The size and types of files the app declared, as the manifest's `resources.blob`. */
      files?: FileLimits;
      /** The triggers of its mails, by name (`mail` of the manifest). */
      mail?: Readonly<Record<string, MailTrigger>>;
      /** The manifest's `bridges.consumes`, and who answers the calls (Bridges v1). */
      bridges?: HostSetup["bridges"];
      bridge?: HostDeps["bridge"];
      /** The names of the events the app publishes; absent, the header's. */
      publishes?: string[];
      /** Signs the addresses of `blob.url`; absent, the fake hands out none. */
      fileUrl?: HostDeps["fileUrl"];
      /** Answers the calls outside (`http.fetch`); absent, what the header's `outside` says. */
      outside?: HostDeps["outside"];
      /** Runs the statements of the connectors to a database; absent, each says what it got. */
      database?: HostDeps["database"];
      /** Serves the models (`ai.*`); absent, what the header's `ai` says. */
      ai?: HostDeps["ai"];
      /** Who joined the app's channels; absent, nobody is connected. */
      realtime?: HostDeps["realtime"];
      /** The Vault; absent, the header's `secrets` and `person_secrets`. */
      secret?: HostDeps["secret"];
      /** Where the connectors lead; absent, the header's connections. */
      connection?: NonNullable<HostDeps["connection"]>;
      /** The events that may leave, and who listens to them; absent, what the header says. */
      leaving?: readonly string[];
      /** The computes the app declares: whoever holds the fake runs them (`runs.leaseComputes`). */
      computes?: readonly string[];
      webhooks?: NonNullable<HostDeps["webhooks"]>;
      /** What was given to its settings and flags; absent, the header's `settings`. */
      settings?: NonNullable<HostDeps["settings"]>;
      /** The request ids of the test itself, whose calls no simulated failure touches. */
      own?: readonly string[];
    } = {},
  ) {
    this.#own = new Set(options.own);
    const h = RecordingHeader.parse(header);
    this.#files = options.files;
    const now = options.now ?? (() => h.now);
    this.#now = now;
    const person = options.person ?? (() => undefined);
    let counter = 0;
    const nextId = (prefix: string) => {
      counter += 1;
      return `${prefix}_${String(counter).padStart(4, "0")}`;
    };
    const databases = new Map<string, AppDatabase>();
    const drivers: SqlDriver[] = [];
    const full = h.quotas.database_bytes;
    const room =
      full === undefined ? null : { size: () => sizeOf(drivers), max: full, limit: full };
    for (const resource of h.resources) {
      if (resource.kind !== "database") continue;
      const driver = memorySqlite();
      if (resource.name === WORK_DATABASE) this.#work = driver;
      AppDatabase.migrate(driver, resource.migrations ?? [], resource.history, resource.retain);
      drivers.push(driver);
      databases.set(
        resource.name,
        new AppDatabase(driver, resource.data_mode === "read", undefined, room),
      );
    }
    const audit = this.audit;
    const store = memorySqlite();
    this.telemetry = new Telemetry({
      sql: store,
      now: () => Date.parse(now()),
      version: () => h.app.version,
    });
    const state = new HostState(store, { now, nextId });
    const quotas = new Quotas({
      sql: store,
      state,
      now: () => Date.parse(now()),
      ceilings: h.quotas,
    });
    this.guests = new Guests(store, () => Math.floor(Date.parse(now()) / 1000));
    const invite = (to: string, path: string) => {
      const box = { email: devSender(h.app.id), name: h.app.id };
      this.outbox.push({
        ...{
          message_id: nextId("eml"),
          at: now(),
          from: box,
          to: [{ email: to }],
          cc: [],
          bcc: [],
        },
        ...invitationMail(h.app.id, `${PUBLIC_ORIGIN}${path}`),
        ...{ reply_to: null, html: null, attachments: [], tag: "guest-invitation", headers: {} },
        ...{ request_id: null, actor: { kind: "none", id: null } },
      });
    };
    this.#host = new Host(
      {
        app: h.app,
        hostVersion: "0.0.0-fake",
        resources: h.resources,
        agreements: h.agreements,
        enclave: h.enclave,
        grants: h.grants,
        integrity: h.integrity,
        ...(options.files === undefined ? {} : { files: options.files }),
        network: h.network,
        bridges: options.bridges ?? h.bridges,
        publishes: options.publishes ?? Object.keys(h.publishes),
        leaving: options.leaving ?? h.leaving,
        mail: options.mail ?? {},
        computes: options.computes ?? h.computes,
      },
      {
        state,
        quotas,
        telemetry: this.telemetry,
        ...(options.fileUrl === undefined ? {} : { fileUrl: options.fileUrl }),
        picture: async (file, ask) => resizeHere(await file.read(), ask),
        document: writeHere,
        databases: localDatabases(databases, now),
        enclave: {
          key: () => new Uint8Array(32).fill(7),
          agreement: recordedAgreement(h.enclave, h.agreements),
        },
        audit: {
          lastHash: () => audit.at(-1)?.hash ?? null,
          nextSeq: () => audit.length,
          append: (event) => audit.push(event),
        },
        now,
        nextId,
        // The test's own reads and writes are not the app's: nothing makes them fail.
        around: (call, run) =>
          call.request_id !== null && this.#own.has(call.request_id)
            ? run()
            : this.faults.around(call, run),
        actor: (ticket) => h.tickets[ticket] ?? this.#tickets.get(ticket),
        secret:
          options.secret ??
          ((name, person) =>
            person === undefined ? h.secrets[name] : h.person_secrets[person]?.[name]),
        connection:
          options.connection ??
          ((name, person) =>
            person === null ? h.connections[name] : h.person_connections[person]?.[name]),
        settings: () => options.settings?.() ?? h.settings,
        person,
        directory: () => ({ people: h.people, teams: h.teams }),
        sender: (appId, fromName) => ({ email: devSender(appId), name: fromName ?? appId }),
        mailbox: (box) => devMailbox(h.app.id, box),
        mailStatus: "captured",
        ...(options.admin === undefined ? {} : { admin: options.admin }),
        bridge: options.bridge ?? recordedBridge(h.providers),
        publish: (event) => {
          this.told.push(event);
          return h.publishes[event.name] ?? 0;
        },
        ai:
          options.ai ?? (h.ai === undefined ? undefined : recordedAi(store, h.ai, { now, nextId })),
        outside: options.outside ?? recordedOutside(h.outside),
        webhooks: options.webhooks ?? recordedWebhooks(h.webhooks_out),
        ...(h.guests === undefined
          ? {}
          : { guests: { known: this.guests, mail: invite, origin: () => PUBLIC_ORIGIN } }),
        database: options.database ?? recordedDatabase,
        realtime: (channel, key, event, data) => {
          this.published.push({ channel, key: key ?? null, event, data });
          return options.realtime?.(channel, key, event, data) ?? 0;
        },
        notice: (who, { id, tag }) => ({
          mail:
            (tag === null ? undefined : this.mailChoices.get(`${who} ${tag}`)) ??
            this.mailChoices.get(who) ??
            "wait",
          read: this.#read.has(`${who} ${id}`),
        }),
        notify: (n) => {
          const id = nextId("ntf");
          const kept = { ...n, id, at: now() };
          this.notifications.push(kept);
          const choice =
            this.pushChoices.get(`${n.person} ${n.tag}`) ?? this.pushChoices.get(n.person);
          if (n.push !== undefined && choice !== "off")
            this.#pushes.push({ of: kept, at: Date.parse(kept.at) + (n.push.urgent ? 0 : 60_000) });
          return id;
        },
        chat: (message) => {
          if (!this.chats.some((c) => c.id === message.id))
            this.chats.push({ ...message, at: now() });
          return "captured";
        },
        sms: (message) => {
          const { id, tag } = message;
          this.texts.push({ ...message, at: now() });
          this.#smsStates.set(id, { id, tag, at: now(), status: "sent", reason: null });
          return "captured";
        },
        smsState: (id) => this.#smsStates.get(id) ?? null,
        mail: (m) =>
          this.outbox.push({
            ...m,
            attachments: m.attachments.map((f) => ({
              filename: f.filename,
              content_type: f.content_type,
              size: f.content.length,
              inline_id: f.inline_id,
            })),
          }),
      },
    );
    this.mailNews = (id, news) => {
      const changes = state.mailChanges(id, news);
      if (mailBlocks(news.status)) for (const { email } of changes) this.#blocked.add(email);
      const runs = mailRuns(options.mail ?? {}, changes);
      if (runs.length > 0) this.runs.start(runs, Date.parse(now()));
      state.noteMail(changes);
      return changes.length;
    };
    this.receiveMail = (mail) =>
      this.#host.receiveMail(mail, {
        member: (email) =>
          Object.entries(h.people).find(
            ([, p]) => !p.disabled && p.email.toLowerCase() === email,
          )?.[0] ?? options.personAt?.(email),
        start: (run) => this.runs.start([run], Date.parse(now())),
      });
    this.quotas = {
      read: () => quotas.view(sizeOf(drivers), () => this.#host.fileBytes()),
      set: (name, limit) => quotas.set(name, limit),
    };
  }

  /**
   * Issues a ticket for an actor, as a front door does for each request: the calls that carry
   * it act for that person or job (testApp gives one to each call).
   */
  ticket(actor: { kind: "user" | "job" | "app"; id: string; hops?: number }): string {
    const ticket = `tkt_${actor.kind}_${actor.id}${actor.hops ? `_${actor.hops}` : ""}`;
    this.#tickets.set(ticket, actor);
    return ticket;
  }

  /**
   * Answers a request made at the address of a file (`blob.url`, `blob.upload`), as the front
   * door does once it has checked the token: `grant` is what the address was signed for.
   */
  file(request: Request, grant: FileUrlGrant): Promise<Response> {
    const { uploads, files } = this.#host;
    const { resource, key, upload } = grant;
    const limits = this.#files;
    return answerFile(
      request,
      {
        method: grant.method,
        ...(grant.contentType === undefined ? {} : { contentType: grant.contentType }),
        ...(grant.filename === undefined ? {} : { filename: grant.filename }),
        ...(limits === undefined ? {} : { limits }),
      },
      {
        head: () => files.head(resource, key),
        read: async (etag, range) => {
          const found = await files.get(resource, key, range);
          return found?.info.etag === etag ? new Uint8Array(found.body) : null;
        },
        write: async (body, _size, contentType) => {
          const saved = await files.put(resource, {
            key,
            body: await bytesOf(body),
            contentType: contentType ?? null,
            metadata: {},
          });
          // Without a condition, a write is never refused.
          return saved!;
        },
        ...(upload === undefined
          ? {}
          : {
              upload: {
                status: async () => uploads.status(upload),
                part: async (part, size, body) => {
                  uploads.expect(upload, part, size);
                  return uploads.part(resource, upload, part, await bytesOf(body));
                },
                complete: () => uploads.complete(upload),
                abort: () => uploads.abort(upload),
              },
            }),
      },
    );
  }

  /**
   * The runs of the app: its events, timers and crons. The fake keeps them and hands over none by
   * itself: the clock of `testApp` does.
   */
  get runs(): WorkStore {
    if (this.#work === undefined) throw new TypeError("This host has no database to keep runs.");
    return (this.#runs ??= new WorkStore(this.#work));
  }

  /** How long the tables keep their rows, as an admin reads and sets it. */
  get retention(): {
    list(): Retention[];
    set(table: string, days: number | null | "declared"): number | null;
  } {
    const driver = this.#work;
    if (driver === undefined) throw new TypeError("This host has no database.");
    const now = Date.parse(this.#now());
    return {
      list: () => retentionOf(driver, now),
      set: (table, days) => setRetention(driver, table, days, { now, sure: true }),
    };
  }

  /** Holds a row, or a person, as an admin does; gives what ends it. Throws when there is no such row. */
  hold(what: { table: string; row: string } | { person: string }, why: string): () => void {
    const driver = this.#work;
    if (driver === undefined) throw new TypeError("This host has no database.");
    const reason: HoldReason = { why, at: this.#now(), by: "admin" };
    if ("person" in what) {
      const held = this.#heldPeople;
      held.set(what.person, reason);
      const tell = () =>
        driver.transaction(() =>
          holdPeople(
            driver,
            [...held].map(([person, given]) => ({ person, ...given })),
          ),
        );
      tell();
      return () => {
        held.delete(what.person);
        tell();
      };
    }
    if (!driver.transaction(() => holdRow(driver, { ...what, ...reason })))
      throw new TypeError(`\`${what.table}\` has no row \`${what.row}\`.`);
    return () => void driver.transaction(() => releaseRow(driver, what.table, what.row));
  }

  /**
   * Does the computes that are due, as `run` says, and says how many there were. The files are
   * those of the app; what `run` throws is a script that failed.
   */
  async compute(run: ComputeRun): Promise<number> {
    const now = () => Date.parse(this.#now());
    const due = this.runs.leaseComputes(now());
    for (const one of due) {
      let answer: ComputeAnswer;
      try {
        answer = await this.#computed(one, run);
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        answer = { status: "failed", error: why, log: "" };
      }
      this.runs.endCompute(one, answer, now());
    }
    return due.length;
  }

  async #computed(one: LeasedCompute, run: ComputeRun): Promise<ComputeAnswer> {
    const { files } = this.#host;
    const given: Record<string, Uint8Array> = {};
    for (const [name, key] of Object.entries(one.files)) {
      const found = await files.get(WORK_DATABASE, key);
      if (found === null) throw new Error(`The file \`${key}\` does not exist.`);
      given[name] = found.body;
    }
    const left = await run(one, given);
    const saved = Object.entries(one.save).map(([name, key]) => {
      const body = left.files[name];
      if (body === undefined) throw new Error(`it left no \`${name}\``);
      checkFile(this.#files, body.length, typeOfName(name));
      return { name, file: { key, body, contentType: typeOfName(name), metadata: {} } };
    });
    // All of them, or none.
    for (const { file } of saved) await files.put(WORK_DATABASE, file);
    const sizes = saved.map(({ name, file }) => [name, file.body.length]);
    return { status: "done", output: left.output, files: Object.fromEntries(sizes) };
  }

  /** Answers one call. Never rejects for a refusal: every failure is a HostReply. */
  async call(input: unknown): Promise<HostReply> {
    const before = this.outbox.length;
    const reply = await this.#host.call(input);
    if (this.#blocked.size > 0) for (const mail of this.outbox.slice(before)) this.#hold(mail);
    return reply;
  }

  /** What a host that sends does of a mail to an address that sent one back. */
  #hold({ message_id: id, to, cc, bcc }: CapturedMail): void {
    const all = [...to, ...cc, ...bcc].map((box) => box.email.toLowerCase());
    for (const email of all)
      if (this.#blocked.has(email))
        this.mailNews(id, { status: "blocked", email, reason: MAIL_BLOCKED });
    if (to.every((box) => this.#blocked.has(box.email.toLowerCase())))
      this.mailNews(id, { status: "failed", reason: MAIL_NOBODY });
  }

  /** The streaming form of a call: its events, then its reply, one JSON object per line. */
  stream(input: unknown): ReadableStream<Uint8Array> {
    return aiLines((listener) => this.#host.call(input, listener));
  }
}
