/**
 * Forgeron Cloud's hosts on Durable Objects (D-044): an App Host per installed app, which runs
 * host-core on its own SQLite, and a Database object per database resource, so that the SQL of
 * an app never reaches the host's tables. The platform worker exports these classes.
 */
import { instanceHeader, actorHeader, type Outsider, type PersonAbout } from "./actor.ts";
import { euStub, euStubOf } from "./jurisdiction.ts";
import { connect } from "cloudflare:sockets";
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import type { Agreement, AgentCall } from "@stackforge/host-core";
import {
  type Connection,
  hostError,
  type AuditEvent,
  type ErrorGroup,
  type QuotaName,
  type QuotaView,
  type MetricsFilter,
  type MetricsView,
  type RunDetail,
  type RunFilter,
  type RunPage,
  type HostError,
  type HostReply,
  type OpArgs,
  type RecordingHeader,
  type PersonAsk,
  PersonAskReply,
  RunReplayReply,
  type ComputeAnswer,
  type OpResult,
  type AiModelInfo,
  type GivenSetting,
} from "@stackforge/contracts/host-api";
import {
  importTicketKey,
  issueTicket,
  verifyTicket,
  type TicketClaims,
} from "@stackforge/contracts/trust";
import type { Webhook } from "@stackforge/contracts/manifest";
import {
  aiGateway,
  aiLines,
  type AiRequest,
  type AiReservation,
  type AiService,
  type GatewayOptions,
  recordedAi,
  recordedWebhooks,
  AppDatabase,
  dropSearch,
  isSearchTable,
  dropHistory,
  cutAudit,
  enclaveKey,
  eraseAgain,
  type Erased,
  erasedRows,
  HOST_TABLES,
  type HistoryRules,
  keepFields,
  keepHistory,
  keepRetention,
  recordedAgreement,
  dropHolds,
  heldRows,
  holdPeople,
  holdRow,
  keepHolds,
  type PersonHold,
  putHolds,
  releaseRow,
  type RowHold,
  type SavedHolds,
  type SqlDriver,
  savedHolds,
  putRetention,
  type RetainRules,
  type Retention,
  retentionOf,
  type SavedRetention,
  savedRetention,
  setRetention,
  newRevisions,
  type Revisions,
  fromBase64,
  toBase64,
  Failure,
  Host,
  HostState,
  mailBlocks,
  mailRuns,
  receivedAddresses,
  type IncomingMail,
  type MailAnswer,
  type MailLogLine,
  type MailNews,
  type Start,
  bridgeRuns,
  type BridgeEvent,
  type ConsumerBridges,
  type Ticketed,
  type WebhookTarget,
  type WebhookTargets,
  type WebhookTry,
  receiveWebhook,
  type Delivery,
  type Received,
  PARALLEL_RUNS,
  WORK_DATABASE,
  WorkStore,
  type Attempt,
  type ComputeTry,
  type LeasedCompute,
  type LeasedRun,
  type Member,
  type RunOutcome,
  type DueMessage,
  isUploadTable,
  outsideFetch,
  type Assurance,
  type BridgeAnswer,
  type BridgeCall,
  type CronFire,
  type CronJob,
  Databases,
  type DatabaseRoom,
  type DatabaseAccess,
  type FileInfo,
  type MessageNotice,
  type OutgoingNotification,
  type HostDeps,
  type HostSetup,
  type ListedPerson,
  type Outside,
  GUEST_SIGN_IN_TABLES,
  Guests,
  invitationMail,
  EMBED_TABLE,
  embedSites,
  QUOTA_TABLE,
  setEmbedSites,
  Quotas,
  type SentPart,
  type UploadState,
  TELEMETRY_TABLES,
  Telemetry,
  type QuotaLimits,
  follows,
  runOfPath,
  stepsAtRest,
  type RunEnd,
  type RunStart,
  withLegacyFiles,
  chatBody,
  chatTool,
  type ChatTool,
} from "@stackforge/host-core";

import type {
  Compute,
  ConsumedBridge,
  GuestRules,
  MailTrigger,
  ProvidedBridges,
} from "@stackforge/contracts/manifest";
import { REALTIME_PATH, type RealtimeChannelRule } from "@stackforge/contracts/realtime";
import { RealtimeHub } from "@stackforge/host-core";

import type { AdminReply, BlockedAddress } from "./admin.ts";
import {
  JOINED_TABLE,
  PING,
  PONG,
  allowed,
  attach,
  personOf,
  socketPeers,
  type SocketPeer,
} from "./realtime.ts";
import {
  dropOrder,
  dumpSlices,
  dumpTables,
  insertRows,
  loadTables,
  sliceTables,
  type SliceMark,
  type TableDump,
} from "./dump.ts";
import { BackupParts, type BackupStore, type SavedTables } from "./backup.ts";
import {
  APPROVE_PATH,
  appOrigin,
  consoleDomainOf,
  defaultAddress,
  networkOf,
  publicOrigin,
  orgOrigin,
  type Domains,
} from "./address.ts";
import { FILE_URL_PATH, signFileUrl, type UploadAnswer } from "./file-url.ts";
import type { Loader } from "./loader.ts";
import { documents } from "./documents.ts";
import { pictures } from "./pictures.ts";
import { backUpFiles, prefixOf, restoreFiles, r2FileStore, type BackedUpFile } from "./files.ts";
import {
  computeBox,
  driveCompute,
  PARALLEL_COMPUTES,
  type ComputeBindings,
} from "./compute-driver.ts";
import type { PlatformMail } from "./http.ts";
import { PROOF_MAX, Proofs, type ProofGiven } from "./proof.ts";
import { CLOUD_QUOTAS, UNLIMITED_APPS } from "./quotas.ts";
import { needsMailCode } from "./mail-address.ts";
import {
  ChatQueue,
  chatSecret,
  isChatTable,
  postChat,
  type ChatLogLine,
  type ChatPost,
} from "./chat-queue.ts";
import {
  SmsQueue,
  askProvider,
  isSmsTable,
  type SmsAsk,
  type SmsLogLine,
  type SmsRoute,
} from "./sms-queue.ts";
import { MailQueue, isMailTable, type AppMailer } from "./mail-queue.ts";
import {
  SmtpError,
  type MailConnect,
  type MailSender,
  type MailSocket,
  type SmtpStep,
} from "./smtp.ts";
import { MAIL_PASSWORD, smtpMailer } from "./smtp-mailer.ts";
import { socketTo } from "./sockets.ts";
import { durableSql } from "./sql.ts";

/** The bindings the platform worker gives its hosts. */
export interface HostBindings extends ComputeBindings {
  SF_APP_HOST: DurableObjectNamespace<AppHostObject>;
  SF_DATABASE: DurableObjectNamespace<DatabaseObject>;
  /** The European bucket of the apps' files (`blob.*`); absent, an App Host keeps them in its SQLite. */
  SF_BLOB_BUCKET?: R2Bucket;
  /** Loads the workers that make pictures smaller and write PDFs; absent, neither is done. */
  SF_LOADER?: Loader;
  /** The domain Organizations live under, and the platform secret that signs file addresses. */
  SF_DOMAIN?: string;
  /** The console's domain, where it is not the Organizations'. */
  SF_CONSOLE_DOMAIN?: string;
  /** The domains the Organizations were under before, with commas between them. */
  SF_FORMER_DOMAINS?: string;
  SF_BACKUP_KEY?: string;
  /** The Organization's Org Host, which serves the directory of people and teams. */
  SF_ORG_HOST?: DurableObjectNamespace<DirectoryHost>;
}

/** The platform's domains, as its bindings say them; `null` on a server without one. */
export function domainsOf(env: HostBindings): Domains | null {
  if (env.SF_DOMAIN === undefined) return null;
  const formerDomains = (env.SF_FORMER_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim())
    .filter((d) => d !== "");
  return {
    domain: env.SF_DOMAIN,
    ...(env.SF_CONSOLE_DOMAIN === undefined ? {} : { consoleDomain: env.SF_CONSOLE_DOMAIN }),
    formerDomains,
  };
}

/** Every domain of the platform: what an app never reaches from inside. */
export function ownDomainsOf(env: HostBindings): string[] {
  const domains = domainsOf(env);
  return domains === null
    ? []
    : [domains.domain, consoleDomainOf(domains), ...(domains.formerDomains ?? [])];
}

/** What an App Host reads of its Org Host. */
interface DirectoryHost extends DurableObject {
  directory(app: string): Promise<{
    people: Record<string, ListedPerson>;
    teams: Record<string, { name: string }>;
    /** What was given to its settings and flags (`GivenSetting[]`, in JSON). */
    settings: string;
    /** What the Organization agreed to for its Enclave fields, by data domain. */
    agreements?: Record<string, Agreement>;
  }>;
  /** Why a version of the app may not run any more (revoked since, or expired); else `null`. */
  goneVersion(app: string, digest: string): Promise<string | null>;
  /** An Administration op for a person, asked by the host of the app `caller`. */
  admin(op: string, args: unknown, by: string, caller: string): Promise<AdminReply>;
  /** A value of the Organization's Vault for the app: its own, or a person's. */
  connectionOf(
    app: string,
    name: string,
    person: string | null,
    stale?: string,
  ): Promise<Outcome<Connection | null>>;
  callAgent(name: string, call: AgentCall): Promise<Outcome<object>>;
  secretValue(app: string, name: string, person: string | null): Promise<string | undefined>;
  /** The models of the Organization's AI, and what a call may spend there (its book). */
  aiModels(): Promise<AiModelInfo[]>;
  aiReserve(request: AiRequest): Promise<Outcome<AiReservation>>;
  aiSettle(id: string, real: AiSpent): Promise<void>;
  /** Leaves a notification of the app in a person's inbox; returns its id. */
  notify(app: string, notification: OutgoingNotification): Promise<string>;
  notice(
    app: string,
    person: string,
    message: { id: string; tag: string | null },
  ): Promise<MessageNotice>;
  /** What the app may send text messages with; null when no account is connected. */
  smsRoute(app: string): Promise<SmsRoute | null>;
  /** The number a person gave and proved. */
  phoneOf(person: string): Promise<string | null>;
  /** Tells the admins that an app has used most of a quota. */
  quotaNearlyUsed(app: string, name: QuotaName, used: number, limit: number): Promise<void>;
  /** Those of these addresses no app of the Organization writes to any more. */
  blockedMail(emails: string[]): Promise<string[]>;
  blockMail(blocked: Omit<BlockedAddress, "at">): Promise<void>;
  /** The addresses the webhooks of an app go to (`WebhookTargets` of the host). */
  webhooksFor(app: string, event: string): Promise<string[]>;
  webhookTarget(app: string, id: string, event: string): Promise<WebhookTarget | null>;
  webhookTried(app: string, id: string, tried: WebhookTry): Promise<void>;
  /** The person who has this address. */
  memberByEmail(email: string): Promise<{ id: string; disabled: boolean } | null>;
  /** Where a bridge call of the app `from` goes (Bridges v1). */
  bridgeTarget(
    from: string,
    consumed: ConsumedBridge,
    person: string | null,
    session: { session: string; assurance: Assurance } | null,
  ): Promise<BridgeRoute>;
  /** The apps that may be told of the event `name` of the app `from`. */
  bridgeSubscribers(from: string, name: string): Promise<BridgeSubscribers>;
}

/** What a call to a model really used. */
export type AiSpent = { input: number; output: number; cached: number; cost: number };
/** What became of the message of `testChat`; no tool when the channel is not connected. */
export interface ChatTest {
  tool: ChatTool | null;
  posted: boolean;
  reason: string | null;
}

/** What became of the mail of `testMail`: where it stopped, and why. */
export interface MailTest {
  from: string | null;
  sent: boolean;
  step: SmtpStep | "setup" | null;
  reason: string | null;
}

/** How long an App Host keeps the directory it read, in milliseconds. */
const DIRECTORY_TTL = 30_000;

/** The code of an app as the platform reaches it, whatever loads it. */
export interface AppCode {
  /** The app's entrypoint with these props: valid for one request. */
  entrypoint(props: { host: unknown; origin?: string }): {
    fetch(request: Request): Promise<Response>;
  };
}

/**
 * What an installation tells its App Host. `now` fixes the clock (the conformance suite does):
 * the host then sets no alarm, and {@link AppHostObject.wake} alone runs what is due. `tickets`,
 * `secrets` and the directory (`people`, `teams`) are given here until the Org Host serves them.
 */
export interface AppHostConfig {
  setup: HostSetup;
  migrations: Record<string, string[]>;
  /** The tables of each database that keep a history (`tables.*.history`). */
  history?: Record<string, HistoryRules>;
  /** How long the tables of each database keep their rows (`tables.*.retain`). */
  retain?: Record<string, RetainRules>;
  /**
   * The name of this host (`<org>/<app>`, the first part the instance's name in storage): the
   * capability of a job is bound to it.
   */
  name?: string;
  /** The app's own name in its address; absent in a config from before, the default one. */
  slug?: string;
  /** The label of the instance's address; absent, the first part of `name` (the main one). */
  address?: string;
  /** The crons of the manifest (`jobs`). */
  crons?: CronJob[];
  /** What other services may post to it, by name (`webhooks`). */
  webhooks?: Record<string, Webhook>;
  /** What the app does of what became of its mails, by name (`mail`). */
  mail?: Record<string, MailTrigger>;
  /** Who may become a guest of the app; absent, it has none. */
  guests?: GuestRules;
  /** The heavy work it may ask for, by name (`resources.computes`). */
  computes?: Record<string, Compute>;
  /** The Organization's own mail server, when its admin gave the app one; else the platform's. */
  sender?: MailSender;
  /** The domain of the Organization's own where people open the app, once it is live. */
  domain?: string;
  /** The bundle that serves (`sha256:` of its bundle.json): where the platform finds its code. */
  digest?: string;
  now?: string;
  tickets?: Record<string, Ticketed>;
  /** Fixed values (the conformance suite): an Organization's host reads its Vault instead. */
  secrets?: Record<string, string>;
  personSecrets?: Record<string, Record<string, string>>;
  connections?: RecordingHeader["connections"];
  webhooksOut?: RecordingHeader["webhooks_out"];
  personConnections?: RecordingHeader["person_connections"];
  settings?: RecordingHeader["settings"];
  people?: Record<string, ListedPerson>;
  teams?: Record<string, { name: string }>;
  /** The realtime channels of the manifest (`resources.realtime`), by name. */
  realtime?: Record<string, RealtimeChannelRule>;
  /** A recording's AI (the conformance suite): an Organization's host asks its Org Host instead. */
  ai?: RecordingHeader["ai"];
  /** The most the app may use; absent, what the platform allows every app. */
  quotas?: QuotaLimits;
}

/** Whoever asks at the public address of an app: the network address they ask from. */
export interface Visitor {
  visitor: string;
  /** The session of a guest of the app, when the browser gave one. */
  guest?: string;
  /** The secret of a link to one page (`ctx.guests.link`), when the page gave one. */
  link?: string;
  /** For an action, which one, and the proof of work that came with the call. */
  proof?: ProofGiven;
}

/** An App Host config from a recording header: the form the conformance suite speaks. */
export function configFromHeader(header: RecordingHeader): AppHostConfig {
  const databases = header.resources.filter((r) => r.kind === "database");
  return {
    setup: {
      app: header.app,
      hostVersion: "0.0.0-cloud",
      resources: header.resources,
      agreements: header.agreements,
      enclave: header.enclave,
      grants: header.grants,
      integrity: header.integrity,
      network: header.network,
      bridges: header.bridges,
      publishes: Object.keys(header.publishes ?? {}),
      leaving: header.leaving,
      computes: header.computes,
    },
    // The files and the database of an app have one name, `main`.
    migrations: Object.fromEntries(databases.map((r) => [r.name, r.migrations ?? []])),
    history: Object.fromEntries(databases.map((r) => [r.name, r.history ?? {}])),
    retain: Object.fromEntries(databases.map((r) => [r.name, r.retain ?? {}])),
    now: header.now,
    tickets: header.tickets,
    secrets: header.secrets,
    connections: header.connections,
    webhooksOut: header.webhooks_out,
    personConnections: header.person_connections,
    settings: header.settings,
    personSecrets: header.person_secrets,
    people: header.people,
    teams: header.teams,
    ...(header.ai === undefined ? {} : { ai: header.ai }),
    quotas: header.quotas,
    ...(header.guests === undefined ? {} : { guests: header.guests }),
  };
}

/** What a backup keeps of one app (see {@link AppHostObject.exportData}). */
export interface AppData {
  /** Rows in the backup itself (backups before the pieces, and the tests), or beside it. */
  host: TableDump | SavedTables;
  databases: Record<string, TableDump | SavedTables>;
  /** The files kept in the object store: listed here, their bytes are in the backup bucket. */
  files?: BackedUpFile[];
}

/**
 * The host's tables a backup keeps: the audit is never rewound, tickets and the counts of rate
 * limits are short-lived, a mail that waits to leave would leave again after a restore, and a file
 * half sent is not a file. Logs, counters, quotas, embedding sites and a pause say what happens here: a restore
 * changes none.
 */
const backedUp = (table: string) =>
  table !== "sf_audit" &&
  table !== "sf_ticket" &&
  table !== "sf_rate" &&
  table !== QUOTA_TABLE &&
  table !== EMBED_TABLE &&
  !GUEST_SIGN_IN_TABLES.includes(table) &&
  table !== "sf_rt_joined" &&
  !(TELEMETRY_TABLES as readonly string[]).includes(table) &&
  !isMailTable(table) &&
  table !== "sf_paused" &&
  !isChatTable(table) &&
  !isSmsTable(table) &&
  !isUploadTable(table);

/** Of which backup an export or a restore is part. */
export interface BackupOf {
  org: string;
  app: string;
  /** Where the pieces of this backup go; without it, the rows are in the answer. */
  parts?: string;
}

/** How long the database waits for the next slice of a backup before it takes writes again. */
const EXPORT_LEASE = 20_000;
/** Where a restore prepares the tables of a database, before they replace the others. */
const PREPARED = 0;
const READS = /^\s*(select|explain)\b/i;

export type Outcome<T> = { ok: true; result: T } | { ok: false; error: HostError };

/** What an older copy of a database must not undo. */
interface Carried {
  erased: Erased[];
  retention: SavedRetention;
  holds: SavedHolds;
}

/** Where a database can go back to (see {@link DatabaseObject.restorePoint}). */
export type RestorePoint = { kind: "bookmark"; bookmark: string } | { kind: "copy"; id: number };

/** Who a call of the database is from: the App Host that runs the app's work, and its clock. */
export interface DatabaseCaller {
  /** The id of the App Host (`ctx.id`), which the alarm of the database wakes. */
  host: string;
  /** A fixed clock (the tests): no alarm rings, {@link AppHostObject.wake} alone runs what is due. */
  now?: string | undefined;
}

/** What an app asks of its database: the op, less the kind of its resource. */
type DatabaseCall = "query" | "batch" | "search" | "run" | "approvals" | "asked" | "answer";

/** What a host has in hand, and the runs it did not take, with the time they can come again. */
interface Driven {
  held: Attempt[];
  later?: { runs: Attempt[]; wake: number };
}

/** The same for the computes. */
interface DrivenComputes {
  held: ComputeTry[];
  later?: { computes: ComputeTry[]; wake: number };
}

/** How often a database asks whether the runs handed over still run. */
const RUN_CHECK = 10_000;
/** How long the runs of an app without code wait before they are handed over again. */
const NO_CODE_WAIT = 60_000;

/**
 * One database resource of one app: the app's own tables and, in `main`, its runs (WorkStore):
 * one transaction saves both. Its alarm rings when a run is due and hands it to the App Host,
 * which calls the app; it rings again while runs go on, so that those of a host that stopped
 * start again.
 */
export class DatabaseObject extends DurableObject<HostBindings> {
  /** What its revisions are made of: new when its content is replaced. */
  #revisions: Revisions = newRevisions();
  #work: WorkStore | null = null;

  #runs(): WorkStore {
    return (this.#work ??= new WorkStore(durableSql(this.ctx.storage)));
  }

  /** Sets the alarm for the next run, in the turn that wrote it: both are saved, or neither. */
  async #arm(from?: DatabaseCaller, notBefore = 0): Promise<void> {
    if (from?.now !== undefined) return;
    const sql = this.ctx.storage.sql;
    sql.exec(ALARM_HOST);
    if (from !== undefined)
      sql.exec("INSERT OR REPLACE INTO _sf_host (k, id) VALUES (0, ?)", from.host);
    const running = this.#runs().running();
    const next = running < PARALLEL_RUNS ? this.#runs().nextWake() : null;
    const computing = this.#runs().computing();
    const compute = computing < PARALLEL_COMPUTES ? this.#runs().nextCompute() : null;
    const times = [
      ...[next, compute]
        .filter((due) => due !== null)
        .map((due) => Math.max(due, notBefore, Date.now())),
      ...(running + computing === 0 ? [] : [Date.now() + RUN_CHECK]),
    ];
    if (times.length === 0) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.min(...times));
  }

  /**
   * Rings for the runs that are due. It never throws: the platform rings a failed alarm again a
   * few times only, and the runs that wait would then never start.
   */
  override async alarm(): Promise<void> {
    try {
      await this.#handOver();
      await this.#arm();
    } catch (error) {
      console.error(
        JSON.stringify({ source: "platform", event: "runs.not_handed_over", error: String(error) }),
      );
      await this.#arm(undefined, Date.now() + RUN_CHECK);
    }
  }

  async #handOver(): Promise<void> {
    await this.#writable();
    this.ctx.storage.sql.exec(ALARM_HOST);
    const id = Array.from(this.ctx.storage.sql.exec("SELECT id FROM _sf_host").raw())[0]?.[0];
    if (id === undefined) return;
    const leased = this.leaseRuns(Date.now());
    // When the host stops before it answers, the next ring asks what it has in hand.
    const answer = await euStubOf(this.env.SF_APP_HOST, String(id)).drive(leased);
    await this.#writable();
    if (answer === null) this.releaseRuns(leased.map(attemptOf), Date.now() + NO_CODE_WAIT);
    else if (answer.later !== undefined) this.releaseRuns(answer.later.runs, answer.later.wake);
    this.#runs().reclaim(answer?.held ?? [], Date.now());
    await this.#handOverComputes(String(id));
  }

  async #handOverComputes(host: string): Promise<void> {
    if (this.#runs().computing() === 0 && this.#runs().nextCompute() === null) return;
    const leased = this.ctx.storage.transactionSync(() =>
      this.#runs().leaseComputes(Date.now(), PARALLEL_COMPUTES),
    );
    // As it is: the types of an RPC do not end on JSON, which holds itself.
    const app = euStubOf(this.env.SF_APP_HOST, host) as unknown as {
      driveComputes(leased: LeasedCompute[]): Promise<DrivenComputes>;
    };
    const { held, later } = await app.driveComputes(leased);
    await this.#writable();
    this.ctx.storage.transactionSync(() => {
      if (later !== undefined) this.#runs().releaseComputes(later.computes, later.wake);
      this.#runs().reclaimComputes(held, Date.now());
    });
  }

  /** Whether a run still waits for this try of a compute. */
  wantsCompute(one: ComputeTry): boolean {
    return this.#runs().wantsCompute(one);
  }

  /** How a try of a compute ended: with its answer, or because its machine failed. */
  async endCompute(
    one: ComputeTry,
    ended: { answer: ComputeAnswer } | { broken: string },
    from: DatabaseCaller,
  ): Promise<void> {
    await this.#writable();
    this.ctx.storage.transactionSync(() => {
      if ("answer" in ended) this.#runs().endCompute(one, ended.answer, timeOf(from));
      else this.#runs().retryCompute(one, ended.broken, timeOf(from));
    });
    await this.#arm(from);
  }

  #alarmChecked = false;

  /** Once each time this object starts: runs that wait with no alarm get one again. */
  async #checkAlarm(): Promise<void> {
    if (this.#alarmChecked) return;
    this.#alarmChecked = true;
    const known = this.#tables(true).some(({ name }) => name === "_sf_host");
    if (known && (await this.ctx.storage.getAlarm()) === null) await this.#arm();
  }

  /** Takes the runs that are due; the alarm does, or a host with a fixed clock. */
  leaseRuns(now: number): LeasedRun[] {
    return this.ctx.storage.transactionSync(() => this.#runs().lease(now));
  }

  /** Puts back runs the host did not hand over. */
  releaseRuns(runs: Attempt[], wake: number): void {
    this.ctx.storage.transactionSync(() => this.#runs().release(runs, wake));
  }

  /** Keeps the firings of crons as runs of their own; one it already has is not started again. */
  async startCrons(fires: CronFire[], from: DatabaseCaller): Promise<void> {
    await this.#writable();
    const runs = fires.map(({ name, scheduledAt }) => {
      const id = `${name}@${scheduledAt}`;
      return { id, kind: "cron" as const, name, at: scheduledAt, input: null };
    });
    this.ctx.storage.transactionSync(() => this.#runs().start(runs, timeOf(from)));
    await this.#arm(from);
  }

  /** Which version of the app has a run in hand. */
  async ranBy(run: Attempt, code: string): Promise<void> {
    await this.#writable();
    this.#runs().ranBy(run, code);
  }

  /** Keeps the delivery of a webhook as a run; one with the id of another is not started again. */
  async startWebhook(name: string, received: Received, from: DatabaseCaller): Promise<void> {
    await this.#writable();
    const run = {
      id: crypto.randomUUID(),
      kind: "webhook" as const,
      name,
      input: { ...received, data: received.data as null },
      ...(received.id === null ? {} : { key: received.id }),
    };
    this.ctx.storage.transactionSync(() => this.#runs().start([run], timeOf(from)));
    await this.#arm(from);
  }

  /** Keeps runs the App Host starts itself; one with the key of another is not started again. */
  async startRuns(runs: Start[], from: DatabaseCaller): Promise<void> {
    await this.#writable();
    this.ctx.storage.transactionSync(() => this.#runs().start(runs, timeOf(from)));
    await this.#arm(from);
  }

  /** What became of a run the host handed to the app. */
  async finishRun(run: Attempt, outcome: RunOutcome, from: DatabaseCaller): Promise<void> {
    await this.#writable();
    this.ctx.storage.transactionSync(() => this.#runs().finish(run, outcome, timeOf(from)));
    await this.#arm(from);
  }

  /** The database was put back as it was: what ran then starts again. */
  async resumeRuns(from: DatabaseCaller): Promise<void> {
    this.#runs().reclaim([], timeOf(from));
    await this.#arm(from);
  }

  /** The bytes this database takes. */
  size(): number {
    return this.ctx.storage.sql.databaseSize;
  }

  /** Applies the migrations not applied yet, all or none; returns how many ran. */
  async migrate(
    migrations: string[],
    history: HistoryRules = {},
    retain: RetainRules = {},
  ): Promise<number> {
    await this.#writable();
    const driver = durableSql(this.ctx.storage);
    // Applied once: a migration already in place is never run again.
    driver.exec("CREATE TABLE IF NOT EXISTS _sf_migration (n INTEGER PRIMARY KEY)");
    for (const sql of HOST_TABLES) driver.exec(sql);
    const done = Number(driver.exec("SELECT count(*) FROM _sf_migration").rows[0]?.[0] ?? 0);
    const pending = migrations.slice(done);
    if (pending.length > 0) this.#revisions = newRevisions();
    this.ctx.storage.transactionSync(() => {
      if (pending.length > 0) dropSearch(driver);
      dropHistory(driver);
      dropHolds(driver);
      for (const [i, sql] of pending.entries()) {
        driver.exec(sql);
        driver.exec("INSERT INTO _sf_migration (n) VALUES (?)", [done + i]);
      }
      keepHistory(driver, history);
      keepRetention(driver, retain);
      keepFields(driver);
      keepHolds(driver);
    });
    return pending.length;
  }

  /**
   * A restore point of this database, before an install migrates it. On Cloudflare, a bookmark
   * of point-in-time recovery (30 days); where the storage has none (workerd on a developer's
   * machine), a copy of its tables inside the database itself.
   */
  async restorePoint(): Promise<RestorePoint> {
    try {
      return { kind: "bookmark", bookmark: await this.ctx.storage.getBookmarkForTime(Date.now()) };
    } catch {
      // workerd answers that its storage back-end does not implement point-in-time recovery.
      return { kind: "copy", id: this.#copy() };
    }
  }

  /** Puts the database back as it was at a restore point. */
  async restore(point: RestorePoint): Promise<void> {
    if (point.kind === "copy") return this.#putBack(point.id);
    // The object restarts on the bookmark at its next request.
    await this.ctx.storage.onNextSessionRestoreBookmark(point.bookmark);
    this.ctx.abort();
  }

  /**
   * What an older copy must not undo: the rows the app erased so far, how long its tables keep
   * theirs, and what an admin holds. Read before a bookmark is restored, for {@link carryOver}.
   */
  carried(): Carried {
    const driver = durableSql(this.ctx.storage);
    return {
      erased: erasedRows(driver),
      retention: savedRetention(driver),
      holds: savedHolds(driver),
    };
  }

  /** Puts it in the copy just put back. */
  carryOver(carried: Carried): void {
    this.ctx.storage.transactionSync(() => this.#carryOver(carried));
  }

  #carryOver({ erased, retention, holds }: Carried): void {
    const driver = durableSql(this.ctx.storage);
    dropHolds(driver);
    eraseAgain(driver, erased);
    putRetention(driver, retention);
    putHolds(driver, holds);
  }

  /** The rows an admin holds here: nothing erases them (`holds.ts` of host-core). */
  holds(): RowHold[] {
    const driver = durableSql(this.ctx.storage);
    for (const sql of HOST_TABLES) driver.exec(sql);
    return heldRows(driver);
  }

  /** Holds a row; false when there is none such. */
  holdRow(hold: RowHold): boolean {
    return this.#holding((driver) => holdRow(driver, hold));
  }

  /** Holds a row no more; false when it was not held. */
  releaseRow(table: string, row: string): boolean {
    return this.#holding((driver) => releaseRow(driver, table, row));
  }

  /** Holds the rows that name these people, and no other. */
  holdPeople(people: PersonHold[]): void {
    this.#holding((driver) => holdPeople(driver, people));
  }

  #holding<T>(work: (driver: SqlDriver) => T): T {
    const driver = durableSql(this.ctx.storage);
    // An app without a database has never been here.
    for (const sql of HOST_TABLES) driver.exec(sql);
    return this.ctx.storage.transactionSync(() => work(driver));
  }

  /** How long the tables that say so keep their rows. */
  retention(now: number): Retention[] {
    const driver = durableSql(this.ctx.storage);
    // An app without a database has never been here.
    for (const sql of HOST_TABLES) driver.exec(sql);
    return retentionOf(driver, now);
  }

  /** Sets it for one (`setRetention` of host-core). */
  setRetention(
    table: string,
    days: number | null | "declared",
    how: { now: number; sure: boolean },
  ): number | null {
    return setRetention(durableSql(this.ctx.storage), table, days, how);
  }

  /** Every table of the app, with its rows: what a backup keeps of a small database. */
  exportTables(): TableDump {
    return dumpTables(this.ctx.storage);
  }

  /** A backup reads the tables in slices: writes wait until it ends, so all are of one moment. */
  #export: { id: string; until: number; done: Promise<void>; end: () => void } | null = null;

  async #writable(): Promise<void> {
    while (this.#export !== null) {
      const { until, done } = this.#export;
      const left = until - Date.now();
      // A backup that stopped half-way (its host restarted) does not hold the writes for ever.
      if (left <= 0) this.#export = null;
      else await Promise.race([done, new Promise((resolve) => setTimeout(resolve, left))]);
    }
  }

  /** Starts an export: the schema, and the `id` its slices are asked with. */
  async exportStart(): Promise<{ id: string; schema: TableDump["schema"] }> {
    await this.#writable();
    let end = () => {};
    const done = new Promise<void>((resolve) => (end = resolve));
    const id = crypto.randomUUID();
    this.#export = { id, until: Date.now() + EXPORT_LEASE, done, end };
    return { id, schema: this.#tables().map((t) => ({ ...t, table: t.name })) };
  }

  /** The next slice of the export `id`; throws when it waited too long, as writes went on. */
  exportSlice(id: string, from: SliceMark): ReturnType<typeof sliceTables> {
    if (this.#export?.id !== id || this.#export.until <= Date.now())
      throw new Error("The export of the database expired.");
    this.#export.until = Date.now() + EXPORT_LEASE;
    const tables = this.#tables().map((t) => ({ ...t, table: t.name }));
    return sliceTables(
      this.ctx.storage,
      tables.filter((t) => t.type === "table"),
      from,
    );
  }

  exportEnd(id: string): void {
    if (this.#export?.id !== id) return;
    this.#export.end();
    this.#export = null;
  }

  /** Starts a restore beside the live tables, which do not change until {@link importEnd}. */
  importStart(schema: TableDump["schema"]): void {
    this.ctx.storage.transactionSync(() => {
      this.#drop(PREPARED);
      this.#remember(PREPARED, schema);
    });
  }

  importSlice(rows: TableDump["rows"]): void {
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      for (const [table, { columns }] of Object.entries(rows))
        if (columns.length > 0)
          sql.exec(
            `CREATE TABLE IF NOT EXISTS "_sf_rp${PREPARED}_${table}" (${columns
              .map((c) => `"${c}"`)
              .join(", ")})`,
          );
      insertRows(this.ctx.storage, rows, (table) => `_sf_rp${PREPARED}_${table}`);
    });
  }

  /** The prepared tables take the place of every table there is now, in one transaction. */
  async importEnd(): Promise<void> {
    await this.#writable();
    this.ctx.storage.transactionSync(() => {
      this.#putBack(PREPARED);
      this.#drop(PREPARED);
    });
  }

  /** Erases the database for good: the Organization is deleted. */
  async destroy(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.#work = null;
  }

  /** The tables a backup or a copy keeps; `all`: also the one that is of this object alone. */
  #tables(all = false): { type: string; name: string; sql: string }[] {
    return Array.from(
      this.ctx.storage.sql
        .exec(
          `SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL
             AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '_sf_rp%'
           ORDER BY type = 'table' DESC, name`,
        )
        .raw(),
      ([type, name, sql]) => ({ type: String(type), name: String(name), sql: String(sql) }),
    ).filter(({ name }) => !isSearchTable(name) && (all || name !== "_sf_host"));
  }

  /** Keeps what a set of tables is made of; their rows go in tables of their own. */
  #remember(id: number, schema: { type: string; name: string; sql: string }[]): void {
    const sql = this.ctx.storage.sql;
    sql.exec(RESTORE_POINTS);
    for (const t of schema)
      sql.exec(
        "INSERT INTO _sf_rp (id, type, name, sql) VALUES (?, ?, ?, ?)",
        id,
        t.type,
        t.name,
        t.sql,
      );
  }

  #saved(id: number): { type: string; name: string; sql: string }[] {
    const sql = this.ctx.storage.sql;
    sql.exec(RESTORE_POINTS);
    return Array.from(
      sql
        .exec(
          "SELECT type, name, sql FROM _sf_rp WHERE id = ? ORDER BY type = 'table' DESC, name",
          id,
        )
        .raw(),
      ([type, name, text]) => ({ type: String(type), name: String(name), sql: String(text) }),
    );
  }

  #drop(id: number): void {
    const sql = this.ctx.storage.sql;
    for (const t of this.#saved(id))
      if (t.type === "table") sql.exec(`DROP TABLE IF EXISTS "_sf_rp${id}_${t.name}"`);
    sql.exec("DELETE FROM _sf_rp WHERE id = ?", id);
  }

  #copy(): number {
    const sql = this.ctx.storage.sql;
    sql.exec(RESTORE_POINTS);
    const id = Number(
      Array.from(sql.exec("SELECT coalesce(max(id), 0) + 1 FROM _sf_rp").raw())[0]?.[0],
    );
    this.ctx.storage.transactionSync(() => {
      const tables = this.#tables();
      this.#remember(id, tables);
      for (const t of tables)
        if (t.type === "table")
          sql.exec(`CREATE TABLE "_sf_rp${id}_${t.name}" AS SELECT * FROM "${t.name}"`);
    });
    return id;
  }

  #putBack(id: number): void {
    // The counter of changes starts again on other rows: what was read before is no longer known.
    this.#revisions = newRevisions();
    this.#work = null;
    const sql = this.ctx.storage.sql;
    const saved = this.#saved(id);
    const copied = new Set(
      Array.from(sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").raw(), ([name]) =>
        String(name),
      ),
    );
    this.ctx.storage.transactionSync(() => {
      const driver = durableSql(this.ctx.storage);
      const carried = this.carried();
      // Tables come back in any order: references are checked when the transaction ends.
      sql.exec("PRAGMA defer_foreign_keys = ON");
      dropSearch(driver);
      for (const name of dropOrder(this.#tables().map((t) => ({ ...t, table: t.name }))))
        sql.exec(`DROP TABLE "${name}"`);
      for (const t of this.#tables())
        sql.exec(`DROP ${t.type.toUpperCase()} IF EXISTS "${t.name}"`);
      for (const t of saved) {
        sql.exec(t.sql);
        if (t.type === "table" && copied.has(`_sf_rp${id}_${t.name}`))
          sql.exec(`INSERT INTO "${t.name}" SELECT * FROM "_sf_rp${id}_${t.name}"`);
      }
      // A copy from before one of these tables existed has it all the same.
      for (const statement of HOST_TABLES) sql.exec(statement);
      this.#carryOver(carried);
    });
  }

  async run(
    kind: DatabaseCall,
    payload: unknown,
    readOnly: boolean,
    from: DatabaseCaller,
    room: Pick<DatabaseRoom, "max" | "limit"> | null = null,
    /** Who asks: the person of the ticket, whom the App Host checked. */
    by: Member | null = null,
    /** How many apps led each other to a batch, as its ticket says. */
    hops = 0,
  ): Promise<Outcome<unknown> & { size: number }> {
    await this.#checkAlarm();
    // A search may have its index to build.
    const reads =
      kind === "run" ||
      kind === "approvals" ||
      kind === "asked" ||
      (kind === "query" && READS.test(String((payload as { sql?: unknown }).sql)));
    if (!reads) await this.#writable();
    const db = new AppDatabase(
      durableSql(this.ctx.storage),
      readOnly,
      this.#revisions,
      room === null ? null : { ...room, size: () => this.size() },
    );
    try {
      if (kind === "run") return { ok: true, result: db.run(payload as never), size: this.size() };
      if (kind === "query")
        return { ok: true, result: db.query(payload as never), size: this.size() };
      const member = by ?? { person: "", teams: [] };
      if (kind === "approvals")
        return { ok: true, result: db.approvals(member), size: this.size() };
      if (kind === "asked")
        return { ok: true, result: db.asked(payload as never), size: this.size() };
      if (kind === "answer") {
        const { args, signature } = payload as { args: never; signature: string | boolean };
        const result = db.answer(args, member, timeOf(from), signature);
        await this.#arm(from);
        return { ok: true, result, size: this.size() };
      }
      if (kind === "search")
        return { ok: true, result: db.search(payload as never), size: this.size() };
      const result = db.batch(payload as never, timeOf(from), by?.person, hops);
      if ((payload as { work?: unknown }).work !== undefined) await this.#arm(from);
      return { ok: true, result, size: this.size() };
    } catch (error) {
      if (error instanceof Failure) return { ok: false, error: error.error, size: this.size() };
      throw error;
    }
  }
}

const timeOf = (from: DatabaseCaller) =>
  from.now === undefined ? Date.now() : Date.parse(from.now);
const attemptOf = ({ run }: Pick<LeasedRun, "run">): Attempt => ({
  id: run.id,
  attempt: run.attempt,
});

/** The App Host the alarm of a database wakes: of this database alone, never in a backup. */
const ALARM_HOST =
  "CREATE TABLE IF NOT EXISTS _sf_host (k INTEGER PRIMARY KEY CHECK (k = 0), id TEXT NOT NULL)";
const RESTORE_POINTS = `CREATE TABLE IF NOT EXISTS _sf_rp (id INTEGER NOT NULL, type TEXT NOT NULL,
  name TEXT NOT NULL, sql TEXT NOT NULL)`;

const CONFIG = "CREATE TABLE IF NOT EXISTS sf_config (k TEXT PRIMARY KEY, v TEXT NOT NULL)";
/** The fixed tickets of a recording; the tickets of requests and jobs are signed, not kept. */
const TICKETS = `CREATE TABLE IF NOT EXISTS sf_ticket (ticket TEXT PRIMARY KEY, kind TEXT NOT NULL,
  id TEXT NOT NULL)`;
const AUDIT = `CREATE TABLE IF NOT EXISTS sf_audit (seq INTEGER PRIMARY KEY, hash TEXT NOT NULL,
  event TEXT NOT NULL)`;
const MAIL = `CREATE TABLE IF NOT EXISTS sf_outbox (id TEXT PRIMARY KEY, message TEXT NOT NULL)`;

/** Set while the Organization's host pauses this app (`AppHostObject.pause`). */
const PAUSED = `CREATE TABLE IF NOT EXISTS sf_paused (one INTEGER PRIMARY KEY CHECK (one = 1),
  since TEXT NOT NULL, message TEXT NOT NULL)`;

/** Where a timer or a cron is handed to the app (contract C4). */
const SCHEDULE_CALLBACK = "https://app.internal/__stackforge/host/schedule";
const QUEUE_CALLBACK = "https://app.internal/__stackforge/host/queue";
const RUN_CALLBACK = "https://app.internal/__stackforge/host/run";
const PERSON_CALLBACK = "https://app.internal/__stackforge/host/person";
const REPLAY_CALLBACK = "https://app.internal/__stackforge/host/replay";
/** Messages handed to the app in one wake: the alarm rings again at once for the rest. */
const MESSAGES = 20;
/** The calls after which the alarm may have to ring sooner. */
const MOVES_ALARM = new Set([
  "queue.send",
  "queue.send_batch",
  "schedule.at",
  "schedule.cancel",
  "email.send",
  "chat.send",
  "sms.send",
]);

/** The people a mail, a text message or a notification is for, by id; the call is not checked yet. */
function recipientsOf(input: unknown): string[] {
  const { op, args } = (input ?? {}) as { op?: unknown; args?: Record<string, unknown> };
  if (op === "notification.send")
    return typeof args?.["person"] === "string" ? [args["person"]] : [];
  if (op !== "email.send" && op !== "sms.send") return [];
  return ["to", "cc", "bcc"].flatMap((field) => {
    const list = args?.[field];
    return (Array.isArray(list) ? list : [list]).flatMap(
      (to: { person?: unknown } | null | undefined) =>
        typeof to?.person === "string" ? [to.person] : [],
    );
  });
}

/** How long the ticket of one job run lasts, at most. */
const JOB_TICKET_SECONDS = 300;
/** How long the app has to answer one of its jobs: as long as the job's ticket lives. */
const CALLBACK_MS = JOB_TICKET_SECONDS * 1000;
/** How long a connection to a database stays open for the next statement: it keeps the host awake. */
const IDLE_DATABASE_MS = 10_000;
/** How long the ticket of one request lasts. A stream that goes on is extended (`extendTicket`). */
const REQUEST_TICKET_SECONDS = 300;

/** Who a ticket stands for (C9): a person through their session, or a job run. */
export type TicketActor = TicketClaims["actor"];

/** Why the app gave no answer, as its errors list it. */
const appStopped = (error: unknown): NonNullable<RunEnd["error"]> => ({
  type: "AppStopped",
  message: (error instanceof Error ? error.message : String(error)).slice(0, 8000),
});

/** What an App Host keeps of its Organization for a few seconds. */
interface Directory {
  people: Record<string, ListedPerson>;
  teams: Record<string, { name: string }>;
  settings: GivenSetting[];
  agreements?: Record<string, Agreement>;
}

/**
 * The host of one installed app: host-api/1 on the SQLite of this object. Its alarm wakes it
 * for the earliest timer or cron, which it hands to the app with a ticket of the job's own.
 */
export class AppHostObject extends DurableObject<HostBindings> {
  #host: Host | null = null;
  #state: HostState | null = null;
  #quotas: Quotas | null = null;
  /** The bytes of each database, as it last said. */
  readonly #databaseSizes = new Map<string, number>();
  /** The runs of the app: their log, their counters, kept when the app is configured again. */
  readonly #telemetry: Telemetry;
  #config: AppHostConfig | null = null;
  #key: Promise<CryptoKey> | null = null;
  /** The proofs given to it; forgotten when it sleeps, which gives a robot one replay at most. */
  readonly #proofs = new Proofs();
  /** The Organization's directory, as the Org Host last gave it. */
  #directory: Directory | null = null;
  #directoryAt = 0;
  #mails: MailQueue;
  #chats: ChatQueue;
  #texts: SmsQueue;
  /**
   * The session and assurance of each person's last ticket, as verified here: a bridge call
   * hands them on to the provider's ticket (the call happens during that ticket's request).
   */
  #sessions = new Map<string, { session: string; assurance: Assurance }>();

  constructor(ctx: DurableObjectState, env: HostBindings) {
    super(ctx, env);
    for (const statement of [CONFIG, TICKETS, AUDIT, MAIL, JOINED_TABLE, PAUSED])
      ctx.storage.sql.exec(statement);
    this.#mails = new MailQueue(ctx.storage.sql);
    this.#chats = new ChatQueue(ctx.storage.sql);
    this.#texts = new SmsQueue(ctx.storage.sql);
    this.#telemetry = new Telemetry({
      sql: durableSql(ctx.storage),
      now: () => (this.#config?.now === undefined ? Date.now() : Date.parse(this.#config.now)),
      version: () => this.#open()?.setup.app.version ?? "0.0.0",
      later: (flush) => setTimeout(flush, 1000),
    });
    // A page's keep-alive is answered without waking the host.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  // Realtime (M03): the WebSockets of the app's pages, kept through the host's sleep.

  /** The sockets of this host as the realtime hub's peers. */
  #sockets = this.#openSockets();

  #openSockets() {
    return socketPeers(() => this.ctx.getWebSockets(), this.ctx.storage.sql);
  }

  #hub(): RealtimeHub {
    const channels = (this.#open() ? this.#config?.realtime : undefined) ?? {};
    return new RealtimeHub(channels, this.#sockets, (person, action, where) =>
      this.#authorize(person as SocketPeer["person"], action, where),
    );
  }

  /**
   * A page's socket, handed by the front door once it checked the session: `x-stackforge-realtime`
   * says who it is for. Nothing else is served here.
   */
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== REALTIME_PATH || request.headers.get("upgrade") !== "websocket")
      return new Response("Not found.", { status: 404 });
    const person = personOf(request);
    if (person === null || !this.#open() || this.#paused() !== null)
      return new Response("This app is not available.", { status: 503 });
    await this.#refreshDirectory();
    const listed = this.#directory?.people[person.id] ?? this.#config?.people?.[person.id];
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    attach(server, { ...person, name: listed?.name ?? null });
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (this.#paused() !== null) return this.#closeSockets();
    const sockets = this.#sockets;
    const peer = sockets.of(ws);
    if (peer === null) return ws.close(1008, "Unknown socket.");
    await this.#hub().receive(peer, typeof message === "string" ? message : "");
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.#leave(ws);
    // Completes the closing handshake the page started.
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, "Bye.");
    } catch {
      // Already closed.
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.#leave(ws);
  }

  /** A socket is gone: its channels are forgotten, and the others see the person leave. */
  #leave(ws: WebSocket): void {
    const sockets = this.#sockets;
    const peer = sockets.of(ws);
    sockets.forget(ws);
    if (peer !== null) this.#hub().drop(peer);
  }

  /**
   * Asks the app's `authorize` action, as the person who joins, whether they may join one
   * instance of a channel. The app answers `true` or `{ allow: true }`; anything else refuses.
   */
  async #authorize(
    person: SocketPeer["person"],
    action: string,
    where: { ch: string; key?: string },
  ): Promise<boolean> {
    const config = this.#open() ? this.#config : null;
    const code = this.#liveCode();
    if (config?.name === undefined || code === null) return false;
    const requestId = crypto.randomUUID();
    const ticket = await this.#issue(
      {
        kind: "user",
        person: person.id,
        session: person.session,
        access: person.levels,
        assurance: person.assurance,
      },
      requestId,
      REQUEST_TICKET_SECONDS,
    );
    const path = `/api/${encodeURIComponent(action)}`;
    const end = this.#begin({ id: requestId, ...runOfPath(path), path, person: person.id });
    const exports = (
      this.ctx as unknown as {
        exports: { HostCapability(o: { props: CapabilityProps }): unknown };
      }
    ).exports;
    const capability = exports.HostCapability({ props: { host: config.name, ticket } });
    const asked = code.entrypoint({ host: capability, ...this.#origin() }).fetch(
      new Request(`https://app.internal${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-stackforge-request-id": requestId,
          "x-stackforge-actor": actorHeader({ ...person, ...(await this.#about(person.id)) }),
          ...instanceHeader(config.address ?? ""),
        },
        body: JSON.stringify({ channel: where.ch, key: where.key ?? null }),
      }),
    );
    let response: Response;
    try {
      response = await asked;
    } catch (error) {
      end({ error: appStopped(error) });
      throw error;
    }
    end({ status: response.status });
    // An app that broke did not refuse: the page is told to try again.
    if (response.status >= 500) throw new Error(`authorize answered ${response.status}`);
    return allowed(await response.json());
  }

  /** What the directory says of a person, for the header of a call the host makes for them. */
  async #about(id: string): Promise<{ about?: PersonAbout }> {
    await this.#refreshDirectory();
    const p = this.#directory?.people[id];
    if (p === undefined) return {};
    return {
      about: {
        name: p.name ?? id,
        teams: p.teams,
        locale: p.locale ?? null,
        timeZone: p.time_zone ?? null,
      },
    };
  }

  /**
   * Installs or replaces the configuration; migrates each database. Returns how many migrations
   * ran in each.
   */
  async configure(config: AppHostConfig): Promise<Record<string, number>> {
    const sql = this.ctx.storage.sql;
    sql.exec(
      "INSERT OR REPLACE INTO sf_config (k, v) VALUES ('config', ?)",
      JSON.stringify(config),
    );
    // Fixed tickets of a recording (the conformance suite): any other ticket is signed.
    for (const [ticket, actor] of Object.entries(config.tickets ?? {}))
      sql.exec(
        "INSERT OR REPLACE INTO sf_ticket (ticket, kind, id) VALUES (?, ?, ?)",
        ticket,
        actor.kind,
        actor.id,
      );
    const migrated: Record<string, number> = {};
    for (const [name, migrations] of Object.entries(config.migrations)) {
      migrated[name] = await this.#database(name).migrate(
        migrations,
        config.history?.[name],
        config.retain?.[name],
      );
    }
    this.#host = null;
    this.#open();
    const [storage, app = ""] = config.name?.split("/") ?? [];
    const label = `${config.slug ?? defaultAddress(app)}-${config.address ?? storage}`;
    if (needsMailCode(receivedAddresses(config.mail ?? {}), label)) await this.noteMailLabel(label);
    // Crons seen for the first time start from now.
    this.#state?.planCrons(this.#now(), config.crons ?? []);
    await this.#arm();
    return migrated;
  }

  /** A restore point of each database of the app, before an install migrates them. */
  async restorePoint(names: string[]): Promise<Record<string, RestorePoint>> {
    const points: Record<string, RestorePoint> = {};
    for (const name of names) points[name] = await this.#database(name).restorePoint();
    return points;
  }

  /** Puts each database back as it was at its restore point. */
  async restore(points: Record<string, RestorePoint>): Promise<void> {
    for (const [name, point] of Object.entries(points)) {
      if (point.kind === "bookmark") {
        // The types of a call between objects forget how long a tuple is.
        const carried = (await this.#database(name).carried()) as unknown as Carried;
        // A bookmark restore ends the database's session (ctx.abort): its call fails by design,
        // and the next call opens the database on the bookmark. Not reproducible in workerd.
        await this.#database(name)
          .restore(point)
          .catch(() => undefined);
        await this.#database(name).carryOver(carried);
      } else await this.#database(name).restore(point);
      if (name === WORK_DATABASE) await this.#database(name).resumeRuns(this.#caller());
    }
  }

  /**
   * What a backup keeps of this app: its databases and the host's state (keys, files, queues,
   * timers, preferences), but not the audit, which a restore never rewinds, nor tickets. The
   * rows are sealed here in pieces of a few megabytes and kept beside the backup, whatever the
   * size of the app: neither one call nor the memory of an object would hold them all.
   */
  async exportData(where?: BackupOf): Promise<AppData> {
    const databases: AppData["databases"] = {};
    const parts = this.#backupParts(where);
    const base = `${where?.parts ?? ""}${where?.app ?? ""}`;
    for (const name of this.#databaseNames())
      databases[name] =
        parts === null
          ? await this.#database(name).exportTables()
          : await this.#exportDatabase(name, parts, `${base}/${name}`);
    let host: AppData["host"];
    if (parts === null) host = dumpTables(this.ctx.storage, backedUp);
    else {
      const { schema, slices } = dumpSlices(this.ctx.storage, backedUp);
      host = { schema, parts: [] };
      for (const [i, rows] of slices.entries())
        host.parts.push(await parts.save(`${base}.host/${i}`, rows));
    }
    const data: AppData = { host, databases };
    const buckets = this.#fileBuckets();
    if (where !== undefined && buckets !== null)
      data.files = await backUpFiles(
        buckets.files,
        this.ctx.id.toString(),
        buckets.backup,
        where.org,
        where.app,
      );
    return data;
  }

  /** Where the pieces of backups are kept; the platform says. */
  protected backupStore(): BackupStore | null {
    return null;
  }

  #backupParts(where: BackupOf | undefined): BackupParts | null {
    const store = this.backupStore();
    const secret = this.env.SF_BACKUP_KEY;
    return where?.parts === undefined || store === null || secret === undefined
      ? null
      : new BackupParts(store, secret, where.org);
  }

  async #exportDatabase(name: string, parts: BackupParts, at: string): Promise<SavedTables> {
    const database = this.#database(name);
    const { id, schema } = await database.exportStart();
    try {
      const saved: SavedTables = { schema, parts: [] };
      let mark: SliceMark | null = { table: 0, after: null };
      while (mark !== null) {
        const slice = (await database.exportSlice(id, mark)) as ReturnType<typeof sliceTables>;
        saved.parts.push(await parts.save(`${at}/${saved.parts.length}`, slice.rows));
        mark = slice.next;
      }
      return saved;
    } finally {
      await database.exportEnd(id);
    }
  }

  /** The rows of saved tables, a slice at a time. */
  async *#rowsOf(
    saved: TableDump | SavedTables,
    where: BackupOf | undefined,
  ): AsyncGenerator<TableDump["rows"]> {
    if ("rows" in saved) {
      yield saved.rows;
      return;
    }
    const parts = this.#backupParts(where);
    if (parts === null) throw new Error("Backups are not set up on this platform.");
    for (const part of saved.parts) yield await parts.open(part);
  }

  /** How long the tables of this app keep their rows. */
  async retention(): Promise<Retention[]> {
    return this.#database(WORK_DATABASE).retention(Date.parse(this.#now()));
  }

  /** Sets it for one (`setRetention` of host-core); null when it has no `retain`. */
  async setRetention(
    table: string,
    days: number | null | "declared",
    sure: boolean,
  ): Promise<number | null> {
    const how = { now: Date.parse(this.#now()), sure };
    return this.#database(WORK_DATABASE).setRetention(table, days, how);
  }

  /** The rows of this app an admin holds. */
  async holds(): Promise<RowHold[]> {
    return this.#database(WORK_DATABASE).holds();
  }

  /** Holds a row; false when there is none such. */
  async holdRow(hold: RowHold): Promise<boolean> {
    return this.#database(WORK_DATABASE).holdRow(hold);
  }

  /** Holds a row no more; false when it was not held. */
  async releaseRow(table: string, row: string): Promise<boolean> {
    return this.#database(WORK_DATABASE).releaseRow(table, row);
  }

  /** Holds the rows that name these people, and no other. */
  async holdPeople(people: PersonHold[]): Promise<void> {
    await this.#database(WORK_DATABASE).holdPeople(people);
  }

  /** What this app takes, in bytes: its databases, its own host, and the files it keeps. */
  async sizes(): Promise<{ database: number; host: number; files: number }> {
    let database = 0;
    for (const name of this.#databaseNames()) database += await this.#database(name).size();
    let files = 0;
    const bucket = this.env.SF_BLOB_BUCKET;
    if (bucket !== undefined) {
      const prefix = `files/${this.ctx.id.toString()}/`;
      let cursor: string | undefined;
      do {
        const page = await bucket.list({ prefix, ...(cursor === undefined ? {} : { cursor }) });
        for (const object of page.objects) files += object.size;
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor !== undefined);
    }
    return { database, host: this.ctx.storage.sql.databaseSize, files };
  }

  /** Where backups keep the bytes of the files (the Org Host seals the rest); the platform says. */
  protected backupBucket(): R2Bucket | undefined {
    return undefined;
  }

  /** The buckets of files and of backups, when this host has both. */
  #fileBuckets(): { files: R2Bucket; backup: R2Bucket } | null {
    const files = this.env.SF_BLOB_BUCKET;
    const backup = this.backupBucket();
    return files === undefined || backup === undefined ? null : { files, backup };
  }

  /** Puts back what {@link exportData} gave: the version it ran is the Org Host's to set. */
  async importData(data: AppData, where?: BackupOf): Promise<void> {
    await this.prepareImport(data, where);
    await this.finishImport(data, where);
  }

  /**
   * The long part of a restore: every piece is read, checked and put beside the live tables.
   * When one is missing or damaged it throws, and the app is as it was.
   */
  async prepareImport(data: AppData, where?: BackupOf): Promise<void> {
    for await (const _ of this.#rowsOf(data.host, where));
    for (const [name, saved] of Object.entries(data.databases)) {
      const database = this.#database(name);
      await database.importStart(saved.schema);
      for await (const rows of this.#rowsOf(saved, where)) await database.importSlice(rows);
    }
  }

  /** The short part: what {@link prepareImport} prepared takes the place of the live data. */
  async finishImport(data: AppData, where?: BackupOf): Promise<void> {
    const slices: TableDump["rows"][] = [];
    for await (const rows of this.#rowsOf(data.host, where)) slices.push(rows);
    // A database made after the backup goes: the version put back does not know it.
    for (const name of this.#databaseNames())
      if (!(name in data.databases)) await this.#database(name).destroy();
    this.ctx.storage.transactionSync(() => {
      const gone = this.#guestBook().erased();
      loadTables(this.ctx.storage, { schema: data.host.schema, slices }, backedUp);
      this.#guestBook().eraseAgain(gone);
    });
    for (const name of Object.keys(data.databases)) await this.#database(name).importEnd();
    this.#host = null;
    this.#state = null;
    this.#quotas = null;
    this.#databaseSizes.clear();
    this.#config = null;
    this.#open();
    await this.#database(WORK_DATABASE).resumeRuns(this.#caller());
    await this.#arm();
  }

  /** Puts the app's files back, after its data: it can take long, and the app already runs. */
  async importFiles(data: AppData, where: BackupOf): Promise<void> {
    const buckets = this.#fileBuckets();
    if (buckets !== null && data.files !== undefined) {
      const missing = await restoreFiles(
        buckets.files,
        this.ctx.id.toString(),
        buckets.backup,
        where.org,
        where.app,
        data.files,
      );
      if (missing > 0) console.error("restore: files missing from the backup bucket", missing);
    }
  }

  /** Erases the app's host and databases for good: the Organization is deleted. */
  async destroy(): Promise<void> {
    const files = this.env.SF_BLOB_BUCKET;
    if (files !== undefined) {
      const prefix = `files/${this.ctx.id.toString()}/`;
      for (let page = await files.list({ prefix }); ; page = await files.list({ prefix })) {
        if (page.objects.length > 0) await files.delete(page.objects.map((o) => o.key));
        if (!page.truncated) break;
      }
    }
    for (const name of this.#databaseNames()) await this.#database(name).destroy();
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    // A late call finds an app that was never configured, not an error.
    for (const statement of [CONFIG, TICKETS, AUDIT, MAIL, JOINED_TABLE, PAUSED])
      this.ctx.storage.sql.exec(statement);
    this.#mails = new MailQueue(this.ctx.storage.sql);
    this.#chats = new ChatQueue(this.ctx.storage.sql);
    this.#texts = new SmsQueue(this.ctx.storage.sql);
    this.#sockets = this.#openSockets();
    this.#host = null;
    this.#state = null;
    this.#quotas = null;
    this.#databaseSizes.clear();
    this.#config = null;
  }

  #databaseNames(): string[] {
    const row = Array.from(
      this.ctx.storage.sql.exec("SELECT v FROM sf_config WHERE k = 'config'").raw(),
    )[0];
    if (!row) return [];
    const { migrations } = JSON.parse(String(row[0])) as AppHostConfig;
    // An app installed before every app had one may have its runs there all the same.
    return [...new Set([...Object.keys(migrations), WORK_DATABASE])];
  }

  /**
   * The code of the app, for its timers and crons. The platform worker's subclass says where it
   * is (a namespace script, or modules by digest); without it nothing is handed over.
   */
  protected appCode(_digest: string | null = this.codeDigest()): AppCode | null {
    return null;
  }

  /** The app's code, for what runs without a request; `null` while it is paused too. */
  #liveCode(): AppCode | null {
    return this.#paused() === null ? this.appCode() : null;
  }

  /** Why the app is paused now, as its callers are told; `null` when it runs. */
  #paused(): HostError | null {
    const row = Array.from(this.ctx.storage.sql.exec("SELECT since, message FROM sf_paused").raw());
    const [since, message] = row[0] ?? [];
    return since === undefined || Date.parse(String(since)) > Date.now()
      ? null
      : hostError("unavailable", String(message));
  }

  /** Whether the app is paused, and the mails that wait for an admin. */
  pauseFacts(): { paused: boolean; heldMails: number } {
    return { paused: this.#paused() !== null, heldMails: this.#mails.held() };
  }

  /**
   * Pauses the app from `since` on (an owner may have been given time), or lets it run again
   * (`null`): it answers nothing, no job, webhook, mail, chat or text message leaves, its calls to the host are
   * refused and its data stays as it is. Back in service, its messages, timers and workflows go on
   * within its quotas, and the crons missed meanwhile are skipped. `mails` says what becomes of
   * those that waited: `hold` keeps them until {@link settleHeldMails}, and drops the others.
   */
  async pause(
    paused: { since: string; message: string } | null,
    mails: "send" | "hold",
  ): Promise<void> {
    const before = this.#paused();
    const { sql } = this.ctx.storage;
    if (paused === null) sql.exec("DELETE FROM sf_paused");
    else
      sql.exec(
        "INSERT OR REPLACE INTO sf_paused (one, since, message) VALUES (1, ?, ?)",
        paused.since,
        paused.message,
      );
    const now = this.#paused();
    const host = this.#open();
    if (now !== null) this.#closeSockets();
    if (before !== null && mails === "hold") {
      this.#mails.hold();
      this.#chats.drop();
      this.#texts.drop();
    }
    if ((before === null) !== (now === null)) {
      const nobody = { kind: "none", id: null } as const;
      host?.note(now === null ? "app.resume" : "app.pause", null, nobody);
      const crons = this.#config?.crons ?? [];
      const missed = now === null ? (this.#state?.dueCrons(this.#now(), crons) ?? []) : [];
      this.#state?.cronsFired(missed, this.#now(), crons);
      for (const { name } of missed) host?.note("schedule.skipped", name, nobody);
    }
    await this.#arm();
  }

  /** The mails held since a pause leave now, or are dropped. How many there were. */
  async settleHeldMails(how: "send" | "drop"): Promise<number> {
    this.#open();
    const ids = this.#mails.settleHeld(how);
    if (how === "drop") {
      for (const id of ids) this.#mails.keepNews(id, { status: "failed", reason: "dropped" });
      await this.#tellMails();
    }
    await this.#arm();
    return ids.length;
  }

  /** Pages of a paused app hear nothing more. */
  #closeSockets(): void {
    for (const ws of this.ctx.getWebSockets()) {
      this.#sockets.forget(ws);
      ws.close(1013, "This app is paused.");
    }
  }

  /**
   * Runs a request in another app of the Organization as a person, for a bridge call: through
   * that app's own host and ticket, as the front door would. The platform worker's subclass does
   * it (`bridgeDispatch`); without it, bridges are unavailable.
   */
  protected runIn(_target: BridgeTarget, _request: Request): Promise<Response> | null {
    return null;
  }

  /**
   * Who sends this app's mails. The platform worker's subclass says (Email Service); without it,
   * mails are kept in the host as on a developer's machine (`captured`). `app` is its name in
   * addresses.
   */
  protected mailer(_where: { org: string; app: string }): AppMailer | null {
    return null;
  }

  /**
   * How the app's calls outside leave (`http.fetch`): from this host, never from the app's own
   * code, which has no network. The tests answer with a recording instead.
   */
  protected outside(): Outside {
    return outsideFetch((url, init) => fetch(url, { ...init, cache: "no-store" }));
  }

  /** The connections to the databases of its connectors. */
  #databases: Databases | undefined;

  /** How the app's statements reach its databases. The tests answer them with a recording. */
  protected database(): HostDeps["database"] {
    this.#databases ??= new Databases(socketTo, IDLE_DATABASE_MS);
    return (query) => this.#databases!.query(query);
  }

  /** How a call to a model leaves, from this host. The tests answer it themselves. */
  protected provider(): GatewayOptions["send"] {
    return (url, init) => fetch(url, init);
  }

  /** The app's AI: the Organization's Org Host has the settings, the keys and the counts. */
  #ai(config: AppHostConfig, clock: Parameters<typeof recordedAi>[2]): AiService | undefined {
    if (config.ai !== undefined) return recordedAi(durableSql(this.ctx.storage), config.ai, clock);
    const org = this.#orgOf(config);
    const ns = this.env.SF_ORG_HOST;
    if (org === null || ns === undefined) return undefined;
    const app = config.slug ?? defaultAddress(config.setup.app.id);
    return aiGateway(
      {
        models: () => euStub(ns, org).aiModels(),
        reserve: async (request) => {
          const outcome = await euStub(ns, org).aiReserve({ ...request, app });
          if (!outcome.ok) throw new Failure(outcome.error);
          return outcome.result;
        },
        settle: (id, real) => euStub(ns, org).aiSettle(id, real),
      },
      { send: this.provider() },
    );
  }

  /** Who runs the app's bridge calls and hears its events: its Organization's other apps. */
  protected bridges(): Pick<HostDeps, "bridge" | "publish"> {
    const org = this.#config === null ? null : this.#orgOf(this.#config);
    return org === null
      ? {}
      : {
          bridge: (call) => this.#bridge(org, call),
          publish: (event) => this.#publish(org, event),
        };
  }

  /** A connection to an Organization's mail server. */
  protected connectMail(where: Parameters<MailConnect>[0]): MailSocket {
    return connect(
      { hostname: where.host, port: where.port },
      { secureTransport: where.tls ? "on" : "starttls", allowHalfOpen: false },
    );
  }

  /**
   * The mailer of this app: its Organization's own server, or the platform's when it is installed
   * in an Organization of a platform that sends.
   */
  #mailer(): AppMailer | null {
    const [storage, app] = this.#config?.name?.split("/") ?? [];
    const org = this.#config?.address ?? storage;
    return org === undefined || app === undefined || org === "" || app === ""
      ? null
      : this.#mailerOf(app, this.mailer({ org, app: this.#config?.slug ?? defaultAddress(app) }));
  }

  #mailerOf(app: string, platform: AppMailer | null): AppMailer | null {
    const sender = this.#config?.sender;
    if (sender === undefined) return platform;
    return smtpMailer(
      sender,
      this.#config?.slug ?? defaultAddress(app),
      async () => this.#mailList()?.secretValue(app, MAIL_PASSWORD, null),
      (where) => this.connectMail(where),
      platform?.mailbox,
    );
  }

  /** Where the app's mails leave from, from now on; null for the platform's own address. */
  async setMailSender(sender: MailSender | null): Promise<void> {
    if (!this.#open() || this.#config === null) return;
    const { sender: _before, ...config } = this.#config;
    this.#config = sender === null ? config : { ...config, sender };
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_config (k, v) VALUES ('config', ?)",
      JSON.stringify(this.#config),
    );
    // The host names the address of each mail: a new one with the new address.
    this.#host = null;
    this.#open();
    await this.#arm();
  }

  /** Where people open the app from now on: a domain of the Organization's, or its first address. */
  setDomain(domain: string | null): void {
    if (!this.#open() || this.#config === null) return;
    const { domain: _before, ...config } = this.#config;
    this.#config = domain === null ? config : { ...config, domain };
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_config (k, v) VALUES ('config', ?)",
      JSON.stringify(this.#config),
    );
  }

  /** Whether an app of the platform answers at `host`, a domain of an Organization's own. */
  protected async servedHere(_host: string): Promise<boolean> {
    return false;
  }

  /** Sends one mail to `to` at once, for an admin who tries the settings: what stops it. */
  async testMail(to: string): Promise<MailTest> {
    const mailer = this.#open() ? this.#mailer() : null;
    const none = { from: null, sent: false, step: "setup" as const };
    if (mailer === null) return { ...none, reason: "No mail leaves this server yet." };
    const from = mailer.sender(undefined);
    const id = `eml_test_${crypto.randomUUID()}`;
    const failed = (step: MailTest["step"], reason: string) => ({
      from: from.email,
      sent: false,
      step,
      reason,
    });
    try {
      const { refused } = await mailer.send({
        message_id: id,
        at: new Date().toISOString(),
        from,
        to: [{ email: to }],
        cc: [],
        bcc: [],
        reply_to: null,
        subject: `Test of ${from.name ?? from.email}`,
        text: `This app can send mail from ${from.email}.\n`,
        html: null,
        attachments: [],
        tag: null,
        headers: { "Auto-Submitted": "auto-generated" },
        request_id: null,
        actor: { kind: "none", id: null },
      });
      const [no] = refused;
      return no === undefined
        ? { from: from.email, sent: true, step: null, reason: null }
        : failed("recipient", no.reason);
    } catch (error) {
      return error instanceof SmtpError
        ? failed(error.step, error.message)
        : failed("content", String((error as { code?: unknown }).code ?? error));
    }
  }

  /**
   * Sends the mails that are due, then tells the app what became of each. A mail given up is
   * logged without its addresses.
   */
  async #sendMails(): Promise<void> {
    const mailer = this.#open() ? this.#mailer() : null;
    if (mailer === null || this.#config?.now !== undefined || this.#paused() !== null) return;
    await this.#mails.sendDue(
      mailer,
      async (emails) => (await this.#mailList()?.blockedMail(emails)) ?? [],
      ({ id, attempts, code }) =>
        console.error(
          JSON.stringify({
            source: "platform",
            event: "app.mail_failed",
            host: this.#config?.name,
            id,
            reason: code,
            attempts,
          }),
        ),
    );
    await this.#tellMails();
  }

  /** The Org Host, which keeps the addresses no app of the Organization writes to any more. */
  #mailList(): DurableObjectStub<DirectoryHost> | null {
    const org = this.#config?.name?.split("/")[0];
    const ns = this.env.SF_ORG_HOST;
    if (ns === undefined || org === undefined || org === "") return null;
    return euStub(ns, org);
  }

  /**
   * Tells what became of the mails: to `email.get`, to the triggers of the app and, for an
   * address that must not be written to again, to the Organization. Each may hear twice of the
   * same news when the host stops in between, and none misses any.
   */
  async #tellMails(): Promise<void> {
    await this.#mails.tellDue(async (id, news) => {
      const [state, config] = [this.#state, this.#config];
      if (state === null || config === null) return;
      const changes = state.mailChanges(id, news);
      if (mailBlocks(news.status))
        for (const { email } of changes)
          await this.#mailList()?.blockMail({
            email,
            why: news.status,
            reason: news.reason ?? null,
            app: config.setup.app.id,
          });
      const runs = mailRuns(config.mail ?? {}, changes);
      if (runs.length > 0) await this.#database(WORK_DATABASE).startRuns(runs, this.#caller());
      state.noteMail(changes);
    });
  }

  /** What the provider says of a mail that left: `bounced` when the address does not exist. */
  async mailNews(id: string, news: MailNews): Promise<void> {
    if (!this.#open()) return;
    this.#mails.keepNews(id, news);
    await this.#tellMails();
    await this.#arm();
  }

  /** The same, of the mail the provider names `provider`; false when none left under that name. */
  async mailEvent(provider: string, news: MailNews): Promise<boolean> {
    const id = this.#open() ? this.#mails.sentAs(provider) : null;
    if (id === null) return false;
    await this.mailNews(id, news);
    return true;
  }

  /** The way to the chat tools. */
  protected chatPost(): ChatPost {
    return postChat;
  }

  /** The address an admin gave a channel of the app, from the Organization's Vault. */
  async #chatAddress(channel: string): Promise<string | undefined> {
    const app = this.#config?.setup.app.id;
    return app === undefined
      ? undefined
      : await this.#mailList()?.secretValue(app, chatSecret(channel), null);
  }

  async #postChats(): Promise<void> {
    if (!this.#open() || this.#config?.now !== undefined || this.#paused() !== null) return;
    await this.#chats.postDue(
      this.chatPost(),
      (channel) => this.#chatAddress(channel),
      this.#origin().origin ?? null,
    );
  }

  /** Posts one message in a channel at once, for an admin who tries it: what stops it. */
  async testChat(channel: string): Promise<ChatTest> {
    const address = this.#open() ? await this.#chatAddress(channel) : undefined;
    const tool = address === undefined ? null : chatTool(address);
    if (address === undefined || tool === null) return { tool: null, posted: false, reason: null };
    const text = `This is a test: the channel \`${channel}\` of the app is connected here.`;
    const body = chatBody(tool, { id: "cht_test", channel, text }, null);
    const answer = await this.chatPost()(address, body);
    return { tool, posted: answer.posted, reason: answer.posted ? null : answer.reason };
  }

  /** What the app posted in its channels, latest first; never the text. */
  chatLog(limit: number): ChatLogLine[] {
    this.#open();
    return this.#chats.log(limit);
  }

  /** The way to the providers of text messages. */
  protected smsAsk(): SmsAsk {
    return askProvider;
  }

  async #sendTexts(): Promise<void> {
    if (!this.#open() || this.#config?.now !== undefined || this.#paused() !== null) return;
    const app = this.#config?.setup.app.id;
    const org = this.#mailList();
    if (app === undefined || org === null) return;
    await this.#texts.sendDue(this.smsAsk(), () => org.smsRoute(app));
  }

  /** The text messages of the app, latest first, and how many it sent this month. */
  smsLog(limit: number): { used: number; messages: SmsLogLine[] } {
    this.#open();
    return { used: this.#texts.usedThisMonth(), messages: this.#texts.log(limit) };
  }

  /** The mails of the app, sent and received, latest first; never their content. */
  mailLog(limit: number): MailLogLine[] {
    this.#open();
    return this.#state?.mailLog(limit) ?? [];
  }

  /** A mail for one of the app's addresses; accepted once its trigger is sure to run. */
  async receiveMail(mail: IncomingMail): Promise<MailAnswer> {
    const host = this.#open();
    if (host === null)
      return { accepted: false, later: false, reason: "There is no such address." };
    if (this.#paused() !== null)
      return { accepted: false, later: true, reason: "This app is paused." };
    // Only a proven sender is taken for a person of the Organization.
    const person =
      mail.auth.dmarc === "pass"
        ? await this.#mailList()?.memberByEmail(mail.from.email)
        : undefined;
    return host.receiveMail(mail, {
      member: () => (person && !person.disabled ? person.id : undefined),
      start: (run) => this.#database(WORK_DATABASE).startRuns([run], this.#caller()),
    });
  }

  /**
   * Notes the label of the app's addresses where a mail's own is too long for it (mail-address.ts).
   * The platform worker's subclass does, in the control plane.
   */
  protected async noteMailLabel(_label: string): Promise<void> {}

  /**
   * Runs a bridge call (Bridges v1): the Org Host says where it goes, then the provider's action
   * runs as the person, or for this app when it calls by itself, through the provider's own host
   * and ticket, as a request from the door.
   */
  async #bridge(org: string, call: BridgeCall): Promise<BridgeAnswer> {
    const ns = this.env.SF_ORG_HOST;
    if (ns === undefined) throw new Failure(hostError("unavailable", "No Organization here."));
    const route = await euStub(ns, org).bridgeTarget(
      call.from,
      call.consumed,
      call.person,
      call.person === null ? null : (this.#sessions.get(call.person) ?? null),
    );
    if (!route.ok) throw new Failure(hostError(route.kind, route.message));
    if ("refused" in route) return { error: route.refused };
    const running = this.runIn(
      { ...route, hops: call.hops + 1 },
      new Request(`https://bridge.internal/api/${route.action}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(call.input ?? {}),
      }),
    );
    if (running === null)
      throw new Failure(hostError("unavailable", "Other apps cannot be reached from here."));
    const response = await running;
    return bridgeAnswer(response.status, await response.json().catch(() => null));
  }

  /**
   * Tells the apps that consume an event of this one: each keeps it as a run of its own, which
   * waits while that app is paused. When one of them does not answer, the others are told all the
   * same, and telling again starts nothing twice.
   */
  async #publish(org: string, event: BridgeEvent): Promise<number> {
    const ns = this.env.SF_ORG_HOST;
    if (ns === undefined) return 0;
    const { from, name } = event;
    const { provides, subscribers } = await euStub(ns, org).bridgeSubscribers(from, name);
    const due = subscribers.flatMap(({ host, bridges }) => {
      const runs = bridgeRuns(bridges, event, provides);
      return runs.length === 0 ? [] : [{ host, runs }];
    });
    const told = await Promise.allSettled(
      due.map(({ host, runs }) =>
        euStub(this.env.SF_APP_HOST, host).startBridgeRuns({ from, name }, runs),
      ),
    );
    const failed = told.find((t) => t.status === "rejected");
    if (failed !== undefined) throw new Failure(hostError("unavailable", String(failed.reason)));
    return due.length;
  }

  /** Another app's event for this one: the runs of its triggers. */
  async startBridgeRuns(event: Pick<BridgeEvent, "from" | "name">, runs: Start[]): Promise<void> {
    const host = this.#open();
    if (host === null) throw new Error("No app is installed on this host yet.");
    await this.#database(WORK_DATABASE).startRuns(runs, this.#caller());
    host.note("bridge.event", event.name, { kind: "app", id: event.from });
  }

  /** The bundle this host serves, as its last configuration said; `null` before one. */
  protected codeDigest(): string | null {
    return this.#open() ? (this.#config?.digest ?? null) : null;
  }

  /** The name of this host (`<org>/<app>`), as the front door names it. */
  protected hostName(): string {
    return (this.#open() ? this.#config?.name : undefined) ?? this.ctx.id.toString();
  }

  override async alarm(): Promise<void> {
    await this.wake();
  }

  /**
   * Hands the app what is due by the host's clock: the messages and timers of apps built before
   * runs, and the crons, each a run of the app's database. Then sets the alarm for what comes next. */
  async wake(): Promise<{ messages: number; timers: number; runs: number }> {
    const handed = { messages: 0, timers: 0, runs: 0 };
    await this.#sendMails();
    await this.#postChats();
    await this.#sendTexts();
    const state = this.#open() ? this.#state : null;
    const quotas = this.#quotas;
    const config = this.#config;
    const code = this.#liveCode();
    if (config?.name !== undefined && state && quotas && code) {
      // To the millisecond: a timer set for 10:00:00.250 is due when the alarm rings then.
      const now = config.now ?? new Date().toISOString();
      // Past its quota of jobs, the rest waits where it is: nothing is lost.
      const { batches, dropped } = state.leaseMessages(now, Math.min(MESSAGES, quotas.jobsLeft()));
      for (const message of dropped)
        console.error(
          JSON.stringify({
            source: "platform",
            event: "queue.message_dropped",
            host: config.name,
            ...message,
          }),
        );
      for (const messages of batches.values()) quotas.jobsHanded(messages.length);
      for (const [queue, messages] of batches) {
        await this.#deliver(config.name, code, state, queue, messages);
        handed.messages += messages.length;
      }
      const timers = state.dueTimers(now, quotas.jobsLeft());
      quotas.jobsHanded(timers.length);
      for (const timer of timers) {
        const fired = await this.#fire(config.name, code, {
          type: "schedule.fire",
          schedule: timer.schedule,
          source: "timer",
          timer_id: timer.id,
          run_id: timer.id,
          scheduled_at: timer.runAt,
          payload: timer.payload,
        });
        // A timer that failed stays: it comes back after a growing delay.
        if (fired) state.timerDone(timer.id);
        handed.timers += 1;
      }
      // Past the quota a cron stays due: it starts a run once there is room again.
      const crons = quotas.jobsLeft() > 0 ? state.dueCrons(now, config.crons ?? []) : [];
      if (crons.length > 0) {
        await this.#database(WORK_DATABASE).startCrons(crons, this.#caller());
        // Only now: a host that stops in between starts the same runs again, which changes nothing.
        state.cronsFired(crons, now, config.crons ?? []);
      }
      // With a fixed clock no alarm rings in the database: its runs are handed over here.
      if (config.now !== undefined) {
        // As it is: the types of an RPC do not end on JSON, which holds itself.
        const database = this.#database(WORK_DATABASE) as unknown as {
          leaseRuns(now: number): Promise<LeasedRun[]>;
          releaseRuns(runs: Attempt[], wake: number): Promise<void>;
        };
        const leased = await database.leaseRuns(Date.parse(now));
        const later = (await this.drive(leased))?.later;
        if (later !== undefined) await database.releaseRuns(later.runs, later.wake);
        await Promise.all(this.#driving.values());
        handed.runs = leased.length - (later?.runs.length ?? 0);
      }
    }
    await this.#arm();
    return handed;
  }

  /** The runs in hand: what the database asks about, to start again those of a host that stopped. */
  readonly #driving = new Map<string, Promise<void>>();
  #held: Attempt[] = [];

  /**
   * Hands runs to the app, side by side, and answers at once with every attempt in hand; `null`
   * when the app has no code here. Past its quota of jobs, the rest waits: `later`. The database calls it when runs are due and again while some
   * go on, which also keeps this host awake for them.
   */
  async drive(leased: LeasedRun[]): Promise<Driven | null> {
    // Paused: nothing starts, and what was in hand is not taken for lost.
    if (this.#paused() !== null)
      return {
        held: this.#held,
        later: { runs: leased.map(attemptOf), wake: Date.now() + NO_CODE_WAIT },
      };
    const name = this.#open() ? this.#config?.name : undefined;
    const code = this.#liveCode();
    const quotas = this.#quotas;
    if (name === undefined || code === null || quotas === null) return null;
    const room = quotas.jobsLeft();
    const [now, later] = [leased.slice(0, room), leased.slice(room)];
    quotas.jobsHanded(now.length);
    for (const run of now) {
      const attempt = attemptOf(run);
      const key = `${attempt.attempt} ${attempt.id}`;
      const over = this.#advance(name, code, run).finally(() => {
        this.#driving.delete(key);
        this.#held = this.#held.filter((held) => held !== attempt);
      });
      this.#held.push(attempt);
      this.#driving.set(key, over);
      this.ctx.waitUntil(over);
    }
    if (later.length === 0) return { held: this.#held };
    const wake = quotas.jobsAgain() ?? Date.now() + RUN_CHECK;
    return { held: this.#held, later: { runs: later.map(attemptOf), wake } };
  }

  /** The script of a compute, in the version that serves. The platform worker's subclass reads it. */
  protected async computeScript(_path: string): Promise<Uint8Array<ArrayBuffer> | null> {
    return null;
  }

  /** The computes in hand: what the database asks about, as for the runs. */
  #computing: ComputeTry[] = [];

  /**
   * Takes computes to their boxes, and answers at once with every one in hand. What the quota of
   * the day has no room for waits: `later`.
   */
  async driveComputes(leased: LeasedCompute[]): Promise<DrivenComputes> {
    const config = this.#open() ? this.#config : null;
    const quotas = this.#quotas;
    if (this.#paused() !== null || config === null || quotas === null)
      return {
        held: this.#computing,
        later: { computes: leased, wake: Date.now() + NO_CODE_WAIT },
      };
    const later: ComputeTry[] = [];
    let wake = 0;
    for (const one of leased) {
      const again = quotas.computeAgain(config.computes?.[one.name]?.timeoutSeconds ?? 0);
      if (again !== null) {
        later.push(one);
        wake = Math.max(wake, again);
        continue;
      }
      this.#computing.push(one);
      this.ctx.waitUntil(
        this.#compute(config, quotas, one).finally(() => {
          this.#computing = this.#computing.filter((held) => held !== one);
        }),
      );
    }
    return {
      held: this.#computing.map(({ run, step, attempt }) => ({ run, step, attempt })),
      ...(later.length === 0 ? {} : { later: { computes: later, wake } }),
    };
  }

  async #compute(config: AppHostConfig, quotas: Quotas, one: LeasedCompute): Promise<void> {
    const database = this.#database(WORK_DATABASE);
    const bucket = this.env.SF_BLOB_BUCKET;
    const files = this.#host!.files;
    const base = prefixOf(this.ctx.id.toString(), WORK_DATABASE);
    const tried = await driveCompute(`${this.ctx.id.toString()}\n${one.run}\n${one.step}`, one, {
      declared: config.computes ?? {},
      box: (size, id) => computeBox(this.env, size, id),
      script: (path) => this.computeScript(path),
      read: async (key) => {
        const object = await bucket?.get(base + key);
        if (object) return { size: object.size, body: object.body };
        const kept = await files.get(WORK_DATABASE, key);
        if (kept === null) return null;
        const bytes = kept.body as Uint8Array<ArrayBuffer>;
        return { size: bytes.length, body: new Blob([bytes]).stream() };
      },
      check: (left) => this.#host!.checkComputed(left),
      save: async (key, body, size, contentType) => {
        const whole = body.pipeThrough(new FixedLengthStream(size));
        if (bucket !== undefined)
          return void (await bucket.put(base + key, whole, { httpMetadata: { contentType } }));
        const bytes = new Uint8Array(await new Response(whole).arrayBuffer());
        await files.put(WORK_DATABASE, { key, body: bytes, contentType, metadata: {} });
      },
      wanted: (asked) => database.wantsCompute(asked),
      quotas,
    });
    const error =
      "broken" in tried
        ? tried.broken
        : "answer" in tried && tried.answer.status === "failed"
          ? tried.answer.error
          : null;
    if (error !== null)
      console.error(
        JSON.stringify({
          source: "platform",
          event: "compute.failed",
          host: config.name,
          name: one.name,
          error,
        }),
      );
    if ("unwanted" in tried) return;
    // When the database does not hear it, it hands the compute over again: the box is gone, and
    // the script starts again.
    const { run, step, attempt } = one;
    await database.endCompute({ run, step, attempt }, tried, this.#caller());
  }

  /**
   * What another service posted at `/_sf/hooks/<name>`. It hears "received" once the delivery
   * is kept; the app gets it right after, and again later when it fails.
   */
  async webhook(name: string, delivery: Delivery): Promise<{ status: number; text: string }> {
    const config = this.#open() ? this.#config : null;
    const paused = this.#paused();
    if (paused !== null) return { status: 503, text: "This app is paused: try again later." };
    const webhooks = new Map(Object.entries(config?.webhooks ?? {}));
    const webhook = webhooks.get(name);
    if (config === null || webhook === undefined)
      return { status: 404, text: "No webhook at this address." };
    const secret = await this.#secret(config, webhook.secret);
    if (secret === undefined)
      return { status: 503, text: "The secret of this webhook is not set yet." };
    const { received, ...answer } = await receiveWebhook(webhook, secret, delivery, Date.now());
    if (received !== undefined)
      await this.#database(WORK_DATABASE).startWebhook(name, received, this.#caller());
    return answer;
  }

  /** One attempt of a run: the app does it, the database keeps what became of it. */
  async #advance(host: string, live: AppCode, leased: LeasedRun): Promise<void> {
    const { run, steps, hops } = leased;
    const code = run.kind === "workflow" ? await this.#versionFor(host, live, leased) : live;
    const requestId = crypto.randomUUID();
    const end = this.#begin({
      id: requestId,
      kind: run.kind === "event" ? "queue" : run.kind,
      name: run.name,
    });
    const answer =
      typeof code === "string"
        ? { status: 503, reply: null, error: { type: "VersionGone", message: code } }
        : await this.#callBack(host, code, RUN_CALLBACK, {
            requestId,
            actor: { kind: "job", name: run.name, run: run.id },
            hops,
            body: { type: "run.advance", run, steps },
          });
    let outcome: RunOutcome;
    // An app built before runs knows its crons by their own callback.
    if (answer.status === 404 && run.kind === "cron")
      outcome = await this.#legacyCron(host, live, run);
    else {
      const reply = answer.reply as { state?: unknown; error?: unknown } | null;
      const error =
        typeof reply?.error === "string"
          ? reply.error
          : (answer.error?.message ?? `The app answered ${answer.status}.`);
      outcome = reply?.state === "done" ? { ok: true } : { ok: false, error: error.slice(0, 2000) };
    }
    end({ ok: outcome.ok, ...(answer.error === undefined ? {} : { error: answer.error }) });
    try {
      // Cut by a pause, which is not its fault: it is tried again once the app runs.
      if (!outcome.ok && this.#paused() !== null)
        return await this.#database(WORK_DATABASE).releaseRuns(
          [attemptOf(leased)],
          Date.now() + NO_CODE_WAIT,
        );
      await this.#database(WORK_DATABASE).finishRun(attemptOf(leased), outcome, this.#caller());
    } catch {
      // No longer in hand here: the database takes the run back at its next ring.
    }
  }

  /**
   * The version of the app a workflow goes on with: the live one if its code takes the same path
   * to where the run stands, else the one that had it. Every version stays in the code store. In
   * words, why the one it needs may not run any more.
   */
  async #versionFor(host: string, live: AppCode, leased: LeasedRun): Promise<AppCode | string> {
    const digest = this.codeDigest();
    const { run, code: last } = leased;
    if (digest === null || last === digest) return live;
    if (last !== null) {
      const { reply } = await this.#callBack(host, live, REPLAY_CALLBACK, {
        requestId: crypto.randomUUID(),
        actor: { kind: "job", name: run.name, run: run.id },
        body: { type: "run.replay", run, steps: stepsAtRest(leased) },
      });
      const answer = RunReplayReply.safeParse(reply);
      const older = this.appCode(last);
      if (older !== null && !(answer.success && follows(leased, answer.data)))
        return (await this.#goneVersion(last)) ?? older;
    }
    await this.#database(WORK_DATABASE)
      .ranBy(attemptOf(leased), digest)
      // Not kept: the next attempt looks again.
      .catch(() => {});
    return live;
  }

  /**
   * What the app holds of a person of the Organization, or their erasure, by its live version. It
   * fails with why, for the owner, when that version cannot answer.
   */
  async askPerson(person: string, ask: PersonAsk["ask"]): Promise<PersonAskReply> {
    const failed = (error: string): PersonAskReply => ({ state: "failed", error });
    const name = this.#open() ? this.#config?.name : undefined;
    if (this.#paused() !== null) return failed("it is paused");
    const code = this.#liveCode();
    if (name === undefined || code === null) return failed("it has no version in service");
    const { status, reply, error } = await this.#callBack(name, code, PERSON_CALLBACK, {
      requestId: crypto.randomUUID(),
      actor: { kind: "job", name: "_sf.person", run: `person@${this.#now()}` },
      body: { type: "person.ask", person, ask },
    });
    if (status === 404) return failed("it was built before it could: deploy it again");
    const answer = PersonAskReply.safeParse(reply);
    return answer.success ? answer.data : failed(error?.message ?? "it gave no answer");
  }

  async #goneVersion(digest: string): Promise<string | null> {
    const [config, ns] = [this.#config, this.env.SF_ORG_HOST];
    const org = config === null ? null : this.#orgOf(config);
    if (config === null || ns === undefined || org === null) return null;
    return euStub(ns, org).goneVersion(config.setup.app.id, digest);
  }

  async #legacyCron(host: string, code: AppCode, run: LeasedRun["run"]): Promise<RunOutcome> {
    const { reply } = await this.#callBack(host, code, SCHEDULE_CALLBACK, {
      requestId: crypto.randomUUID(),
      actor: { kind: "job", name: run.name, run: run.id },
      body: {
        type: "schedule.fire",
        schedule: run.name,
        source: "cron",
        timer_id: null,
        run_id: run.id,
        scheduled_at: run.scheduled_at,
        payload: null,
      },
    });
    return (reply as { ok?: unknown } | null)?.ok === true
      ? { ok: true }
      : { ok: false, error: "The job failed: its log says why." };
  }

  #caller(): DatabaseCaller {
    return { host: this.ctx.id.toString(), now: this.#config?.now };
  }

  /**
   * Hands the messages of a queue to the app. One it neither acknowledges nor asks again comes
   * back when its lease ends, as when the app did not answer.
   */
  async #deliver(
    host: string,
    code: AppCode,
    state: HostState,
    queue: string,
    messages: DueMessage[],
  ): Promise<void> {
    // Each message is a run of its own, under the id the app gives it (the SDK's worker).
    const batch = crypto.randomUUID();
    const ends = new Map(
      messages.map((m) => [
        m.id,
        this.#begin({ id: `${batch}:${m.id}`, kind: "queue", name: queue }),
      ]),
    );
    const { reply: answer, error } = await this.#callBack(host, code, QUEUE_CALLBACK, {
      requestId: batch,
      actor: { kind: "job", name: `queue:${queue}`, run: messages[0]!.id },
      body: { type: "queue.deliver", queue, messages },
    });
    const reply = answer as { ack?: unknown; retry?: unknown } | null;
    const ours = new Set(messages.map((m) => m.id));
    for (const id of Array.isArray(reply?.ack) ? (reply.ack as unknown[]) : [])
      if (typeof id === "string" && ours.has(id)) {
        state.messageDone(id);
        ends.get(id)?.({ ok: true });
        ends.delete(id);
      }
    for (const end of ends.values()) end({ ok: false, ...(error === undefined ? {} : { error }) });
    const now = this.#config?.now ?? new Date().toISOString();
    for (const entry of Array.isArray(reply?.retry) ? (reply.retry as unknown[]) : []) {
      const { id, delay_seconds: delay } = (entry ?? {}) as Record<string, unknown>;
      if (typeof id === "string" && ours.has(id))
        state.messageRetry(id, now, typeof delay === "number" ? delay : 0);
    }
  }

  async #fire(host: string, code: AppCode, body: Record<string, unknown>): Promise<boolean> {
    const requestId = crypto.randomUUID();
    const end = this.#begin({
      id: requestId,
      kind: body.source === "cron" ? "cron" : "timer",
      name: String(body.schedule),
    });
    const { reply, error } = await this.#callBack(host, code, SCHEDULE_CALLBACK, {
      requestId,
      actor: { kind: "job", name: String(body.schedule), run: String(body.run_id) },
      body,
    });
    const ok = (reply as { ok?: unknown } | null)?.ok === true;
    end({ ok, ...(error === undefined ? {} : { error }) });
    return ok;
  }

  /** A run the host starts itself; what it returns is called with how it ended. */
  #begin(start: RunStart): (end: RunEnd) => void {
    const at = Date.now();
    this.#telemetry.open(start);
    return (end) => this.#telemetry.close(start, end, Date.now() - at);
  }

  /**
   * Calls the app back for its own work, with a ticket of the job: a null reply unless it answers
   * 200, and why when it did not answer at all.
   */
  async #callBack(
    host: string,
    code: AppCode,
    url: string,
    {
      actor,
      body,
      requestId,
      hops = 0,
    }: { actor: TicketActor; body: Record<string, unknown>; requestId: string; hops?: number },
  ): Promise<{ status: number; reply: unknown; error?: RunEnd["error"] }> {
    try {
      const ticket = await this.#issue(actor, requestId, JOB_TICKET_SECONDS, hops);
      const exports = (
        this.ctx as unknown as {
          exports: { HostCapability(o: { props: CapabilityProps }): unknown };
        }
      ).exports;
      const capability = exports.HostCapability({ props: { host, ticket } });
      const response = await code.entrypoint({ host: capability, ...this.#origin() }).fetch(
        new Request(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-stackforge-request-id": requestId,
            ...instanceHeader(this.#config?.address ?? ""),
          },
          body: JSON.stringify(body),
          // One job that never ends must not keep the others waiting.
          signal: AbortSignal.timeout(CALLBACK_MS),
        }),
      );
      const { status } = response;
      return { status, reply: status === 200 ? await response.json() : null };
    } catch (error) {
      return { status: 0, reply: null, error: appStopped(error) };
    }
  }

  /**
   * The alarm at the earliest message, timer, cron or mail. None with a fixed clock (the tests drive it),
   * nor while nothing could take the work: it would ring again at once.
   */
  async #arm(): Promise<void> {
    if (!this.#open() || this.#config?.now !== undefined) return;
    if (this.#config?.name === undefined) return;
    const next = this.#liveCode() === null ? null : (this.#state?.nextWake() ?? null);
    const paused = this.#paused() !== null;
    const mail = this.#mailer() === null || paused ? null : this.#mails.nextDue();
    const chat = paused ? null : this.#chats.nextDue();
    const text = paused ? null : this.#texts.nextDue();
    const times = [
      // An app over its quota of jobs is not rung before it may have more.
      ...(next === null ? [] : [Math.max(Date.parse(next), this.#quotas?.jobsAgain() ?? 0)]),
      ...(mail === null ? [] : [mail]),
      ...(chat === null ? [] : [chat]),
      ...(text === null ? [] : [text]),
    ];
    const at = times.length === 0 ? null : Math.min(...times);
    const current = await this.ctx.storage.getAlarm();
    if (at === null) {
      if (current !== null) await this.ctx.storage.deleteAlarm();
    } else if (current !== at) await this.ctx.storage.setAlarm(at);
  }

  #now(): string {
    return this.#config?.now ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  /**
   * The ticket of one request (C9, `sft1`): signed with this host's key, it says who asks and
   * lives a few minutes. Nothing is written: the host checks the MAC on each call. A request over
   * what the app may serve in a minute gets none, but why, and leaves no run.
   */
  async issueRequestTicket(
    actor: TicketActor,
    requestId: string,
    run?: RunStart,
    hops = 0,
  ): Promise<{ ticket: string; origin?: string } | { refused: HostError }> {
    const paused = this.#paused();
    if (paused !== null) return { refused: paused };
    const host = this.#open();
    // A machine, or an app that calls by itself, counts as one person does.
    const who =
      actor.kind === "user"
        ? actor.person
        : actor.kind === "machine"
          ? actor.machine
          : actor.kind === "app"
            ? actor.app
            : null;
    const refused = host !== null && who !== null ? this.#quotas?.request(who) : undefined;
    if (refused) return { refused };
    if (actor.kind === "app")
      host?.note("bridge.serve", run?.name ?? null, { kind: "app", id: actor.app });
    if (run !== undefined) this.#telemetry.open(run);
    const ticket = await this.#issue(actor, requestId, this.requestTicketSeconds(), hops);
    return { ticket, ...this.#origin() };
  }

  /** Where people reach the app (`app.url`); nothing on a host without a domain. */
  #origin(): { origin?: string } {
    const { SF_DOMAIN: domain } = this.env;
    const [storage, app] = this.#config?.name?.split("/") ?? [];
    if (domain === undefined || !storage || !app) return {};
    if (this.#config?.domain !== undefined) return { origin: `https://${this.#config.domain}` };
    const slug = this.#config?.slug ?? defaultAddress(app);
    return { origin: appOrigin(slug, this.#config?.address ?? storage, domain) };
  }

  /**
   * The ticket of a request at the public address of the app. Its `id` holds for a day: the app
   * counts the calls of one visitor with it, and learns no address. A guest who signed in keeps
   * their own, and has no proof of work to give.
   */
  async issueVisitorTicket(
    { visitor, guest, link: secret, proof }: Visitor,
    requestId: string,
    run: RunStart,
  ): Promise<
    | { ticket: string; who: Outsider; origin?: string }
    | { refused: HostError }
    | { closed: true }
    | { challenge: string }
  > {
    const paused = this.#paused();
    if (paused !== null) return { refused: paused };
    const known = guest === undefined ? null : (this.#guests()?.whoIs(guest) ?? null);
    const link = secret === undefined ? null : (this.#guests()?.opened(secret) ?? null);
    const who =
      known === null
        ? { kind: "anyone" as const, id: await this.#visitorId(visitor) }
        : { kind: "guest" as const, id: known.id };
    if (this.visitsClosed()) return { closed: true };
    const refused = this.#open() ? this.#quotas?.request(who.id, true) : undefined;
    if (refused) return { refused };
    if (proof !== undefined && known === null) {
      const key = await this.#ticketKey();
      const challenge = await this.#proofs.challenge(key, proof, this.proofMax());
      if (challenge !== null) return { challenge };
    }
    this.#telemetry.open(run);
    const ticket = await this.#issue(who, requestId, this.requestTicketSeconds());
    return { ticket, who: link === null ? who : { ...who, link }, ...this.#origin() };
  }

  /** What stands for a network address, for a day: nobody finds the address again from it. */
  async #visitorId(ip: string): Promise<string> {
    const day = new Date().toISOString().slice(0, 10);
    const told = new TextEncoder().encode(`visitor|${day}|${networkOf(ip)}`);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await this.#ticketKey(), told));
    return `v_${Array.from(mac.subarray(0, 8), (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }

  /** The guests of the app; null when its live version takes none, or while it is paused. */
  #guests(): Guests | null {
    if (this.#open() === null || this.#config?.guests === undefined) return null;
    if (this.#paused() !== null) return null;
    return this.#guestBook();
  }

  #guestBook(): Guests {
    const now = () => Math.floor(Date.parse(this.#config?.now ?? new Date().toISOString()) / 1000);
    return new Guests(durableSql(this.ctx.storage), now);
  }

  /** Where the app opens to its guests and to anyone. */
  #publicPlace({ slug, address }: AppHostConfig) {
    const domain = domainsOf(this.env)?.domain;
    if (domain === undefined || address === undefined || slug === undefined)
      throw new Failure(hostError("unavailable", "This app has no public address."));
    return { slug, address, origin: publicOrigin(slug, address, domain) };
  }

  /** Mails a guest the way to a page of the app's public address. */
  async #mailInvitation(config: AppHostConfig, to: string, path: string): Promise<void> {
    // A fixed clock: a test, and nothing leaves.
    if (config.now !== undefined) return;
    const { slug, address, origin } = this.#publicPlace(config);
    await this.platformMail(address, { to, ...invitationMail(slug, `${origin}${path}`) });
  }

  /** Sends a mail of the platform, not of the app; the platform says how. */
  protected async platformMail(_org: string, _message: PlatformMail): Promise<void> {
    throw new Failure(hostError("unavailable", "This platform sends no mail."));
  }

  /** The code that signs a guest in, for the front door to send; null when none leaves. */
  async guestCode(email: string, ip: string): Promise<{ to: string; code: string } | null> {
    const visitor = await this.#visitorId(ip);
    const open = this.#config?.guests?.signUp === "open";
    return this.#guests()?.requestCode(email, open, visitor) ?? null;
  }

  signInGuest(email: string, code: string): { token: string; expires: number } | null {
    return this.#guests()?.signIn(email, code, this.#config?.guests?.signUp === "open") ?? null;
  }

  /** Whether `token` is the open session of a guest. */
  knowsGuest(token: string): boolean {
    return (this.#guests()?.whoIs(token) ?? null) !== null;
  }

  signOutGuest(token: string): void {
    this.#guests()?.signOut(token);
  }

  /** Whether an admin closed the public address of the app (`visits` at 0). */
  visitsClosed(): boolean {
    return this.#open() !== null && this.#quotas?.limit("visits") === 0;
  }

  /** What an admin decided of the public address of the app, for the front door. */
  publicAddress(): { closed: boolean; sites: string[] } {
    return { closed: this.visitsClosed(), sites: this.embeds() };
  }

  /** The sites that may show its `embed` pages in a frame (`admin.embeds.get`). */
  embeds(): string[] {
    return this.#open() === null ? [] : embedSites(durableSql(this.ctx.storage));
  }

  /** Replaces them (`admin.embeds.set`); null before any install. */
  setEmbeds(sites: string[]): string[] | null {
    if (this.#open() === null) return null;
    setEmbedSites(durableSql(this.ctx.storage), sites);
    return this.embeds();
  }

  /** The tests make it easy. */
  protected proofMax(): number {
    return PROOF_MAX;
  }

  /**
   * The approvals of this app for a person at the front door, on the page that lists those of every
   * app: the same op, checks and audit as when they answer in the app.
   */
  async approvalsFor<Op extends "approval.list" | "approval.answer">(
    person: Extract<TicketActor, { kind: "user" }>,
    op: Op,
    args: OpArgs<Op>,
  ): Promise<HostReply> {
    if (!this.#open())
      return {
        ok: false,
        error: hostError("unavailable", "No app is installed on this host yet."),
      };
    const request_id = crypto.randomUUID();
    const ticket = await this.#issue(person, request_id, this.requestTicketSeconds());
    return this.call({ op, resource: "main", args, ctx: { request_id, ticket } });
  }

  /** The tests make it short. */
  protected requestTicketSeconds(): number {
    return REQUEST_TICKET_SECONDS;
  }

  /**
   * Gives a request whose answer is still being sent as long again: the front door asks, once it
   * read again that the person is signed in and kept their levels. `false`: the app is paused.
   */
  extendTicket(requestId: string): boolean {
    if (this.#paused() !== null) return false;
    const sql = this.ctx.storage.sql;
    const now = Math.floor(Date.now() / 1000);
    sql.exec(
      "CREATE TABLE IF NOT EXISTS sf_open_request (id TEXT PRIMARY KEY, until INT NOT NULL)",
    );
    sql.exec("DELETE FROM sf_open_request WHERE until <= ?", now);
    sql.exec(
      "INSERT OR REPLACE INTO sf_open_request (id, until) VALUES (?, ?)",
      requestId.slice(0, 128),
      now + this.requestTicketSeconds(),
    );
    return true;
  }

  /** Until when `extendTicket` let a request go on; 0 when it did not. */
  #extendedUntil(requestId: string): number {
    const sql = this.ctx.storage.sql;
    const known = "SELECT 1 FROM sqlite_master WHERE name = 'sf_open_request'";
    if (Array.from(sql.exec(known).raw()).length === 0) return 0;
    const [row] = sql.exec("SELECT until FROM sf_open_request WHERE id = ?", requestId).raw();
    return Number(row?.[0] ?? 0);
  }

  /** The end of a run the front door handed to the app, `ms` after it started. */
  endRun(run: RunStart, end: RunEnd, ms: number): void {
    this.#telemetry.close(run, end, ms);
  }

  /** What this app logged and how it runs, for who the Org Host lets read it (`admin.logs.*`). */
  logs(filter: RunFilter): RunPage {
    return this.#telemetry.search(filter);
  }

  logOf(run: string): RunDetail | null {
    return this.#telemetry.run(run);
  }

  metrics(filter: MetricsFilter): MetricsView {
    this.#open();
    return this.#telemetry.metrics(filter);
  }

  errors(): ErrorGroup[] {
    return this.#telemetry.errors();
  }

  /** What the app may use here, and what it used (`admin.quotas.get`). */
  async quotas(): Promise<QuotaView[]> {
    const host = this.#open();
    if (host === null || this.#quotas === null) return [];
    let databases = 0;
    for (const name of this.#databaseNames()) databases += await this.#database(name).size();
    return this.#quotas.view(databases, () => host.fileBytes());
  }

  /** Sets one quota of the app (`admin.quotas.set`); null goes back to the platform's. */
  async setQuota(
    name: QuotaName,
    limit: number | null,
  ): Promise<{ ok: true; quota: QuotaView } | { ok: false; message: string }> {
    this.#open();
    if (this.#quotas === null)
      return { ok: false, message: "No app is installed on this host yet." };
    try {
      this.#quotas.set(name, limit);
    } catch (error) {
      if (Failure.is(error)) return { ok: false, message: error.error.message };
      throw error;
    }
    // Jobs that waited may go now, or must wait.
    await this.#arm();
    return { ok: true, quota: (await this.quotas()).find((q) => q.name === name)! };
  }

  /** What the database `name` may take: the app's quota, less its other databases. */
  async #roomOf(name: string): Promise<Pick<DatabaseRoom, "max" | "limit"> | null> {
    const limit = this.#quotas?.limit("database_bytes") ?? null;
    if (limit === null) return null;
    let max = limit;
    for (const other of this.#databaseNames()) {
      if (other === name) continue;
      let size = this.#databaseSizes.get(other);
      if (size === undefined) {
        size = await this.#database(other).size();
        this.#databaseSizes.set(other, size);
      }
      max -= size;
    }
    return { max, limit };
  }

  async #issue(actor: TicketActor, requestId: string, ttl: number, hops = 0): Promise<string> {
    const config = this.#open() ? this.#config : null;
    if (!config) throw new Error("No app is installed on this host yet.");
    const iat = Math.floor(Date.now() / 1000);
    return issueTicket(
      {
        v: 1,
        host: (config.name ?? "app-host").slice(0, 64),
        app: config.setup.app.id,
        rid: requestId.slice(0, 128),
        actor,
        ...(hops === 0 ? {} : { hops }),
        iat,
        exp: iat + ttl,
      },
      await this.#ticketKey(),
    );
  }

  /** The key of this host's tickets: drawn once, kept in its storage, never leaves it. */
  #ticketKey(): Promise<CryptoKey> {
    this.#key ??= (async () => {
      const sql = this.ctx.storage.sql;
      let row = Array.from(sql.exec("SELECT v FROM sf_config WHERE k = 'ticket_key'").raw())[0];
      if (!row) {
        sql.exec(
          "INSERT INTO sf_config (k, v) VALUES ('ticket_key', ?)",
          toBase64(crypto.getRandomValues(new Uint8Array(32))),
        );
        row = Array.from(sql.exec("SELECT v FROM sf_config WHERE k = 'ticket_key'").raw())[0];
      }
      return importTicketKey(new Uint8Array(fromBase64(String(row?.[0]))));
    })();
    return this.#key;
  }

  /** A signed ticket's actor, as host-api/1's audit names it; undefined when it does not hold. */
  async #signedActor(ticket: string, app: string): Promise<Ticketed | undefined> {
    const checked = await verifyTicket(ticket, await this.#ticketKey(), {
      app,
      now: Math.floor(Date.now() / 1000),
      extended: (claims) => this.#extendedUntil(claims.rid),
    });
    if (!checked.ok) return undefined;
    const { actor, hops = 0 } = checked.claims;
    if (actor.kind === "user")
      this.#sessions.set(actor.person, { session: actor.session, assurance: actor.assurance });
    if (actor.kind === "user") return { kind: "user", id: actor.person, hops };
    if (actor.kind === "machine") return { kind: "machine", id: actor.machine, hops };
    if (actor.kind === "app") return { kind: "app", id: actor.app, hops };
    return actor.kind === "job" ? { kind: "job", id: actor.name, hops } : actor;
  }

  /** Who keeps the Enclave fields of the app: the key comes from the platform's secret. */
  #enclave(config: AppHostConfig): Pick<HostDeps, "enclave"> {
    const { SF_BACKUP_KEY: secret } = this.env;
    const { enclave: uses, agreements: agreed } = config.setup;
    if (uses === undefined) return {};
    // A recording (the conformance suite): no Organization agrees to anything.
    if (this.#orgOf(config) === null)
      return {
        enclave: {
          key: () => new Uint8Array(32).fill(7),
          agreement: recordedAgreement(uses, agreed),
        },
      };
    if (secret === undefined) return {};
    return {
      enclave: {
        key: () => enclaveKey(secret, config.name!),
        agreement: (domain) => this.#directory?.agreements?.[domain] ?? null,
      },
    };
  }

  /**
   * The addresses `blob.url` hands out, for an app installed in an Organization: the front door
   * of its own address checks them (see file-url.ts). Without a bucket, a domain or the secret,
   * the host hands out none.
   */
  #fileUrls(config: AppHostConfig): Pick<HostDeps, "fileUrl"> {
    const { SF_BLOB_BUCKET: bucket, SF_DOMAIN: domain, SF_BACKUP_KEY: secret } = this.env;
    const [storage, app] = config.name?.split("/") ?? [];
    const org = config.address ?? storage;
    if (bucket === undefined || domain === undefined || secret === undefined) return {};
    if (org === undefined || app === undefined || org === "" || app === "") return {};
    const host = this.ctx.id.toString();
    return {
      fileUrl: async (grant) => {
        const token = await signFileUrl(secret, {
          h: host,
          r: grant.resource,
          k: grant.key,
          m: grant.method,
          e: Date.parse(grant.expiresAt),
          ...(grant.contentType === undefined ? {} : { t: grant.contentType }),
          ...(grant.method === "PUT" && config.setup.files ? { l: config.setup.files } : {}),
          ...(grant.upload === undefined ? {} : { u: grant.upload }),
          ...(grant.filename === undefined ? {} : { n: grant.filename }),
        });
        // Where the page is that asks: a browser sends a file to its own address only.
        return `${this.#origin().origin ?? ""}${FILE_URL_PATH}${token}`;
      },
    };
  }

  /** Where a person signs their yes: the sign-in address, where no code of an app runs. */
  #signAt({ run, step, sign }: { run: string; step: string; sign?: true }): { sign_at?: string } {
    const { config, domain } = { config: this.#config, domain: this.env.SF_DOMAIN };
    const [storage, app] = config?.name?.split("/") ?? [];
    const org = config?.address ?? storage;
    if (sign !== true || !org || !app || domain === undefined) return {};
    const asked = new URLSearchParams({ app: config?.slug ?? defaultAddress(app), run, step });
    return { sign_at: `${orgOrigin(org, domain)}${APPROVE_PATH}?${asked.toString()}` };
  }

  /**
   * The approvals that wait for a person, or their signed answer to one, for the Org Host: it
   * checked who they are and what they signed. Whether they may answer is checked here.
   */
  async approvalFor(
    person: string,
    signed: { args: OpArgs<"approval.answer">; signature: string } | null,
  ): Promise<HostReply> {
    const host = this.#open();
    if (!host) return { ok: false, error: hostError("unavailable", "No app is installed here.") };
    const paused = this.#paused();
    if (paused !== null) return { ok: false, error: paused };
    await this.#refreshDirectory(true);
    return host.approvalFor(person, signed);
  }

  /** The Organization this host belongs to, when an Org Host serves it. */
  #orgOf(config: AppHostConfig): string | null {
    const org = config.name?.split("/")[0];
    if (this.env.SF_ORG_HOST === undefined || org === undefined || org === "") return null;
    return Object.keys(config.people ?? {}).length > 0 ? null : org;
  }

  /** The app, as its Organization knows it. */
  #appOf(config: AppHostConfig): string {
    return config.name?.split("/")[1] ?? config.setup.app.id;
  }

  /** The Organization changed something this host keeps for a while: it reads it again. */
  directoryChanged(): void {
    this.#directoryAt = 0;
  }

  /** Where the webhooks of the app go: its Org Host keeps the addresses. */
  #webhooksOut(config: AppHostConfig): { webhooks?: WebhookTargets } {
    const [org, ns] = [this.#orgOf(config), this.env.SF_ORG_HOST];
    if (org === null || ns === undefined)
      return config.webhooksOut === undefined
        ? {}
        : { webhooks: recordedWebhooks(config.webhooksOut) };
    const app = this.#appOf(config);
    return {
      webhooks: {
        listening: (event) => euStub(ns, org).webhooksFor(app, event),
        open: (id, event) => euStub(ns, org).webhookTarget(app, id, event),
        tried: (id, tried) => euStub(ns, org).webhookTried(app, id, tried),
      },
    };
  }

  /**
   * Reads the directory from the Org Host when this host's own is older than a few seconds: the
   * host reads it synchronously, so it is fetched before each call. A host with a directory
   * given by its config (the conformance suite) or without an Organization keeps its own.
   */
  async #refreshDirectory(force = false): Promise<void> {
    const config = this.#config;
    const ns = this.env.SF_ORG_HOST;
    const org = config?.name?.split("/")[0];
    // A directory given by the config (the conformance suite's recordings) is kept as it is.
    if (ns === undefined || org === undefined || org === "") return;
    if (Object.keys(config?.people ?? {}).length > 0) return;
    if (!force && this.#directory !== null && Date.now() - this.#directoryAt < DIRECTORY_TTL)
      return;
    try {
      const { settings, ...directory } = await euStub(ns, org).directory(this.#appOf(config!));
      // Nothing, for a moment, from an Org Host that still runs the version before this one.
      const given = JSON.parse(settings || "[]") as GivenSetting[];
      this.#directory = { ...directory, settings: given };
      this.#directoryAt = Date.now();
    } catch {
      // The Org Host did not answer: the last directory stands, or none.
    }
  }

  async call(input: unknown): Promise<HostReply> {
    const host = this.#open();
    if (!host) {
      return {
        ok: false,
        error: hostError("unavailable", "No app is installed on this host yet."),
      };
    }
    const paused = this.#paused();
    if (paused !== null) return { ok: false, error: paused };
    await this.#prepare(input);
    const reply = await host.call(input);
    // A message, a timer or a mail moves the alarm.
    const op = typeof input === "object" && input !== null ? (input as { op?: unknown }).op : null;
    if (typeof op === "string" && MOVES_ALARM.has(op)) await this.#arm();
    return reply;
  }

  /** The streaming form of a call (`ai.generate`): its lines, as bytes to cross the RPC. */
  async stream(input: unknown): Promise<ReadableStream<Uint8Array>> {
    const host = this.#open();
    const streams =
      host !== null &&
      this.#paused() === null &&
      (input as { op?: unknown } | null)?.op === "ai.generate";
    if (streams) await this.#prepare(input);
    // Another op says all it has in its reply; a paused app is refused there.
    const lines = aiLines((listener) => (streams ? host.call(input, listener) : this.call(input)));
    // The app may leave before the end: the call then stops with its reader.
    const { readable, writable } = new IdentityTransformStream();
    this.ctx.waitUntil(lines.pipeTo(writable).catch(() => {}));
    return readable;
  }

  async #prepare(input: unknown): Promise<void> {
    await this.#refreshDirectory();
    if (await this.#justJoined(input)) await this.#refreshDirectory(true);
  }

  /**
   * Whether the person of the call, or one it writes to, is not (or no longer active) in the
   * directory read a moment ago: they may have just joined. Looked at before the call, so that a
   * refusal is audited once.
   */
  async #justJoined(input: unknown): Promise<boolean> {
    const config = this.#config;
    const ticket = (input as { ctx?: { ticket?: unknown } } | null)?.ctx?.ticket;
    if (config === null || this.#directory === null || Date.now() <= this.#directoryAt)
      return false;
    const people = this.#directory.people;
    if (recipientsOf(input).some((id) => people[id]?.disabled ?? true)) return true;
    if (typeof ticket !== "string" || !ticket.startsWith("sft1.")) return false;
    const actor = await this.#signedActor(ticket, config.setup.app.id);
    if (actor?.kind !== "user" || actor.id === null) return false;
    return people[actor.id]?.disabled ?? true;
  }

  // The uploads a browser sends in parts to its signed address: the front door writes the bytes to
  // the bucket, and asks here what may come before, and notes here what came after.

  uploadStatus(id: string): UploadState | null {
    return this.#open()?.uploads.status(id) ?? null;
  }

  uploadExpects(
    id: string,
    part: number,
    size: number,
  ): Promise<UploadAnswer<{ resource: string; key: string; store: string }>> {
    return this.#answer((host) => {
      const { resource, key, store } = host.uploads.expect(id, part, size);
      return { resource, key, store };
    });
  }

  uploadArrived(id: string, sent: SentPart): boolean {
    return this.#open()?.uploads.arrived(id, sent) ?? false;
  }

  uploadComplete(id: string): Promise<UploadAnswer<FileInfo>> {
    return this.#answer((host) => host.uploads.complete(id));
  }

  async uploadAbort(id: string): Promise<boolean> {
    return (await this.#open()?.uploads.abort(id)) ?? false;
  }

  async #answer<T>(work: (host: Host) => T | Promise<T>): Promise<UploadAnswer<T>> {
    const host = this.#open();
    if (host === null)
      return {
        ok: false,
        error: hostError("unavailable", "No app is installed on this host yet."),
      };
    try {
      return { ok: true, result: await work(host) };
    } catch (error) {
      if (Failure.is(error)) return { ok: false, error: error.error };
      throw error;
    }
  }

  /** Writes a change the runtime made for this app (a person's own secret) to its audit log. */
  note(op: string, resource: string | null, person: string): void {
    this.#open()?.note(op, resource, { kind: "user", id: person });
  }

  audit(): AuditEvent[] {
    return Array.from(
      this.ctx.storage.sql.exec("SELECT event FROM sf_audit ORDER BY seq").raw(),
      (row) => JSON.parse(String(row[0])) as AuditEvent,
    );
  }

  /** Takes from the audit log what is older than `days` (`cutAudit`), or counts it; how many. */
  cutAudit(days: number, count = false): number {
    this.ctx.storage.sql.exec(AUDIT);
    const { ctx } = this;
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    return ctx.storage.transactionSync(() =>
      cutAudit(durableSql(ctx.storage), "sf_audit", { days, now, count }),
    );
  }

  #database(name: string): DurableObjectStub<DatabaseObject> {
    const ns = this.env.SF_DATABASE;
    return euStub(ns, `${this.ctx.id.toString()}/${name}`);
  }

  /**
   * An Organization's app reads its Vault, in the Org Host; a host without one (the conformance
   * suite) its fixed values.
   */
  async #secret(config: AppHostConfig, name: string, person?: string): Promise<string | undefined> {
    const org = this.#orgOf(config);
    const ns = this.env.SF_ORG_HOST;
    if (org === null || ns === undefined)
      return person === undefined ? config.secrets?.[name] : config.personSecrets?.[person]?.[name];
    const app = config.name?.split("/")[1] ?? config.setup.app.id;
    return euStub(ns, org).secretValue(app, name, person ?? null);
  }

  #open(): Host | null {
    if (this.#host) return this.#host;
    const sql = this.ctx.storage.sql;
    const row = Array.from(sql.exec("SELECT v FROM sf_config WHERE k = 'config'").raw())[0];
    if (!row) return null;
    const config = JSON.parse(String(row[0])) as AppHostConfig;
    this.#config = config;
    const now = () => this.#now();
    let counter = 0;
    const nextId = (prefix: string) =>
      config.now === undefined
        ? `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`
        : `${prefix}_${String((counter += 1)).padStart(4, "0")}`;
    const readOnly = new Set(
      config.setup.resources.filter((r) => r.data_mode === "read").map((r) => r.name),
    );
    const call = async (
      name: string,
      kind: DatabaseCall,
      payload: unknown,
      by: Member | null = null,
      hops = 0,
    ) => {
      const outcome = (await this.#database(name).run(
        kind,
        payload,
        readOnly.has(name),
        this.#caller(),
        await this.#roomOf(name),
        by,
        hops,
      )) as Outcome<unknown> & { size: number };
      this.#databaseSizes.set(name, outcome.size);
      this.#quotas?.databaseSize([...this.#databaseSizes.values()].reduce((a, b) => a + b, 0));
      if (!outcome.ok) throw new Failure(outcome.error);
      return outcome.result;
    };
    const databases: DatabaseAccess = {
      query: (name, args) => call(name, "query", args),
      batch: (name, args, by, hops) =>
        call(name, "batch", args, by === null ? null : { person: by, teams: [] }, hops),
      search: (name, args) => call(name, "search", args),
      run: (name, args) => call(name, "run", args),
      approvals: async (name, by) => {
        const { approvals } = (await call(
          name,
          "approvals",
          null,
          by,
        )) as OpResult<"approval.list">;
        return { approvals: approvals.map((asked) => ({ ...asked, ...this.#signAt(asked) })) };
      },
      asked: (name, approval) => call(name, "asked", approval) as Promise<string[]>,
      answer: (name, args, by, signature) => call(name, "answer", { args, signature }, by),
    };
    const last = () =>
      Array.from(sql.exec("SELECT seq, hash FROM sf_audit ORDER BY seq DESC LIMIT 1").raw())[0];
    const driver = durableSql(this.ctx.storage);
    this.#state = new HostState(driver, { now, nextId });
    this.#quotas = new Quotas({
      sql: driver,
      state: this.#state,
      now: () => (config.now === undefined ? Date.now() : Date.parse(config.now)),
      ceilings: config.quotas ?? CLOUD_QUOTAS,
      exempt: UNLIMITED_APPS.includes(config.setup.app.id),
      nearly: (name, used, limit) => {
        const org = this.#orgOf(config);
        const ns = this.env.SF_ORG_HOST;
        if (org === null || ns === undefined) return;
        this.ctx.waitUntil(
          euStub(ns, org)
            .quotaNearlyUsed(config.setup.app.id, name, used, limit)
            .catch((error: unknown) =>
              console.error(JSON.stringify({ event: "quota.notify", error: String(error) })),
            ),
        );
      },
    });
    const bucket = this.env.SF_BLOB_BUCKET;
    const mailer = config.now === undefined ? this.#mailer() : null;
    const mailbox = mailer?.mailbox;
    const setup = { ...config.setup, ...(config.mail ? { mail: config.mail } : {}) };
    this.#host = new Host(setup, {
      state: this.#state,
      quotas: this.#quotas,
      telemetry: this.#telemetry,
      ...this.#fileUrls(config),
      ...this.#enclave(config),
      ...pictures(this.env.SF_LOADER, bucket, this.ctx.id.toString()),
      ...documents(this.env.SF_LOADER),
      ...(bucket === undefined
        ? {}
        : { files: withLegacyFiles(r2FileStore(bucket, this.ctx.id.toString()), this.#state) }),
      ai: this.#ai(config, { now, nextId }),
      databases,
      audit: {
        lastHash: () => (last()?.[1] as string | undefined) ?? null,
        nextSeq: () => {
          const top = last();
          return top ? Number(top[0]) + 1 : 0;
        },
        append: (event) => {
          sql.exec(
            "INSERT INTO sf_audit (seq, hash, event) VALUES (?, ?, ?)",
            event.seq,
            event.hash,
            JSON.stringify(event),
          );
        },
      },
      now,
      nextId,
      actor: (ticket) => {
        if (ticket.startsWith("sft1.")) return this.#signedActor(ticket, config.setup.app.id);
        const found = Array.from(
          sql.exec("SELECT kind, id FROM sf_ticket WHERE ticket = ?", ticket).raw(),
        )[0];
        return found
          ? {
              kind: found[0] as "user" | "job",
              id: String(found[1]),
              hops: config.tickets?.[ticket]?.hops ?? 0,
            }
          : undefined;
      },
      secret: (name, person) => this.#secret(config, name, person),
      connection: async (name, person, stale) => {
        const org = this.#orgOf(config);
        const ns = this.env.SF_ORG_HOST;
        if (org === null || ns === undefined)
          return person === null
            ? config.connections?.[name]
            : config.personConnections?.[person]?.[name];
        const app = config.name?.split("/")[1] ?? config.setup.app.id;
        const outcome = await euStub(ns, org).connectionOf(app, name, person, stale);
        if (!outcome.ok) throw new Failure(outcome.error);
        return outcome.result ?? undefined;
      },
      agents: async (name, call) => {
        const org = this.#orgOf(config);
        const ns = this.env.SF_ORG_HOST;
        if (org === null || ns === undefined)
          throw new Failure(hostError("unavailable", "This host has no agents."));
        const outcome = await euStub(ns, org).callAgent(name, call);
        if (!outcome.ok) throw new Failure(outcome.error);
        return outcome.result;
      },
      person: () => undefined,
      directory: () =>
        this.#directory ?? { people: config.people ?? {}, teams: config.teams ?? {} },
      // The Organization's Administration ops, answered by its Org Host (absent: no Organization).
      ...(this.#orgOf(config) === null
        ? {}
        : {
            admin: async (op: string, args: unknown, by: string) => {
              const org = this.#orgOf(config);
              const ns = this.env.SF_ORG_HOST;
              if (org === null || ns === undefined) return {};
              const reply = (await euStub(ns, org).admin(
                op,
                args,
                by,
                config.setup.app.id,
              )) as AdminReply;
              if (!reply.ok) throw new Failure(hostError(reply.kind, reply.message));
              return reply.value;
            },
            notify: async (notification: OutgoingNotification) => {
              const org = this.#orgOf(config);
              const ns = this.env.SF_ORG_HOST;
              if (org === null || ns === undefined)
                throw new Failure(hostError("unavailable", "No Organization here."));
              return euStub(ns, org).notify(config.setup.app.id, notification);
            },
            signAt: (run: string, step: string) =>
              this.#signAt({ run, step, sign: true }).sign_at ?? null,
            notice: async (person: string, message: { id: string; tag: string | null }) => {
              const org = this.#orgOf(config);
              const ns = this.env.SF_ORG_HOST;
              if (org === null || ns === undefined)
                throw new Failure(hostError("unavailable", "No Organization here."));
              return euStub(ns, org).notice(config.setup.app.id, person, message);
            },
            phone: async (person: string) => {
              const org = this.#orgOf(config);
              const ns = this.env.SF_ORG_HOST;
              if (org === null || ns === undefined)
                throw new Failure(hostError("unavailable", "No Organization here."));
              return euStub(ns, org).phoneOf(person);
            },
          }),
      ...this.bridges(),
      ...(config.guests === undefined
        ? {}
        : {
            guests: {
              known: this.#guestBook(),
              mail: (to: string, path: string) => this.#mailInvitation(config, to, path),
              // A fixed clock: a test, which has no address.
              origin: () =>
                config.now === undefined
                  ? this.#publicPlace(config).origin
                  : "https://app-public.test",
            },
          }),
      outside: this.outside(),
      database: this.database(),
      ownDomains: ownDomainsOf(this.env),
      ...this.#webhooksOut(config),
      servedHere: (host) => this.servedHere(host),
      settings: () => this.#directory?.settings ?? config.settings ?? [],
      // The app's message to the pages that joined the channel.
      realtime: (channel, key, event, data) => this.#hub().publish(channel, key, event, data),
      // On a platform that sends mail, it waits in the queue for the alarm; else it is kept here.
      sender: (appId, fromName) =>
        mailer?.sender(fromName) ?? { email: `${appId}@apps.localhost`, name: fromName ?? appId },
      ...(mailbox === undefined ? {} : { mailbox }),
      mailStatus: mailer === null ? "captured" : "queued",
      chat: (message) => {
        if (this.#orgOf(config) === null) return "captured";
        this.#chats.add(message);
        return "queued";
      },
      sms: (message) => {
        if (this.#orgOf(config) === null) return "captured";
        this.#texts.add(message);
        return "queued";
      },
      smsState: (id) => {
        const [found] = this.#texts.log(1, id);
        if (found === undefined) return null;
        const { tag, at, status, reason } = found;
        return { id, tag, at, status, reason };
      },
      mail: (message) => {
        if (mailer !== null) return this.#mails.add(message);
        sql.exec(
          "INSERT INTO sf_outbox (id, message) VALUES (?, ?)",
          message.message_id,
          JSON.stringify({ ...message, attachments: message.attachments.length }),
        );
      },
    });
    return this.#host;
  }
}

/** What the platform puts in the props of an app's capability for one request. */
export interface CapabilityProps {
  /** The name of the App Host (`<org>/<app>`). */
  host: string;
  /** The ticket of this request, opened by the platform; the app never sees it. */
  ticket?: string;
}

/**
 * host-api/1 handed to the code of an app for one request, as an RPC stub in the props of the
 * dispatch: valid only during that request. The ticket is the platform's, never the app's.
 */
export class HostCapability extends WorkerEntrypoint<HostBindings, CapabilityProps> {
  call(input: unknown): Promise<HostReply> {
    return euStub(this.env.SF_APP_HOST, this.ctx.props.host).call(this.#signed(input));
  }

  /** The streaming form of `call`: a line per event, then the reply. */
  stream(input: unknown): Promise<ReadableStream<Uint8Array>> {
    return euStub(this.env.SF_APP_HOST, this.ctx.props.host).stream(this.#signed(input));
  }

  /** The app's call with the ticket of this request, whatever the app wrote there. */
  #signed(input: unknown): unknown {
    const { ticket } = this.ctx.props;
    const call =
      typeof input === "object" && input !== null
        ? { ...(input as Record<string, unknown>) }
        : input;
    if (typeof call === "object" && call !== null) {
      const ctx = { ...((call as { ctx?: Record<string, unknown> }).ctx ?? {}) };
      delete ctx.ticket;
      if (ticket !== undefined) ctx.ticket = ticket;
      (call as Record<string, unknown>).ctx =
        Object.keys(ctx).length === 0 ? undefined : { request_id: crypto.randomUUID(), ...ctx };
    }
    return call;
  }
}

/** An app that calls another one by itself, with the one access level of what it calls. */
export interface CallingApp {
  kind: "app";
  id: string;
  levels: string[];
}

/** Who may be told of an event, and what the app that publishes it offers. */
export interface BridgeSubscribers {
  provides: ProvidedBridges;
  subscribers: { host: string; bridges: ConsumerBridges }[];
}

/** Where a bridge call goes: the provider's host (`<org>/<app>`), code and action, and for whom. */
export interface BridgeTarget {
  host: string;
  /** The address label of the instance both apps are in. */
  address: string;
  digest: string;
  action: string;
  person:
    | {
        kind: "user";
        id: string;
        session: string;
        levels: string[];
        assurance: Assurance;
      }
    | CallingApp;
  /** How many apps led each other to this call, itself included. */
  hops: number;
}

/** Where a bridge call goes, or why it does not (the Org Host's `bridgeTarget`). */
export type BridgeRoute =
  | { ok: false; kind: "unavailable" | "precondition_failed"; message: string }
  | { ok: true; refused: { code: string; message: string } }
  | ({ ok: true } & Omit<BridgeTarget, "hops">);

/** What a provider's `/api/<action>` answered, as a bridge gives it back to the caller. */
function bridgeAnswer(status: number, body: unknown): BridgeAnswer {
  const reply = (typeof body === "object" && body !== null ? body : {}) as {
    ok?: unknown;
    result?: unknown;
    error?: { code?: unknown; message?: unknown };
  };
  if (reply.ok === true) return { output: reply.result ?? null };
  const code = typeof reply.error?.code === "string" ? reply.error.code : "INTERNAL";
  const message =
    typeof reply.error?.message === "string"
      ? reply.error.message.slice(0, 1000)
      : `The other app answered ${status}.`;
  return { error: { code: code.slice(0, 64), message } };
}
