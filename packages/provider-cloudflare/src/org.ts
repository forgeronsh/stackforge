/**
 * Forgeron Cloud's Org Host on a Durable Object (D-044): one per Organization, it keeps the
 * people, their teams, what each installed app gives each subject, and the sessions. The front
 * door asks it who a request comes from and with which levels of the app; the App Host then
 * acts for that person. Every rule comes from host-core's access engine, the same as
 * sf-core::access (fixtures/access/parity.json), so the cloud and a self-hosted server decide
 * alike. Proving who a person is (passkey, mail code, company sign-in) is the sign-in's work
 * (C10): this object only starts the session once it is proven.
 */
import type { PersonAbout } from "./actor.ts";
import { euStub } from "./jurisdiction.ts";
import { appCookie, cookieIn } from "./http.ts";
import { DurableObject } from "cloudflare:workers";
import type { InstallPlace } from "./grants.ts";
import type {
  AuditEvent,
  OpResult,
  PersonAsk,
  PersonAskReply,
  QuotaName,
  QuotaView,
} from "@stackforge/contracts/host-api";
import type { MachineChange } from "@stackforge/contracts/machines";
import type { CompanyChange } from "@stackforge/contracts/company";
import type { SettingChange } from "@stackforge/contracts/settings";
import type { WebhookChange } from "@stackforge/contracts/webhooks-out";
import {
  revokedSet,
  stolenSince,
  type Revocation,
  type TrustEnvelope,
  type TrustRoot,
} from "@stackforge/contracts/trust";
import {
  resolveBridge,
  type ConsumedBridge,
  type ProvidedBridges,
} from "@stackforge/contracts/manifest";
import {
  InstallError,
  Installer,
  RESUME_HOURS,
  acceptRevocations,
  emptyInstallState,
  networkTargets,
  neverPaused,
  parseRelease,
  pauseOf,
  pauseText,
  revocationOf,
  sealedBuildRule,
  shownLevel,
  staleRefusal,
  stopsOf,
  type AppPause,
  type HeldRevocations,
  type HistoryEntry,
  type InstallRuntime,
  type InstallState,
  type Outcome,
  type OwnPause,
  type Release,
  type SealPolicy,
  type SecretDeclaration,
  type Update,
} from "@stackforge/host-core/install";

import {
  BACKUP_DAYS,
  backupKey,
  backupMetaKey,
  backupPartsPrefix,
  nextBackupAt,
  openBackup,
  sealBackup,
  type BackupMeta,
  type BackupStore,
} from "./backup.ts";
import {
  adminOp,
  telemetryOp,
  type AdminReply,
  type AppTelemetry,
  type AppEmbeds,
  type AppQuotas,
  type BlockedAddress,
  type TelemetryOp,
} from "./admin.ts";
import { AgentSockets } from "./agents.ts";
import { LABEL_MAX, NAME, defaultAddress, mainPlace, orgOrigin, type Place } from "./address.ts";
import {
  OAuthStore,
  type Bearer,
  type Consent,
  type McpConnection,
  type OAuthClient,
  type Refused,
  type Result,
  type Tokens,
  OAUTH_SCHEMA,
} from "./oauth.ts";
import { hasAssets, keepAssets } from "./assets.ts";
import { backedUpRefs } from "./files.ts";
import { keepCode } from "./code.ts";
import {
  MACHINE_SCHEMA,
  MachineError,
  MachineStore,
  trustedKeys,
  type MachineView,
  type NewKey,
} from "./machines.ts";
import { openSecret, sealSecret, vaultKey } from "./vault.ts";
import { DIRECTORY_SCHEMA, DirectoryStore, type DirectoryView } from "./directory.ts";
import { COMPANY_SCHEMA, CompanyError, CompanyStore, type CompanyView } from "./company.ts";
import { WEBHOOK_SCHEMA, WebhookError, WebhookStore, type WebhookView } from "./webhooks-out.ts";
import { dumpRows, dumpTables, insertRows, loadTables, type TableDump } from "./dump.ts";
import { ErasureRegister, registerPrefix } from "./erasures.ts";
import {
  forgetMember,
  memberCopy,
  type AppUnable,
  type PersonErasure,
  type PersonExport,
} from "./person.ts";
import { domainsOf, ownDomainsOf } from "./hosts.ts";
import type { MailSender } from "./smtp.ts";
import { MAIL_PASSWORD } from "./smtp-mailer.ts";
import type { ServedDomain } from "./own-domains.ts";
import type {
  AiSpent,
  AppData,
  AppHostObject,
  BridgeRoute,
  BridgeSubscribers,
  ChatTest,
  HostBindings,
  MailTest,
  Outcome as HostOutcome,
  RestorePoint,
} from "./hosts.ts";
import { chatSecret, type ChatLogLine } from "./chat-queue.ts";
import {
  postPush,
  PUSH_SCHEMA,
  PushQueue,
  type Device,
  type PushPost,
  type PushSender,
} from "./push-queue.ts";
import { CLOUD_QUOTAS } from "./quotas.ts";
import { askProvider, sendSms, type SmsAsk, type SmsLogLine, type SmsRoute } from "./sms-queue.ts";
import { durableSql } from "./sql.ts";
import type {
  AiModelInfo,
  AiSettings,
  AiSettingsPatch,
  AiUsageReport,
  Connection,
} from "@stackforge/contracts/host-api";
import type {
  AgentCall,
  ConsumerBridges,
  Finished,
  HostSetup,
  ListedPerson,
  MarketplaceApp,
  OutgoingNotification,
  Outside,
  Started,
  WebhookTarget,
  WebhookTry,
  PersonHold,
  RowHold,
  Agreement,
  EnclaveRequest,
  MailLogLine,
  Retention,
} from "@stackforge/host-core";
import {
  ALGORITHMS,
  fromBase64Url,
  verifyAssertion,
  verifyRegistration,
  type AssertionResponse,
  type PasskeyRefusal,
  type RegistrationResponse,
  type StoredPasskey,
  type AgreementProof,
} from "./passkey.ts";
import {
  ADMIN_TEAM,
  AppAccess,
  BUILT_IN_TEAMS,
  DEFAULT_SESSION_POLICY,
  appSessionExpiry,
  checkSession,
  isTeamId,
  minimalPlatform,
  missingToGrant,
  parseSubject,
  platformPermissionsOf,
  quotaText,
  sha256,
  startSession,
  subjectsOf,
  toBase64Url,
  touchSession,
  ulid,
  AiBook,
  Accounts,
  CONNECTED_PATH,
  Failure,
  outsideFetch,
  type DeclaredSettings,
  COMPANY_PATH,
  SCIM_PATH,
  ScimRefusal,
  readScimBody,
  scim,
  type ScimReply,
  companyAddress,
  companyApproval,
  type Asks,
  type CompanyPerson as CompanyAccount,
  companyPerson,
  issuerOf,
  machineKeys,
  trustedBy,
  SETTING_SCHEMA,
  SettingRefused,
  SettingStore,
  type AiRequest,
  type AiReservation,
  type Assurance,
  type Decision,
  type Grant,
  type Grants,
  type Method,
  type OrgSession,
  type SessionRefusal,
  type Subject,
  chatTool,
  maskedNumber,
  newPushKey,
  type PushKey,
  type PushTarget,
  smsAccount,
  type SmsAccount,
  type ChatTool,
  type MailChoice,
  type MessageNotice,
} from "@stackforge/host-core";

/**
 * The directory has the tables of sf-members (crates/sf-members/src/store.rs), name for name and
 * column for column, so a self-hosted server and Forgeron Cloud keep an Organization alike. The
 * tables `sf_*` are the cloud's own: installed apps, their versions, passkeys and ceremonies.
 */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS person (id TEXT PRIMARY KEY, kind TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE, name TEXT, locale TEXT, time_zone TEXT,
    disabled INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS team (id TEXT PRIMARY KEY, name TEXT NOT NULL,
    built_in INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS team_member (
    team TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
    person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, PRIMARY KEY (team, person))`,
  `CREATE TABLE IF NOT EXISTS team_grant (team TEXT PRIMARY KEY REFERENCES team(id) ON DELETE CASCADE,
    permissions TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS app_access (app TEXT NOT NULL, subject TEXT NOT NULL,
    grant_json TEXT NOT NULL, PRIMARY KEY (app, subject))`,
  `CREATE TABLE IF NOT EXISTS invitation (id TEXT PRIMARY KEY, email TEXT NOT NULL,
    teams TEXT NOT NULL, invited_by TEXT, token_sha256 TEXT NOT NULL UNIQUE,
    created INTEGER NOT NULL, expires INTEGER NOT NULL, accepted INTEGER, accepted_by TEXT,
    revoked INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS org_session (id TEXT PRIMARY KEY, token_sha256 TEXT NOT NULL UNIQUE,
    person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, method TEXT NOT NULL,
    authenticated_at INTEGER NOT NULL, created INTEGER NOT NULL, touched INTEGER NOT NULL,
    expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS app_session (token_sha256 TEXT PRIMARY KEY,
    org_session TEXT NOT NULL REFERENCES org_session(id) ON DELETE CASCADE, app TEXT NOT NULL,
    expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS handshake_code (code_sha256 TEXT PRIMARY KEY,
    org_session TEXT NOT NULL REFERENCES org_session(id) ON DELETE CASCADE, app TEXT NOT NULL,
    expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS sign_in_code (email TEXT PRIMARY KEY, code_sha256 TEXT NOT NULL,
    expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS sign_in_rate (email TEXT PRIMARY KEY, window_start INTEGER NOT NULL,
    sent INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_app (app TEXT PRIMARY KEY, access TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE)`,
  `CREATE TABLE IF NOT EXISTS sf_passkey (id TEXT PRIMARY KEY,
    person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, alg INTEGER NOT NULL,
    jwk TEXT NOT NULL, counter INTEGER NOT NULL, created INTEGER NOT NULL, used INTEGER)`,
  `CREATE TABLE IF NOT EXISTS sf_challenge (challenge TEXT PRIMARY KEY, purpose TEXT NOT NULL,
    session TEXT, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_org_config (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  // Forgeron's revocation list as it was signed. Not in a backup: a restore must not bring back
  // an older one.
  `CREATE TABLE IF NOT EXISTS sf_revocations (one INTEGER PRIMARY KEY CHECK (one = 1),
    sequence INTEGER NOT NULL, list TEXT NOT NULL, received TEXT NOT NULL)`,
  // What an owner said of an app's pause, and what its host was last told. Not in a backup: a
  // restore neither pauses an app nor lets one run again.
  `CREATE TABLE IF NOT EXISTS sf_app_pause (app TEXT PRIMARY KEY, own TEXT NOT NULL, told TEXT)`,
  // The apps an owner removed, and all this host held of them (their rows, by table), until they
  // are put back or their time is over. Not in a backup: a restore leaves them as they are.
  `CREATE TABLE IF NOT EXISTS sf_removed (app TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE,
    at INTEGER NOT NULL, until INTEGER NOT NULL, rows TEXT NOT NULL)`,
  // The admins still to be told of a revocation. Gone once the mail left.
  `CREATE TABLE IF NOT EXISTS sf_revoked_notice (app TEXT NOT NULL, version TEXT NOT NULL,
    reason TEXT NOT NULL, PRIMARY KEY (app, version, reason))`,
  `CREATE TABLE IF NOT EXISTS sf_deploy (id TEXT PRIMARY KEY, app TEXT NOT NULL, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_install (app TEXT PRIMARY KEY, state TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_install_history (seq INTEGER PRIMARY KEY, app TEXT NOT NULL,
    entry TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_app_code (app TEXT PRIMARY KEY, digest TEXT NOT NULL)`,
  // Whose apps a bridge joins: another app that takes the identifier of one of them does not get
  // the access that an admin gave to the first (#peers).
  `CREATE TABLE IF NOT EXISTS sf_bridge_peer (app TEXT NOT NULL, peer TEXT NOT NULL,
    app_developer TEXT, peer_developer TEXT, PRIMARY KEY (app, peer))`,
  // Sign in with Forgeron: which member a Forgeron Cloud account is, made once at its first
  // sign-in (by its proven address), then followed by the account id, never by the address.
  `CREATE TABLE IF NOT EXISTS sf_account_link (account TEXT PRIMARY KEY,
    person TEXT NOT NULL UNIQUE REFERENCES person(id) ON DELETE CASCADE, created INTEGER NOT NULL)`,
  // The inbox of each person, across the apps (`notification.send`), named as in sf-members.
  `CREATE TABLE IF NOT EXISTS notification (id INTEGER PRIMARY KEY AUTOINCREMENT,
    person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, app TEXT NOT NULL, tag TEXT,
    title TEXT NOT NULL, body TEXT, link TEXT, created INTEGER NOT NULL, read INTEGER)`,
  // The number a person is proving, and the code sent to it.
  `CREATE TABLE IF NOT EXISTS phone_code (person TEXT PRIMARY KEY REFERENCES person(id)
    ON DELETE CASCADE, phone TEXT NOT NULL, code_sha256 TEXT NOT NULL, expires INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0)`,
  "CREATE INDEX IF NOT EXISTS notification_person ON notification (person, id)",
  // When the mail of a message leaves (`MailChoice`), named as in sf-members. `person` is empty
  // for what an admin imposes, `app` for every app, `message` for every message of the app.
  `CREATE TABLE IF NOT EXISTS message_mail (person TEXT NOT NULL, app TEXT NOT NULL,
    message TEXT NOT NULL, mail TEXT NOT NULL, PRIMARY KEY (person, app, message))`,
  // Whether the devices of a person show the pushes of a message: `on` or `off`, chosen alike.
  `CREATE TABLE IF NOT EXISTS message_push (person TEXT NOT NULL, app TEXT NOT NULL,
    message TEXT NOT NULL, push TEXT NOT NULL, PRIMARY KEY (person, app, message))`,
  ...PUSH_SCHEMA,
  // The Marketplace: the Forgeron apps a member asked an admin to install.
  `CREATE TABLE IF NOT EXISTS sf_app_request (app TEXT NOT NULL, person TEXT NOT NULL
    REFERENCES person(id) ON DELETE CASCADE, note TEXT NOT NULL, requested INTEGER NOT NULL,
    PRIMARY KEY (app, person))`,
  // The Organization's MCP address (oauth.ts): clients, grants, codes and tokens.
  ...OAUTH_SCHEMA,
  ...MACHINE_SCHEMA,
  ...WEBHOOK_SCHEMA,
  ...COMPANY_SCHEMA,
  ...DIRECTORY_SCHEMA,
  // What was given to the settings and flags of the apps (`SettingStore`).
  SETTING_SCHEMA,
  // The Vault: each value sealed under the Organization's key (vault.ts); `person` is empty for
  // the app's own secret.
  `CREATE TABLE IF NOT EXISTS sf_vault (app TEXT NOT NULL, person TEXT NOT NULL, name TEXT NOT NULL,
    sealed BLOB NOT NULL, updated INTEGER NOT NULL, updated_by TEXT NOT NULL,
    PRIMARY KEY (app, person, name))`,
  // Who is on their way to connect an account (accounts.ts): ten minutes, never in a backup.
  `CREATE TABLE IF NOT EXISTS sf_connect (state TEXT PRIMARY KEY, flow TEXT NOT NULL,
    until INTEGER NOT NULL)`,
  // The addresses its apps no longer write to. Not in a backup: a restore must not forget one.
  `CREATE TABLE IF NOT EXISTS sf_mail_blocked (email TEXT PRIMARY KEY, why TEXT NOT NULL,
    reason TEXT, app TEXT NOT NULL, at INTEGER NOT NULL)`,
  // The people an admin holds: neither they nor what names them is erased meanwhile. Not in a backup:
  // a restore must not end a hold.
  `CREATE TABLE IF NOT EXISTS sf_hold (person TEXT PRIMARY KEY, why TEXT NOT NULL, at TEXT NOT NULL,
    by TEXT NOT NULL)`,
  // What the Organization agreed to for the Enclave fields of its apps. Not in a backup: a restore
  // must not bring back an agreement that ended.
  `CREATE TABLE IF NOT EXISTS sf_agreement (app TEXT NOT NULL, domain TEXT NOT NULL,
    agreement TEXT NOT NULL, PRIMARY KEY (app, domain))`,
  // The mail servers of the Organization its apps write through; their passwords are in the Vault.
  `CREATE TABLE IF NOT EXISTS sf_mail_sender (app TEXT PRIMARY KEY, sender TEXT NOT NULL,
    updated INTEGER NOT NULL, updated_by TEXT NOT NULL)`,
  // The domains its apps answer at, as the control plane says them (own-domains.ts): `main` for
  // the one the app's other addresses lead to. Not in a backup: the DNS decides, not the past.
  `CREATE TABLE IF NOT EXISTS sf_domain (host TEXT PRIMARY KEY, app TEXT NOT NULL,
    main INTEGER NOT NULL)`,
  // What the Organization's MCP address did, as an admin reads it (kept short, never restored).
  `CREATE TABLE IF NOT EXISTS sf_mcp_log (seq INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL, person TEXT NOT NULL, session TEXT NOT NULL, op TEXT NOT NULL,
    detail TEXT NOT NULL)`,
];

/** Of an app that declares none. */
const NO_SETTINGS: DeclaredSettings = { settings: {}, flags: {} };
/** What this host holds of one app, by its id: what leaves with it when it is removed. */
const APP_TABLES = [
  "sf_app",
  "sf_install",
  "sf_app_code",
  "sf_mail_sender",
  "app_access",
  "app_setting",
  "sf_vault",
] as const;
/** What is of no use once the app is gone for good. */
const APP_LEFTOVERS = [
  "notification",
  "message_mail",
  "message_push",
  "sf_app_request",
  "sf_app_pause",
  "machine_access",
  "sf_agreement",
] as const;
/** How long a removed app can be put back, unless its owner says otherwise, and at most. */
export const REMOVED_DAYS = { default: 30, max: 365 } as const;
const DAY_MS = 86_400_000;

/** How soon a host that did not hear of its pause is told again. */
const PAUSE_RETRY_MS = 60_000;
/** Where the time of the next backup waits while the alarm rings for a pause or a push. */
const BACKUP_DUE = "backup_due";

/** A handshake code lives 30 seconds and is used once (C10). */
const HANDOFF_SECONDS = 30;

/**
 * A code by mail: 6 digits, 10 minutes, burned after 5 wrong tries (C10, the same as the Rust
 * runtime); at most 5 sent to one address in an hour, so nobody floods a mailbox from here.
 */
export const SIGN_IN_CODE = {
  digits: 6,
  seconds: 10 * 60,
  attempts: 5,
  perHour: 5,
  window: 60 * 60,
} as const;
/** An invitation waits seven days (sf-core::access::invitation). */
const INVITATION_SECONDS = 7 * 24 * 60 * 60;
/** A passkey ceremony has 5 minutes to come back, once. */
const CHALLENGE_SECONDS = 5 * 60;

/** Who a request comes from, for one app: what the front door hands the App Host and the app. */
export interface ResolvedPerson {
  kind: "user";
  id: string;
  session: string;
  /** The levels the person holds in this app, sorted (`ctx.person.levels`). */
  levels: string[];
  assurance: Assurance;
  /** What the directory says of them, for `ctx.person`. */
  about?: PersonAbout;
}

/** A program that came with a key, for one app: never a person. */
export interface ResolvedMachine {
  kind: "machine";
  id: string;
  /** The key it came with. */
  session: string;
  name: string;
  levels: string[];
}

export type Refusal = SessionRefusal | "unknown_session" | "app_not_installed";

/** Why an invitation cannot be accepted (sf-core::access::invitation). */
export type InvitationRefusal = "already_accepted" | "revoked" | "expired" | "other_address";

/** A person of the directory, as sf-members lists them. */
export interface PersonRow {
  id: string;
  kind: "member" | "guest";
  email: string;
  name: string | null;
  locale: string | null;
  timeZone: string | null;
  disabled: boolean;
  /** Their team ids, sorted. */
  teams: string[];
}

/** The ways in an Organization allows besides passkey and code by mail. */
export interface SignInMethods {
  forgeron: boolean;
  /** The company's own accounts, by the name of its button. `only`: for everyone but admins. */
  company: { name: string; only: boolean } | null;
}

/** Why Sign in with Forgeron did not open a session. */
export type ForgeronRefusal = "method_off" | "not_member" | "linked_elsewhere" | "person_disabled";

/** Why a company account did not open a session. `identity`: what the company answered. */
export type CompanyRefusal = ForgeronRefusal | "unreachable" | "refused" | "identity";

/** Why a sign-in did not open a session. */
export type SignInRefusal = "wrong_code" | "unknown_passkey" | "company_only" | PasskeyRefusal;

/** A session the sign-in opened: the token goes once into the Organization's cookie. */
export interface Opened {
  ok: true;
  token: string;
  /** Seconds since the epoch. */
  expires: number;
}

/** Where a passkey ceremony runs: the sign-in address of the Organization. */
export interface RelyingParty {
  origin: string;
  rpId: string;
}

type Ceremony = "sign-in" | "register" | "approve";

/** An approval a person may answer, for the page where they do. */
export interface AskedApproval {
  /** The app that asks, by its address, and its name. */
  app: string;
  appName: string;
  run: string;
  step: string;
  title: string;
  /** What it shows, by label, as JSON says it. */
  show: { label: string; value: string }[];
}

/** What the page passes to `navigator.credentials` (its bytes in base64url). */
export interface PasskeyOptions {
  challenge: string;
  /** Registering only: who the passkey is for, and the keys the person already has. */
  user?: { id: string; name: string; displayName: string };
  exclude?: string[];
  /** Signing only: the passkeys of the person. */
  allow?: string[];
  algorithms: readonly number[];
}

export type Resolution = { ok: true; person: ResolvedPerson } | { ok: false; reason: Refusal };

/** An installed app, as the front door finds it from an address. */
export interface InstalledApp {
  app: string;
  slug: string;
  /** The bundle that serves (`sha256:` of its bundle.json); `null` before any install. */
  digest: string | null;
  /**
   * The paths of the Organization's own address the live version opens at (`system.address`,
   * a Clearance's): `/` for the hub. Every other app has only its own address.
   */
  paths: string[];
  /** What the live version opens to anyone (`public.expose`), as its admin approved it. */
  open: string[];
  /** What it opens to its guests, once signed in (`guests.sign-in`). */
  guests: string[];
  /** The domain of the Organization's own where people open it, once it is live. */
  domain?: string;
  /** Why it is paused, when it is: nothing of it answers, its data stays. */
  paused?: AppPause;
}

/** What an App Host was told of a pause, to say again only what changed. */
interface ToldPause {
  since: string;
  message: string;
  by: AppPause["by"];
  digest: string | null;
}

/** An app its owner removed: until when it can be put back. */
export interface RemovedApp {
  app: string;
  slug: string;
  at: string;
  until: string;
}

/** What removing an app takes away, as its owner reads it before. */
export interface RemovalPlan {
  app: string;
  /** Bytes; `null` when its host did not say. */
  database: number | null;
  files: number | null;
  /** The apps that call it through a bridge. */
  usedBy: string[];
  /** Set once it is removed. */
  removed: RemovedApp | null;
}

/** An app's pause, as its owner reads it. */
export interface PauseView {
  paused: AppPause | null;
  /** Until when it runs in spite of Forgeron's order. */
  resumedUntil: string | null;
  /** The mails that wait since a pause of Forgeron, for the owner to send or drop. */
  heldMails: number;
}

/** One person secret of an app, as the person's account shows it (never its value). */
export interface PersonSecret {
  /** The app's address. */
  app: string;
  appName: string;
  name: string;
  label: string;
  help: string | null;
  why: string;
  kind: string | null;
  set: boolean;
  updatedAt: string | null;
}

/** What the shared bar reads, addresses aside (see `OrgHostObject.launcherOf`). */
export interface Launcher {
  person: {
    id: string;
    name: string | null;
    email: string | null;
    teams: { id: string; name: string }[];
  };
  hub: InstalledApp | null;
  apps: (InstalledApp & {
    name: string;
    summary: string | null;
    icon: string | null;
    /** Whether its version runs workflows or jobs: without any, it asks for no approval. */
    works: boolean;
  })[];
}

/** A notification of a person's inbox, addresses aside; `app` is one they may open. */
interface InboxEntry {
  id: string;
  app: Launcher["apps"][number];
  title: string;
  body: string | null;
  link: string | null;
  /** Whose action it comes from. */
  by: { id: string; name: string | null } | null;
  tag: string | null;
  /** Seconds since the epoch. */
  at: number;
  read: boolean;
}

export interface Inbox {
  unread: number;
  entries: InboxEntry[];
  /** Where the older ones start (`before`); null at the end. */
  next: string | null;
}

/** An inbox keeps this many notifications, the newest (sf-members keeps as many). */
const INBOX_KEPT = 500;
/** Notifications per page. */
const INBOX_PAGE = 50;

/** A session of a person, as their account shows it. */
export interface OpenSession {
  id: string;
  method: string;
  created: number;
  lastUsed: number;
  expires: number;
  apps: string[];
}

/** A path an app may open at on the Organization's address: `/`, or `/<name>`. */
const ADDRESS_PATH = /^\/(?:[a-z][a-z0-9-]{0,38})?$/;

/** Whether the live version is a development one past its end: it stops answering (C9). */
function expired(state: InstallState | null): boolean {
  const live = state?.current;
  return live?.distribution === "development" && Date.parse(live.expiresAt ?? "") <= Date.now();
}

/** The `system.address` paths of a live version's permissions. */
function addressPaths(state: unknown): string[] {
  return targetsOf(state, "system.address").filter((t) => ADDRESS_PATH.test(t));
}

/** What the live version names in the `targets` of a permission. */
function targetsOf(state: unknown, permission: string): string[] {
  const current = (state as InstallState | null)?.current;
  const request = current?.permissions[permission] as { targets?: unknown } | undefined;
  const targets = Array.isArray(request?.targets) ? (request.targets as unknown[]) : [];
  return targets.filter((t): t is string => typeof t === "string");
}

/** What the Organization trusts, and who it is: set by Forgeron Cloud's control plane. */
export interface OrganizationConfig {
  /** The Organization's handle, which its apps are sealed for: `moreau`. */
  handle: string;
  /** What this instance goes by beside it (see `Place`); absent, the handle: the main one. */
  address?: string;
  storage?: string;
  root: TrustRoot;
  /**
   * Turned on by its owner: development versions install (C9). Off by default; `developerModeSet`
   * says who changed it last.
   */
  developerMode?: boolean;
  developerModeSet?: { by: string; at: string };
  /** Set by the owner: the days the audit log of the apps is kept. Absent: without end. */
  auditDays?: number;
  /** Set by an admin: only Official and Partner versions install (SF6020). */
  onlyTrusted?: boolean;
  /** Set by an admin: only versions Forgeron Cloud built install (SF6033). */
  officialBuildsOnly?: boolean;
  /** Isolation mode (SF6038): the exceptional permissions it still opens. Absent: off. */
  isolation?: string[];
  /**
   * Which of the organization's instances this is (`inst_…`): made once, at its first use, and
   * kept whatever its keys become. A Clearance may name it.
   */
  instance?: string;
}

const placeOf = ({ handle, address = handle, storage = handle }: OrganizationConfig): Place => ({
  organization: handle,
  address,
  storage,
});

/** The chat channels an admin connected for an app, and what it posted. */
interface ChatChannels {
  channels: { name: string; tool: ChatTool | null; at: string; by: string }[];
  messages: ChatLogLine[];
}

/** Where the account the text messages leave from is in the Vault: no app has an empty name. */
const SMS_ACCOUNT = "sms.account";
/** What an app may send in a month when the owner set nothing. */
const SMS_LIMIT = 500;

interface SmsRules {
  /** The countries the apps may write to (`+33`). */
  prefixes: string[];
  /** What each app may send in a month, as the provider bills it. */
  limit: number;
  /** For one app, by its id. */
  apps: Record<string, number>;
  at: string;
  by: string;
}

/** What the owner sees of the text messages: never the keys of the account. */
export interface SmsSettings {
  account: { provider: SmsAccount["provider"]; sender: string } | null;
  prefixes: string[];
  limit: number;
  /** Those that sent some lately, or have a limit of their own. */
  apps: { app: string; limit: number; used: number; messages: SmsLogLine[] }[];
  at: string | null;
  by: string | null;
}

/** Why a number was not taken, or its code refused. */
export type PhoneRefusal =
  | "not_connected"
  | "country_closed"
  | "too_many"
  | "not_sent"
  | "wrong_code";

/** What a person or an admin chooses for the messages of the apps. */
interface ChoiceKinds {
  mail: MailChoice;
  push: "on" | "off";
}

/** What was chosen for the mails or the pushes of the messages, and the messages known here. */
interface MessageChoices<Kind extends keyof ChoiceKinds> {
  choices: {
    /** Null for every app. */
    app: string | null;
    /** Null for every message of the app. */
    message: string | null;
    choice: ChoiceKinds[Kind];
    /** By an admin, over what the person chose. */
    imposed: boolean;
  }[];
  messages: { app: string; message: string }[];
}

/** An installed version something was revoked under, and why. */
export interface RevokedVersion {
  app: string;
  version: string;
  reason: string;
  /** Set when Forgeron paused it: it does not serve any more. */
  paused?: boolean;
}

/** How an install request ended. */
/** Where a system app's sealed file is kept: by digest, then path. */
export const systemKey = (digest: string, path: string) =>
  `system/${digest.replace(/^sha256:/, "")}/${path}`;

export type InstallResult =
  | {
      ok: true;
      app: string;
      outcome: "live" | "waiting-approval" | "already-live" | "skipped";
      version?: string;
      migrated?: string[];
      added?: string[];
    }
  | { ok: false; code: string; message: string; details: string[] };

const nowSeconds = () => Math.floor(Date.now() / 1000);
const rfc3339 = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** The bindings of an Org Host: the hosts', and the secret its backups are sealed under. */
export interface OrgBindings extends HostBindings {
  /** 32 random bytes or more, base64: each Organization's key is derived from it (HKDF). */
  SF_BACKUP_KEY?: string;
}

/**
 * What a backup keeps of the Organization: the directory, its apps and their versions; never a
 * session, a code nor a ceremony in progress, which a restore must not bring back to life.
 */
const DIRECTORY = new Set([
  "person",
  "team",
  "team_member",
  "team_grant",
  "app_access",
  "app_setting",
  "invitation",
  "sf_app",
  "sf_passkey",
  "sf_org_config",
  "sf_install",
  "sf_install_history",
  "sf_app_code",
  "sf_bridge_peer",
  "sf_account_link",
  "sf_company_link",
  "sf_directory_person",
  "sf_directory_team",
  "sf_app_request",
  "sf_vault",
  // What was spent is not here: like the audit, a restore never rewinds it.
  "sf_ai_setting",
  "sf_mail_sender",
  "notification",
  "message_mail",
  // The devices are not here: like the sessions they were added in, a restore ends them.
  "message_push",
]);
/** The keys of the AI sources in the Vault: an app's id has no colon. */
const AI_LABEL = "sf:ai";
/** The Vault's label of the key that signs the pushes. */
const PUSH_LABEL = "sf:push";
/** The Vault's label of the secrets that sign the webhooks sent, by id. */
const WEBHOOK_LABEL = "sf:webhooks";
/** Why an approval of the company opens nothing, for who set it up. */
const NOT_APPROVED = {
  method_off: "this Organization does not take approvals",
  not_member: "nobody here is this account: its person signs in here once, or is invited",
  linked_elsewhere: "the member with this address signs in with another account",
  person_disabled: "this member is turned off",
};
/** The Vault's label of the secret of the company's sign-in. */
const COMPANY_LABEL = "sf:sign-in";
const backedUp = (table: string) => DIRECTORY.has(table);
/** A restore keeps the install history as it is: like the audit, it is never rewound. */
const restored = (table: string) => DIRECTORY.has(table) && table !== "sf_install_history";

/** What an admin holds in an Organization. */
export interface Holds {
  people: (PersonHold & { email: string | null })[];
  rows: (RowHold & { app: string })[];
}

/** What an app asks for in a data domain, and what the Organization agreed to. */
export interface AgreementView extends EnclaveRequest {
  app: string;
  /** `null`: nothing opens. */
  agreement: (Agreement & { by: string; at: string }) | null;
}

/** One backup, as sealed. */
interface OrganizationBackup {
  format: "stackforge-backup/1";
  org: string;
  at: string;
  directory: TableDump;
  apps: Record<string, AppData>;
}

/** The sealed bytes of an app's pieces. */
const partBytes = (data: AppData): number =>
  [data.host, ...Object.values(data.databases)]
    .flatMap((saved) => ("parts" in saved ? saved.parts : []))
    .reduce((total, part) => total + part.bytes, 0);

/** What a restore answers: how many apps came back, and the backup taken just before it. */
export type Restored =
  | { ok: true; apps: number; before: string | null }
  | { ok: false; reason: "unknown_backup" | "backup_failed" | "damaged_backup" };

/** Where the list of saved bytes a backup needs is kept (outside `<org>/`, which lists backups). */
const refsKey = (org: string, backup: string) =>
  `${org}.files-refs/${backup.slice(org.length + 1)}.json`;

/** When the key of a backup says it was taken (see backupKey); NaN for another key. */
const takenAt = (key: string) =>
  Date.parse(
    (key.split("/").pop() ?? "")
      .replace(/\.sfb$/, "")
      .replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, "T$1:$2:$3.$4Z"),
  );

/** What the console's Hosting page reads of an Organization's server (see `OrgHostObject.hosting`). */
export interface HostingFacts {
  /** The bytes the Org Host's own database takes. */
  server: number;
  /** Each installed app, with what it takes; `null` when its host did not answer. */
  apps: {
    app: string;
    slug: string;
    database: number | null;
    files: number | null;
    /** The paths of the Organization's own address it opens at (`system.address`). */
    paths: string[];
  }[];
  /** The backups kept, newest first; what an older one holds is `null` (not recorded then). */
  backups: {
    key: string;
    at: number;
    bytes: number | null;
    apps: string[] | null;
    files: number | null;
  }[];
  /** The latest entries of the install history, newest first. */
  history: {
    app: string;
    at: string;
    action: string;
    version: string;
    /** For a `live` entry: the app's first, which installed it (the others updated it). */
    first: boolean;
  }[];
}

/** The permissions a version asks, by id, with what each declares. */
type PermissionFacts = Record<string, { level?: string; why?: string; targets?: string[] }>;

/** One app as its Hosting page reads it: the live version's outline, its versions, its sizes. */
export interface AppFacts {
  app: string;
  slug: string;
  /** The paths of the Organization's own address it opens at (`system.address`). */
  paths: string[];
  /** The live version; `null` before one. */
  live: {
    version: string;
    digest: string;
    name: string;
    receivedAt: string;
    liveSince: string | null;
    sealedBy: string[];
    trust: string | null;
    permissions: PermissionFacts;
    bridges: { provides: string[]; consumes: string[] };
    resources: { kind: string; name: string }[];
    crons: { name: string; cron: string; timezone: string }[];
    realtime: { name: string; presence: boolean }[];
    files: { maxBytes: number; types: string[] } | null;
    profiles: string[];
    outline: NonNullable<Release["outline"]> | null;
  } | null;
  /** The version waiting for an admin, if any. */
  pending: string | null;
  /** The versions kept, newest first, the live one at the top. */
  versions: { version: string; at: string; live: boolean }[];
  sizes: { database: number; host: number; files: number } | null;
}

export class OrgHostObject extends DurableObject<OrgBindings> {
  readonly #agents: AgentSockets;
  readonly #pushes: PushQueue;

  constructor(ctx: DurableObjectState, env: OrgBindings) {
    super(ctx, env);
    this.#agents = new AgentSockets(ctx);
    this.#pushes = new PushQueue(ctx.storage.sql);
    this.#init();
  }

  /** The tables and built-in teams of a new Organization. */
  #init(): void {
    const { ctx } = this;
    for (const statement of SCHEMA) ctx.storage.sql.exec(statement);
    if (!this.#rows("PRAGMA table_info(sf_challenge)").some((column) => column[1] === "signed"))
      ctx.storage.sql.exec("ALTER TABLE sf_challenge ADD COLUMN signed TEXT");
    // A passkey opens the address it was made at alone. Those kept from before that address was
    // noted were made under the first domain the Organizations had.
    if (!this.#rows("PRAGMA table_info(sf_passkey)").some((column) => column[1] === "rp")) {
      ctx.storage.sql.exec("ALTER TABLE sf_passkey ADD COLUMN rp TEXT");
      const domains = domainsOf(this.env);
      if (domains !== null)
        ctx.storage.sql.exec(
          "UPDATE sf_passkey SET rp = ?",
          `${this.#place().address}.${domains.formerDomains?.[0] ?? domains.domain}`,
        );
    }
    if (!this.#rows("PRAGMA table_info(notification)").some((column) => column[1] === "message"))
      ctx.storage.sql.exec("ALTER TABLE notification ADD COLUMN message TEXT");
    if (!this.#rows("PRAGMA table_info(notification)").some((column) => column[1] === "pushed"))
      ctx.storage.sql.exec("ALTER TABLE notification ADD COLUMN pushed INTEGER");
    if (!this.#rows("PRAGMA table_info(person)").some((column) => column[1] === "phone"))
      ctx.storage.sql.exec("ALTER TABLE person ADD COLUMN phone TEXT");
    if (!this.#rows("PRAGMA table_info(notification)").some((column) => column[1] === "actor"))
      ctx.storage.sql.exec("ALTER TABLE notification ADD COLUMN actor TEXT");
    for (const team of BUILT_IN_TEAMS) {
      ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO team (id, name, built_in) VALUES (?, ?, 1)",
        team.id,
        team.name,
      );
      ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO team_grant (team, permissions) VALUES (?, ?)",
        team.id,
        JSON.stringify(team.permissions),
      );
    }
  }

  #id(prefix: "per_" | "ses_" | "inv_"): string {
    return `${prefix}${ulid(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`;
  }

  #rows(query: string, ...params: unknown[]): unknown[][] {
    return Array.from(this.ctx.storage.sql.exec(query, ...params).raw());
  }

  // --- people and teams (sf-members) ---

  /** Adds a member (or a guest) and returns their `per_` id; an address has one person. */
  addPerson(person: { name?: string | null; email: string; guest?: boolean }): string {
    const email = normalizeEmail(person.email);
    if (this.#personByEmail(email)) throw new Error(`email_taken: ${email} is already a person.`);
    const id = this.#id("per_");
    this.ctx.storage.sql.exec(
      "INSERT INTO person (id, kind, email, name, created) VALUES (?, ?, ?, ?, ?)",
      id,
      person.guest ? "guest" : "member",
      email,
      person.name ?? null,
      nowSeconds(),
    );
    return id;
  }

  #personByEmail(email: string): { id: string; name: string; disabled: boolean } | null {
    const row = this.#rows("SELECT id, name, disabled FROM person WHERE email = ?", email)[0];
    return row
      ? { id: String(row[0]), name: String(row[1] ?? ""), disabled: Number(row[2]) === 1 }
      : null;
  }

  /** A person with their teams, sorted; `null` when unknown. */
  person(id: string): PersonRow | null {
    const row = this.#rows(
      "SELECT id, kind, email, name, locale, time_zone, disabled FROM person WHERE id = ?",
      id,
    )[0];
    return row ? { ...personRow(row), teams: this.#teams(id) } : null;
  }

  /** Every person, by id, with their teams. */
  people(): PersonRow[] {
    return this.#rows(
      "SELECT id, kind, email, name, locale, time_zone, disabled FROM person ORDER BY id",
    ).map((row) => ({ ...personRow(row), teams: this.#teams(String(row[0])) }));
  }

  /**
   * Disables or enables a person. Disabling ends every session they have, at once: enabling
   * them again does not bring one back.
   */
  setActive(person: string, active: boolean): void {
    this.ctx.storage.sql.exec(
      "UPDATE person SET disabled = ? WHERE id = ?",
      active ? 0 : 1,
      person,
    );
    if (!active) this.endSessionsOf(person);
  }

  /** Creates a team, or renames it. */
  putTeam(id: string, name: string): void {
    if (!isTeamId(id)) throw new Error(`bad_team_id: \`${id}\` is not a team id.`);
    this.ctx.storage.sql.exec(
      "INSERT INTO team (id, name) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name",
      id,
      name,
    );
  }

  /** Every team, by id. */
  teams(): { id: string; name: string; builtIn: boolean }[] {
    return this.#rows("SELECT id, name, built_in FROM team ORDER BY id").map((r) => ({
      id: String(r[0]),
      name: String(r[1]),
      builtIn: Number(r[2]) === 1,
    }));
  }

  /** Deletes a team: its people stay in the Organization, and what it opened closes. */
  deleteTeam(id: string): void {
    this.#requireTeam(id);
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM app_access WHERE subject = ?", `team:${id}`);
      this.ctx.storage.sql.exec("DELETE FROM team_member WHERE team = ?", id);
      this.ctx.storage.sql.exec("DELETE FROM team_grant WHERE team = ?", id);
      this.ctx.storage.sql.exec("DELETE FROM team WHERE id = ? AND built_in = 0", id);
    });
  }

  #requireTeam(team: string): void {
    if (this.#rows("SELECT 1 FROM team WHERE id = ?", team).length === 0)
      throw new Error(`unknown_team: no team \`${team}\`.`);
  }

  addToTeam(person: string, team: string): void {
    this.#requireTeam(team);
    if (this.#rows("SELECT 1 FROM person WHERE id = ?", person).length === 0)
      throw new Error(`unknown_person: no person \`${person}\`.`);
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO team_member (team, person) VALUES (?, ?)",
      team,
      person,
    );
  }

  removeFromTeam(person: string, team: string): void {
    this.ctx.storage.sql.exec(
      "DELETE FROM team_member WHERE team = ? AND person = ?",
      team,
      person,
    );
  }

  #teams(person: string): string[] {
    return this.#rows("SELECT team FROM team_member WHERE person = ? ORDER BY team", person).map(
      (r) => String(r[0]),
    );
  }

  // --- the platform: who administers the Organization ---

  #teamPermissions(team: string): string[] {
    const row = this.#rows("SELECT permissions FROM team_grant WHERE team = ?", team)[0];
    return row ? (JSON.parse(String(row[0])) as string[]) : [];
  }

  /** A person's platform permissions, in catalog order; none when disabled or unknown. */
  platformPermissions(person: string): string[] {
    const row = this.#rows("SELECT disabled FROM person WHERE id = ?", person)[0];
    if (!row || Number(row[0]) === 1) return [];
    return platformPermissionsOf(this.#teams(person).flatMap((t) => this.#teamPermissions(t)));
  }

  /** What a team gives in platform permissions, in catalog order. */
  teamPlatformPermissions(team: string): string[] {
    return platformPermissionsOf(this.#teamPermissions(team));
  }

  /**
   * Gives a team platform permissions, as `by`, who must hold every permission given or taken
   * away (no escalation). The admin team cannot be changed. What is stored is the fewest grants
   * that give the same.
   */
  setTeamPermissions(
    by: string,
    team: string,
    permissions: string[],
  ): { ok: true } | { ok: false; reason: "locked_team" } | { ok: false; missing: string[] } {
    if (team === ADMIN_TEAM) return { ok: false, reason: "locked_team" };
    this.#requireTeam(team);
    const missing = missingToGrant(this.platformPermissions(by), [
      ...permissions,
      ...this.#teamPermissions(team),
    ]);
    if (missing.length > 0) return { ok: false, missing };
    this.ctx.storage.sql.exec(
      `INSERT INTO team_grant (team, permissions) VALUES (?, ?)
       ON CONFLICT (team) DO UPDATE SET permissions = excluded.permissions`,
      team,
      JSON.stringify(minimalPlatform(permissions)),
    );
    return { ok: true };
  }

  // --- invitations: seven days, once, for the invited address only ---

  /**
   * Invites an address into teams: the token goes in the mail, once; only its sha256 is kept. A
   * pending invitation of the same address is revoked.
   */
  invite(
    email: string,
    teams: string[],
    invitedBy: string | null,
  ): { id: string; token: string; email: string; expires: number } {
    const address = normalizeEmail(email);
    if (this.#personByEmail(address))
      throw new Error(`email_taken: ${address} is already a person.`);
    for (const team of teams) this.#requireTeam(team);
    const now = nowSeconds();
    this.ctx.storage.sql.exec(
      "UPDATE invitation SET revoked = 1 WHERE email = ? AND accepted IS NULL",
      address,
    );
    const id = this.#id("inv_");
    const token = randomToken();
    const expires = now + INVITATION_SECONDS;
    this.ctx.storage.sql.exec(
      `INSERT INTO invitation (id, email, teams, invited_by, token_sha256, created, expires)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      address,
      JSON.stringify(teams),
      invitedBy,
      sha256(token),
      now,
      expires,
    );
    return { id, token, email: address, expires };
  }

  /** The person who has this address, if any: the console asks whether its owner joined. */
  memberByEmail(email: string): { id: string; name: string; disabled: boolean } | null {
    return this.#personByEmail(normalizeEmail(email));
  }

  /** The invitations still waiting, newest first: never their token. */
  pendingInvitations(): { id: string; email: string; teams: string[]; expires: number }[] {
    return this.#rows(
      `SELECT id, email, teams, expires FROM invitation
       WHERE accepted IS NULL AND revoked = 0 AND expires > ? ORDER BY created DESC`,
      nowSeconds(),
    ).map((r) => ({
      id: String(r[0]),
      email: String(r[1]),
      teams: JSON.parse(String(r[2])) as string[],
      expires: Number(r[3]),
    }));
  }

  /** The invitations still waiting, with who invited: what Administration lists. */
  waitingInvitations(): {
    id: string;
    email: string;
    teams: string[];
    invitedBy: string | null;
    expires: number;
  }[] {
    return this.#rows(
      `SELECT id, email, teams, invited_by, expires FROM invitation
       WHERE accepted IS NULL AND revoked = 0 AND expires > ? ORDER BY created DESC`,
      nowSeconds(),
    ).map((r) => ({
      id: String(r[0]),
      email: String(r[1]),
      teams: JSON.parse(String(r[2])) as string[],
      invitedBy: r[3] === null ? null : String(r[3]),
      expires: Number(r[4]),
    }));
  }

  /** Withdraws a waiting invitation: its link stops working. */
  revokeInvitation(id: string): void {
    this.ctx.storage.sql.exec(
      "UPDATE invitation SET revoked = 1 WHERE id = ? AND accepted IS NULL",
      id,
    );
  }

  /** The address an invitation is for, while it can be accepted; `null` otherwise. */
  invitation(token: string): { email: string } | null {
    const found = this.#invitation(token);
    return found && invitationRefusal(found, found.email, nowSeconds()) === null
      ? { email: found.email }
      : null;
  }

  #invitation(token: string): (Invitation & { id: string; teams: string[] }) | null {
    const row = this.#rows(
      `SELECT id, email, teams, expires, accepted, revoked FROM invitation
       WHERE token_sha256 = ?`,
      sha256(token),
    )[0];
    return row
      ? {
          id: String(row[0]),
          email: String(row[1]),
          teams: JSON.parse(String(row[2])) as string[],
          expires: Number(row[3]),
          accepted: row[4] !== null,
          revoked: Number(row[5]) === 1,
        }
      : null;
  }

  /**
   * Accepts an invitation for whoever proved `email`: the person is created in the invited
   * teams that still exist, and a session opens for them. Holding the token proves the mailbox:
   * it was only ever sent there.
   */
  acceptInvitation(
    token: string,
    email: string,
    name: string | null,
  ): Opened | { ok: false; reason: InvitationRefusal | "unknown_invitation" | "company_only" } {
    if (this.#company().declared()?.required) return { ok: false, reason: "company_only" };
    const found = this.#invitation(token);
    if (!found) return { ok: false, reason: "unknown_invitation" };
    const now = nowSeconds();
    const refusal = invitationRefusal(found, email, now);
    if (refusal !== null) return { ok: false, reason: refusal };
    const person = this.#accept(found, name, now);
    const opened = this.#open(person, "email_code");
    return { ok: true, token: opened.token, expires: opened.expires };
  }

  /** The invited person joins the invited teams that still exist; returns their `per_` id. */
  #accept(found: { id: string; email: string; teams: string[] }, name: string | null, now: number) {
    const person = this.addPerson({ email: found.email, name });
    for (const team of found.teams)
      if (this.#rows("SELECT 1 FROM team WHERE id = ?", team).length > 0)
        this.addToTeam(person, team);
    this.ctx.storage.sql.exec(
      "UPDATE invitation SET accepted = ?, accepted_by = ? WHERE id = ?",
      now,
      person,
      found.id,
    );
    return person;
  }

  // --- sign-in methods, and Sign in with Forgeron ---

  /** The ways in this Organization allows besides passkey and code: Forgeron is on by default. */
  signInMethods(): SignInMethods {
    const row = this.#rows("SELECT v FROM sf_org_config WHERE k = 'sign_in_forgeron'")[0];
    const company = this.#company().declared();
    return {
      forgeron: row === undefined || String(row[0]) !== "off",
      company: company && { name: company.name, only: company.required },
    };
  }

  /** Whether this person signs in with the company's account and no other way. */
  #companyOnly(person: string): boolean {
    if (!this.#company().declared()?.required) return false;
    const admin = "SELECT 1 FROM team_member WHERE person = ? AND team = ?";
    return this.#rows(admin, person, ADMIN_TEAM).length === 0;
  }

  /** An admin turns Sign in with Forgeron on or off. Off, the links made stay for later. */
  setSignInMethod(method: "forgeron", on: boolean): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_org_config (k, v) VALUES (?, ?)",
      `sign_in_${method}`,
      on ? "on" : "off",
    );
  }

  /**
   * The app `<org>.<domain>` opens by default, as its address slug; `null` is the Organization's
   * hub (the app mounted at the root), or the sign-in's own page where there is none.
   */
  defaultApp(): string | null {
    const row = this.#rows("SELECT v FROM sf_org_config WHERE k = 'default_app'")[0];
    const slug = row === undefined ? null : String(row[0]);
    return slug !== null && this.appAt(slug)?.digest != null ? slug : null;
  }

  /** An admin picks the default app, or `null` for the hub. Gives whether it is accepted. */
  setDefaultApp(slug: string | null): boolean {
    if (slug !== null && this.appAt(slug)?.digest == null) return false;
    if (slug === null)
      this.ctx.storage.sql.exec("DELETE FROM sf_org_config WHERE k = 'default_app'");
    else
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO sf_org_config (k, v) VALUES ('default_app', ?)",
        slug,
      );
    return true;
  }

  /**
   * The directory an App Host reads (host-api people.* and the person ops): everyone of the
   * Organization with their teams, disabled ones too, and the teams by id.
   */
  directory(app?: string): {
    people: Record<string, ListedPerson>;
    teams: Record<string, { name: string }>;
    /**
     * What was given to the settings and flags of `app`: `GivenSetting[]`, in JSON, since the type
     * of a Durable Object's stub cannot follow a JSON value, which holds itself.
     */
    settings: string;
    agreements?: Record<string, Agreement>;
  } {
    const agreements = app === undefined ? {} : this.#agreementsOf(app);
    return {
      ...(Object.keys(agreements).length === 0 ? {} : { agreements }),
      settings: JSON.stringify(app === undefined ? [] : this.#settings().given(app)),
      people: Object.fromEntries(
        this.people().map((p) => [
          p.id,
          {
            email: p.email,
            ...(p.name === null ? {} : { name: p.name }),
            kind: p.kind,
            teams: p.teams,
            ...(p.locale === null ? {} : { locale: p.locale }),
            ...(p.timeZone === null ? {} : { time_zone: p.timeZone }),
            disabled: p.disabled,
          },
        ]),
      ),
      teams: Object.fromEntries(this.teams().map((t) => [t.id, { name: t.name }])),
    };
  }

  /** The members a Forgeron account is linked to: `per_` id to the account's `acct_` id. */
  accountLinks(): Record<string, string> {
    return Object.fromEntries(
      this.#rows("SELECT person, account FROM sf_account_link").map((r) => [
        String(r[0]),
        String(r[1]),
      ]),
    );
  }

  /**
   * Signs in a person whom Forgeron Cloud vouches for. Being a Forgeron account opens nothing:
   * the account is a member already linked, or the first time a member (or a person invited)
   * with the same proven address, then linked for good. The session keeps the proof Forgeron
   * made, a passkey, at its own time.
   */
  signInWithForgeron(who: {
    account: string;
    email: string;
    name: string;
    authenticated: number;
  }): (Opened & { linked: boolean }) | { ok: false; reason: ForgeronRefusal } {
    if (!this.signInMethods().forgeron) return { ok: false, reason: "method_off" };
    const now = nowSeconds();
    const address = normalizeEmail(who.email);
    let person: string;
    let linked = false;
    const link = this.#rows("SELECT person FROM sf_account_link WHERE account = ?", who.account)[0];
    if (link !== undefined) person = String(link[0]);
    else {
      const member = this.#personByEmail(address);
      if (member !== null) {
        const taken = this.#rows("SELECT 1 FROM sf_account_link WHERE person = ?", member.id);
        if (taken.length > 0) return { ok: false, reason: "linked_elsewhere" };
        person = member.id;
      } else {
        const invited = this.#invited(address, now);
        if (invited === null) return { ok: false, reason: "not_member" };
        person = this.#accept(invited, who.name.trim().slice(0, 100) || null, now);
      }
      this.ctx.storage.sql.exec(
        "INSERT INTO sf_account_link (account, person, created) VALUES (?, ?, ?)",
        who.account,
        person,
        now,
      );
      linked = true;
    }
    const row = this.#rows("SELECT disabled FROM person WHERE id = ?", person)[0];
    if (!row || Number(row[0]) === 1) return { ok: false, reason: "person_disabled" };
    if (this.#companyOnly(person)) return { ok: false, reason: "method_off" };
    const opened = this.#open(person, "passkey", who.authenticated);
    return { ok: true, token: opened.token, expires: opened.expires, linked };
  }

  /** The invitation that waits for an address. */
  #invited(address: string, now: number) {
    const row = this.#rows(
      `SELECT id, email, teams FROM invitation WHERE email = ? AND accepted IS NULL
       AND revoked = 0 AND expires > ? ORDER BY created DESC LIMIT 1`,
      address,
      now,
    )[0];
    if (row === undefined) return null;
    const teams = JSON.parse(String(row[2])) as string[];
    return { id: String(row[0]), email: String(row[1]), teams };
  }

  // --- sign-in with the company's own accounts (company.ts) ---

  #company(): CompanyStore {
    return new CompanyStore(this.ctx.storage.sql);
  }

  /** The company's sign-in, for its owner, and the address to give its service. */
  companySignIn(): {
    company: CompanyView | null;
    redirect: string;
    directory: DirectoryView | null;
    directory_address: string;
    assistant_address: string;
  } {
    const domains = domainsOf(this.env);
    const origin = domains === null ? "" : orgOrigin(this.#place().address, domains.domain);
    return {
      company: this.#company().view(),
      redirect: `${origin}${COMPANY_PATH}`,
      directory: this.#directory().view(),
      directory_address: `${origin}${SCIM_PATH}`,
      assistant_address: origin,
    };
  }

  /** Makes a change to it; the secret is kept sealed. A token is given back once. */
  async changeCompany(
    change: CompanyChange,
    by: string,
  ): Promise<{ refused: string } | { directory_token: string } | null> {
    if (change.do === "directory") {
      const directory = this.#directory();
      if (!change.on) {
        directory.endTokens();
        return null;
      }
      const token = `sfd_${randomToken()}`;
      directory.addToken(token, by, nowSeconds());
      return { directory_token: token };
    }
    const secret = async (value: string | null) =>
      value === null
        ? this.deleteSecret(COMPANY_LABEL, "", "secret")
        : this.setSecret(COMPANY_LABEL, "", "secret", value, by);
    try {
      await this.#company().change(change, this.outside(), ownDomainsOf(this.env), secret);
      if (!this.#company().declared()?.assistants) this.#oauth().endApproved();
      return null;
    } catch (error) {
      if (error instanceof CompanyError) return { refused: error.message };
      throw error;
    }
  }

  // --- the company's directory (directory.ts) ---

  #directory(): DirectoryStore {
    return new DirectoryStore(this.ctx.storage.sql, {
      join: (email, name) => {
        const now = nowSeconds();
        const invited = this.#invited(email, now);
        return invited === null
          ? this.addPerson({ email, name })
          : this.#accept(invited, name, now);
      },
      setActive: (person, active) => this.setActive(person, active),
      putTeam: (id, name) => this.putTeam(id, name),
    });
  }

  /** Answers the company's directory; `null` when the token is not its own. */
  directoryAsks(
    token: string,
    asked: { method: string; path: string; search: string; body: string; base: string },
  ): { status: number; body: string | null } | null {
    const directory = this.#directory();
    if (!directory.opens(token, nowSeconds())) return null;
    const { method, path, search, base } = asked;
    const answer = ({ status, body }: ScimReply) => ({
      status,
      body: body === null ? null : JSON.stringify(body),
    });
    try {
      const body = asked.body === "" ? undefined : readScimBody(asked.body);
      const request = { method, path, query: new URLSearchParams(search), body, base };
      return answer(this.ctx.storage.transactionSync(() => scim(directory, request)));
    } catch (error) {
      if (error instanceof ScimRefusal) return answer(error.reply());
      throw error;
    }
  }

  /** Where a person signs in at their company; null when it is not offered. */
  companyStart(ask: Parameters<typeof companyAddress>[1]): string | null {
    const declared = this.#company().declared();
    return declared && companyAddress(declared.client, ask);
  }

  /**
   * Signs in a person who comes back from their company. The account is the one linked to a
   * member, or it is linked now, once: to the person whose invitation it came with, or where the
   * owner allowed it to the member, or the person invited, with the address the company proved.
   */
  async signInWithCompany(
    given: { code: string; verifier: string; nonce: string; redirect: string },
    invitation: string | null,
  ): Promise<Opened | { ok: false; reason: CompanyRefusal }> {
    const company = this.#company();
    const declared = company.declared();
    const secret = await this.secretValue(COMPANY_LABEL, "secret", null);
    if (declared === null || secret === undefined) return { ok: false, reason: "method_off" };
    const now = nowSeconds();
    const answer = await companyPerson(this.outside(), declared.client, secret, given, now);
    if (!answer.ok) {
      company.note({ at: now, why: answer.why.slice(0, 200) });
      return { ok: false, reason: answer.reason };
    }
    company.note(null);
    const found = this.#companyMember(answer.person, invitation, now);
    if (typeof found === "string") return { ok: false, reason: found };
    const opened = this.#open(found.person, "company", answer.person.at);
    return { ok: true, token: opened.token, expires: opened.expires };
  }

  /** The active member an account of the company is, linked for good the first time. */
  #companyMember(
    { subject, email, name }: CompanyAccount,
    invitation: string | null,
    now: number,
  ): { person: string } | "method_off" | "not_member" | "linked_elsewhere" | "person_disabled" {
    const company = this.#company();
    const declared = company.declared();
    if (declared === null) return "method_off";
    const { issuer } = declared.client.service;
    let person = company.personOf(issuer, subject);
    // The company's directory may have said who this account is, whatever its address.
    const listed = person === null ? this.#directory().personOf(subject) : null;
    if (listed !== null) {
      person = listed;
      company.link(issuer, subject, person, now);
    }
    if (person === null) {
      // The link of an invitation was only ever sent to the address it is for.
      const held = invitation === null ? null : this.#invitation(invitation);
      const asked = held && invitationRefusal(held, held.email, now) === null ? held : null;
      const address = asked?.email ?? (declared.byAddress && email ? normalizeEmail(email) : null);
      if (address === null) return "not_member";
      const member = this.#personByEmail(address);
      if (member !== null) {
        if (company.taken(issuer, member.id)) return "linked_elsewhere";
        person = member.id;
      } else {
        const invited = asked ?? this.#invited(address, now);
        if (invited === null) return "not_member";
        person = this.#accept(invited, name, now);
      }
      company.link(issuer, subject, person, now);
    }
    const row = this.#rows("SELECT disabled FROM person WHERE id = ?", person)[0];
    if (!row || Number(row[0]) === 1) return "person_disabled";
    return { person };
  }

  /** Whether an assistant that the company approves connects without a consent screen. */
  companyApproves(): boolean {
    return this.#company().declared()?.assistants === true;
  }

  /** An assistant presents what the company approved: a token of the MCP address. */
  async oauthApproved(assertion: string, asks: Asks, scope: string): Promise<Result<Tokens>> {
    const no = (error: Refused["error"], description: string): Refused => ({
      ok: false,
      error,
      description,
    });
    const off = no("unsupported_grant_type", "this Organization does not take approvals");
    const company = this.#company();
    const declared = company.declared();
    if (!declared?.assistants) return off;
    const now = nowSeconds();
    const approval = await companyApproval(this.outside(), assertion, declared.client, asks, now);
    if (approval === null)
      return no("temporarily_unavailable", "the company's service does not give its keys now");
    if (typeof approval === "string")
      return no("invalid_grant", `this approval is not taken: ${approval}`);
    // Read again: the owner may have changed it while the service answered.
    if (company.declared()?.client.service.issuer !== declared.client.service.issuer) return off;
    if (!this.companyApproves()) return off;
    return this.ctx.storage.transactionSync(() => {
      if (!this.#oauth().takeApproval(approval.id, approval.until, now))
        return no("invalid_grant", "this approval was used already");
      const found = this.#companyMember(approval.person, null, now);
      if (typeof found === "string") return no("invalid_grant", NOT_APPROVED[found]);
      const { person } = found;
      const assurance = { method: "company", at: approval.person.at } as const;
      const { client, resource } = asks;
      return this.#oauth().approved({ client, person, resource, scope, assurance }, now);
    });
  }

  // --- apps and grants ---

  /**
   * An app is installed, or updated: its `access` from the manifest. While it has no grants,
   * the admin team gets every level and everyone the default profile; later they stay as
   * written.
   */
  installApp(app: string, access: unknown, address?: string | null): void {
    const slug = this.#freeAddress(app, address);
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_app (app, access, slug) VALUES (?, ?, ?)",
      app,
      JSON.stringify(access ?? {}),
      slug,
    );
    if (this.#rows("SELECT 1 FROM app_access WHERE app = ? LIMIT 1", app).length > 0) return;
    for (const [subject, grant] of Object.entries(AppAccess.fromManifest(access).defaultGrants()))
      if (grant) this.setGrant(app, subject, grant);
  }

  /** The address `app` has since its first install, `undefined` before. */
  #addressOf(app: string): string | undefined {
    return this.#rows("SELECT slug FROM sf_app WHERE app = ?", app)[0]?.[0] as string | undefined;
  }

  /**
   * The address of `app` in the Organization: by default its name, `crm` for `moreau.crm`, with no
   * hyphen (`my-crm` is `mycrm`): the hyphen of an address separates app and Organization. An
   * address stays with the app that has it: `sam.admin` never takes Administration's.
   */
  #freeAddress(app: string, address?: string | null): string {
    const slug = address ?? defaultAddress(app);
    if (!NAME.test(slug)) throw new Error(`\`${slug}\` is not an address.`);
    const held = this.#rows(
      `SELECT app FROM (SELECT app, slug FROM sf_app UNION ALL SELECT app, slug FROM sf_removed)
       WHERE slug = ? AND app <> ?`,
      slug,
      app,
    )[0];
    if (held !== undefined)
      throw new InstallError(
        "SF7009",
        `The address \`${slug}\` belongs to ${String(held[0])} here: give ${app} another name.`,
      );
    return slug;
  }

  /**
   * Every installed app, by id: its address, the bundle that serves (`null` before any version
   * is live), its live version and the one waiting, if any.
   */
  apps(): {
    app: string;
    slug: string;
    digest: string | null;
    version: string | null;
    pending: boolean;
    paused?: AppPause;
  }[] {
    return this.#rows(
      `SELECT a.app, a.slug, c.digest, i.state FROM sf_app a
       LEFT JOIN sf_app_code c ON c.app = a.app LEFT JOIN sf_install i ON i.app = a.app
       ORDER BY a.app`,
    ).map((r) => {
      const state = r[3] === null ? null : (JSON.parse(String(r[3])) as InstallState);
      const pause = this.#pauseNow(String(r[0]), state?.current ?? null);
      return {
        app: String(r[0]),
        slug: String(r[1]),
        digest: r[2] === null ? null : String(r[2]),
        version: state?.current?.version ?? null,
        pending: (state?.pending ?? null) !== null,
        ...(pause?.active === true ? { paused: pause.pause } : {}),
      };
    });
  }

  /** The app at an address of the Organization (`<slug>-<org>.<domain>`). */
  appAt(slug: string): InstalledApp | null {
    const row = this.#rows(
      `SELECT a.app, a.slug, c.digest, i.state FROM sf_app a
       LEFT JOIN sf_app_code c ON c.app = a.app LEFT JOIN sf_install i ON i.app = a.app
       WHERE a.slug = ?`,
      slug,
    )[0];
    return row ? this.#installed(row) : null;
  }

  /**
   * The app that opens at `path` of the Organization's own address (`system.address`), if any:
   * the first by id when two ask for the same path.
   */
  appMountedAt(path: string): InstalledApp | null {
    const rows = this.#rows(
      `SELECT a.app, a.slug, c.digest, i.state FROM sf_app a
       JOIN sf_app_code c ON c.app = a.app JOIN sf_install i ON i.app = a.app
       ORDER BY a.app`,
    );
    for (const row of rows) {
      const installed = this.#installed(row);
      if (installed.paths.includes(path)) return installed;
    }
    return null;
  }

  /**
   * The app of the Organization's own address that serves `pathname`: one cleared for its first
   * segment (`/admin/members` for `/admin`), else the one at the root; and the path it is under.
   */
  appForPath(pathname: string): { installed: InstalledApp; base: string } | null {
    const segment = `/${pathname.split("/")[1] ?? ""}`;
    if (segment !== "/") {
      const under = this.appMountedAt(segment);
      if (under !== null) return { installed: under, base: segment };
    }
    const root = this.appMountedAt("/");
    return root === null ? null : { installed: root, base: "" };
  }

  /**
   * Everything the front door asks of this host to serve one request at the Organization's own
   * address, in one call: the default app, the app of the root, the app that serves `pathname`
   * and, when the browser holds its session cookie, who that is (`Cookie` header as sent).
   */
  routePath(
    pathname: string,
    cookieHeader: string | null,
  ): {
    chosen: string | null;
    root: { installed: InstalledApp; base: string } | null;
    found: { installed: InstalledApp; base: string } | null;
    resolved: Resolution | null;
  } {
    const chosen = pathname === "/" ? this.defaultApp() : null;
    const root = pathname === "/" ? this.appForPath("/") : null;
    const found = pathname === "/" ? root : this.appForPath(pathname);
    return { chosen, root, found, resolved: this.#resolveCookie(found, cookieHeader) };
  }

  /** The app at an address of the Organization, and who the browser's cookie is in it. */
  routeApp(
    slug: string,
    cookieHeader: string | null,
  ): { installed: InstalledApp | null; resolved: Resolution | null } {
    const installed = this.appAt(slug);
    return {
      installed,
      resolved: this.#resolveCookie(
        installed === null ? null : { installed, base: "" },
        cookieHeader,
      ),
    };
  }

  /** The app at an address of the Organization, and whose key this is in it. */
  routeMachine(
    slug: string,
    key: string,
  ): { installed: InstalledApp | null; machine: ResolvedMachine | null } {
    const installed = this.appAt(slug);
    return { installed, machine: installed && this.machineIn(key, installed.app) };
  }

  /** The machine a key names, with its levels in `app`; `null` for one that opens nothing. */
  machineIn(key: string, app: string): ResolvedMachine | null {
    const found = this.#app(app);
    const held = found && this.#machines().holder(key, app, nowSeconds());
    if (!found || !held) return null;
    // A level the live version no longer has gives nothing.
    const known = new Set(found.access.allLevels());
    const levels = held.levels.filter((level) => known.has(level));
    return { kind: "machine", id: held.id, session: held.key, name: held.name, levels };
  }

  #machines(): MachineStore {
    return new MachineStore(this.ctx.storage.sql);
  }

  /** The machines of the Organization, their apps named by address. */
  machines(): MachineView[] {
    const slugs = new Map(this.apps().map((a) => [a.app, a.slug]));
    return this.#machines()
      .list()
      .map((machine) => ({
        ...machine,
        access: Object.fromEntries(
          Object.entries(machine.access).map(([app, levels]) => [slugs.get(app) ?? app, levels]),
        ),
      }));
  }

  /** Makes a change to them, all of it or nothing; `key` is told here and never again. */
  async changeMachine(
    change: MachineChange,
    by: string,
  ): Promise<{ key: NewKey | null } | { refused: string }> {
    const known = (name: string, levels: string[]) => {
      const app = this.apps().find((a) => a.slug === name || a.app === name)?.app;
      const found = app === undefined ? null : this.#app(app);
      if (app === undefined || found === null) throw new MachineError(`There is no app ${name}.`);
      const all = found.access.allLevels();
      const unknown = levels.find((level) => !all.includes(level));
      if (unknown !== undefined)
        throw new MachineError(`${name} has no access level ${unknown}: it has ${all.join(", ")}.`);
      return app;
    };
    try {
      const trust = "trust" in change ? change.trust : undefined;
      const keys =
        trust && (await trustedKeys(this.outside(), trust.issuer, ownDomainsOf(this.env)));
      return this.ctx.storage.transactionSync(() => ({
        key: this.#machines().change(change, by, nowSeconds(), known, keys),
      }));
    } catch (error) {
      if (error instanceof MachineError) return { refused: error.message };
      throw error;
    }
  }

  /**
   * A key of one hour for the token of a service that a machine trusts; or why not, in a sentence
   * for whoever wrote the program. `home`: whom the token is made for, unless the trust says.
   */
  async machinePass(
    machine: string,
    token: string,
    home: string,
  ): Promise<{ key: string } | { refused: string; later?: true }> {
    const machines = this.#machines();
    const issuer = issuerOf(token);
    const trusts = issuer === null ? [] : machines.trusts(machine, issuer);
    const nobody = { refused: "No machine of this name trusts the service of this token." };
    if (trusts[0] === undefined) return nobody;
    const keys = await machineKeys(this.outside(), trusts[0].keys);
    if (keys === null)
      return { refused: "The service of this token does not give its keys now.", later: true };
    const taken = await trustedBy(token, trusts, home, keys, nowSeconds());
    if (typeof taken === "string")
      return { refused: `This token is not one the machine trusts: ${taken}.` };
    // Read again: the machine may have been stopped while the service answered.
    const trust = machines
      .trusts(machine, trusts[0].issuer)
      .find((t) => t.id === trusts[taken.at]?.id);
    const key = trust === undefined ? null : machines.pass(trust.id, taken.pinned, nowSeconds());
    return key === null ? nobody : { key };
  }

  #webhooksOut(): WebhookStore {
    const name = (id: string, slot: string) => `${id}.${slot}`;
    return new WebhookStore(this.ctx.storage.sql, {
      get: (id, slot) => this.secretValue(WEBHOOK_LABEL, name(id, slot), null),
      set: (id, slot, value) => this.setSecret(WEBHOOK_LABEL, "", name(id, slot), value, ""),
      forget: (id) => {
        for (const slot of ["now", "before"]) this.deleteSecret(WEBHOOK_LABEL, "", name(id, slot));
      },
    });
  }

  /** Where the events of the apps are sent, the apps named by address. */
  webhooksOut(): WebhookView[] {
    const slugs = new Map(this.apps().map((a) => [a.app, a.slug]));
    return this.#webhooksOut()
      .list()
      .map((webhook) => ({ ...webhook, app: slugs.get(webhook.app) ?? webhook.app }));
  }

  /** Makes a change to them; `made` holds a new secret, told here and never again. */
  async changeWebhook(
    change: WebhookChange,
    by: string,
  ): Promise<{ made: { id: string; secret: string } | null } | { refused: string }> {
    const find = (name: string) => {
      const app = this.apps().find((a) => a.slug === name || a.app === name)?.app;
      if (app === undefined) throw new WebhookError(`There is no app ${name}.`);
      return { app, leaving: this.installState(app)?.current?.leaving ?? [] };
    };
    try {
      const own = ownDomainsOf(this.env);
      return { made: await this.#webhooksOut().change(change, by, nowSeconds(), find, own) };
    } catch (error) {
      if (error instanceof WebhookError) return { refused: error.message };
      throw error;
    }
  }

  /** For the App Host of `app`: what `webhook.send` asks of its Organization. */
  webhooksFor(app: string, event: string): string[] {
    return this.#webhooksOut().listening(app, event);
  }
  webhookTarget(app: string, id: string, event: string): Promise<WebhookTarget | null> {
    return this.#webhooksOut().open(app, id, event, nowSeconds());
  }
  webhookTried(app: string, id: string, tried: WebhookTry): void {
    this.#webhooksOut().tried(app, id, tried);
  }

  #settings(): SettingStore {
    return new SettingStore(durableSql(this.ctx.storage));
  }

  /** The settings and flags of an app, by its address or its id; null: there is no such app. */
  settings(name: string): OpResult<"admin.settings.list"> | null {
    const app = this.apps().find((a) => a.slug === name || a.app === name)?.app;
    const declared = app === undefined ? undefined : this.installState(app)?.current?.settings;
    return app === undefined ? null : this.#settings().view(app, declared ?? NO_SETTINGS);
  }

  /** Makes a change to them; its host reads it at the next request. */
  async changeSetting(
    name: string,
    change: SettingChange,
    by: string,
  ): Promise<{ changed: boolean } | { refused: string }> {
    const app = this.apps().find((a) => a.slug === name || a.app === name)?.app;
    if (app === undefined) return { refused: `There is no app ${name}.` };
    let changed: boolean;
    try {
      changed = this.#settings().change(app, change, {
        declared: this.installState(app)?.current?.settings ?? NO_SETTINGS,
        known: (kind, id) =>
          kind === "team" ? this.teams().some((t) => t.id === id) : this.person(id) !== null,
        called: name,
        by,
        now: nowSeconds(),
      });
    } catch (error) {
      if (error instanceof SettingRefused) return { refused: error.message };
      throw error;
    }
    // A host that does not answer reads its directory again within seconds.
    await this.#appHost(this.#place().storage, app)
      .directoryChanged()
      .catch(() => undefined);
    return { changed };
  }

  #resolveCookie(
    found: { installed: InstalledApp; base: string } | null,
    cookieHeader: string | null,
  ): Resolution | null {
    if (found === null) return null;
    const token = cookieIn(cookieHeader, appCookie(found.base));
    return token === undefined ? null : this.resolve(token, found.installed.app);
  }

  /** The app at a domain of the Organization's own, as `routeApp`. */
  routeDomain(
    host: string,
    cookieHeader: string | null,
  ): { installed: InstalledApp | null; resolved: Resolution | null } {
    const [row] = this.#rows(
      "SELECT a.slug FROM sf_domain d JOIN sf_app a ON a.app = d.app WHERE d.host = ?",
      host,
    );
    return row === undefined
      ? { installed: null, resolved: null }
      : this.routeApp(String(row[0]), cookieHeader);
  }

  #domainOf(app: string): { domain?: string } {
    const [row] = this.#rows("SELECT host FROM sf_domain WHERE app = ? AND main = 1", app);
    return row === undefined ? {} : { domain: String(row[0]) };
  }

  /** The domains people are sent to from its sign-in address. */
  mainDomains(): string[] {
    return this.#rows("SELECT host FROM sf_domain WHERE main = 1 ORDER BY host").map((r) =>
      String(r[0]),
    );
  }

  /** Every domain its apps answer at from now on, each app told where people open it. */
  async setDomains(domains: ServedDomain[]): Promise<void> {
    const { sql } = this.ctx.storage;
    const apps = this.apps().map((a) => a.app);
    const before = new Map(apps.map((app) => [app, this.#domainOf(app).domain]));
    this.ctx.storage.transactionSync(() => {
      sql.exec("DELETE FROM sf_domain");
      for (const { host, app, main } of domains)
        sql.exec(
          "INSERT INTO sf_domain (host, app, main) VALUES (?, ?, ?)",
          host,
          app,
          main ? 1 : 0,
        );
    });
    for (const app of apps) {
      const { domain } = this.#domainOf(app);
      if (domain === before.get(app)) continue;
      await this.#appHost(this.#place().storage, app).setDomain(domain ?? null);
    }
  }

  /** Writes to an app's audit log what its owner did with a domain. */
  async noteDomain(app: string, op: string, host: string, by: string): Promise<void> {
    await this.#appHost(this.#place().storage, app)
      .note(op, host, by)
      .catch(() => {});
  }

  #installed(row: unknown[]): InstalledApp {
    const state = row[3] === null ? null : (JSON.parse(String(row[3])) as InstallState);
    const app = String(row[0]);
    const pause = this.#pauseNow(app, state?.current ?? null);
    const paused = pause?.active === true ? { paused: pause.pause } : {};
    return {
      app,
      slug: String(row[1]),
      digest: row[2] === null || expired(state) || pause?.active === true ? null : String(row[2]),
      paths: addressPaths(state),
      open: targetsOf(state, "public.expose"),
      guests: targetsOf(state, "guests.sign-in"),
      ...paused,
      ...this.#domainOf(app),
    };
  }

  // --- pauses (C9) ---

  #ownPause(app: string): OwnPause {
    const row = this.#rows("SELECT own FROM sf_app_pause WHERE app = ?", app)[0];
    return row === undefined ? {} : (JSON.parse(String(row[0])) as OwnPause);
  }

  /** Forgeron's orders against what is live of `app`. */
  #stops(app: string, live: Release | null) {
    const orders = this.revocations()?.orders ?? [];
    return orders.length === 0 ? [] : stopsOf(app, live, orders, this.#organization().root);
  }

  #pauseNow(app: string, live: Release | null) {
    return pauseOf(this.#stops(app, live), this.#ownPause(app), rfc3339(Date.now()));
  }

  /** Whether one of these bundles is what serves `app` here. */
  runsOneOf(app: string, digests: string[]): boolean {
    return digests.includes(this.installState(app)?.current?.digest ?? "");
  }

  /** Why a workflow may not go on with a version it started on; `null` when it may. */
  goneVersion(app: string, digest: string): string | null {
    const kept = this.installState(app)?.kept.find((release) => release.digest === digest);
    if (kept !== undefined)
      return staleRefusal(kept, this.#policy(), rfc3339(Date.now()))?.message ?? null;
    // Too old to be listed: only its own revocation is known.
    const entry = revocationOf({ digest, sealedBy: [] }, this.revocations()?.entries ?? []);
    return entry === null ? null : `This version was revoked: ${entry.reason}.`;
  }

  #pausing: Promise<unknown> = Promise.resolve();

  /**
   * Tells each app's host whether it is paused, when that changed since it was last told; the
   * alarm tries again the ones that did not answer. The front door does not wait for it.
   */
  #syncPauses(): Promise<void> {
    const run = this.#pausing.then(async () => {
      if (!this.configured()) return;
      let failed = false;
      for (const row of this.#rows(
        `SELECT i.app, i.state, p.told
         FROM (SELECT app, state FROM sf_install UNION ALL SELECT app, NULL FROM sf_removed) i
         LEFT JOIN sf_app_pause p ON p.app = i.app`,
      )) {
        const app = String(row[0]);
        const removed = row[1] === null ? this.#removed(app) : null;
        const live = row[1] === null ? null : (JSON.parse(String(row[1])) as InstallState).current;
        const now = this.#pauseNow(app, live);
        const told = row[2] == null ? null : (JSON.parse(String(row[2])) as ToldPause);
        const next: ToldPause | null =
          now === null
            ? removed && {
                since: removed.at,
                message: `${app} was removed.`,
                by: "organization",
                digest: null,
              }
            : {
                since: now.pause.since,
                message: pauseText(now.pause, live?.about?.name ?? app),
                by: now.pause.by,
                digest: live?.digest ?? null,
              };
        if (JSON.stringify(next) === JSON.stringify(told)) continue;
        // The mails of a version Forgeron stopped do not leave because another one took its
        // place: an owner looks at them first.
        const replaced = told?.by === "forgeron" && told.digest !== (live?.digest ?? null);
        try {
          await this.#appHost(this.#place().storage, app).pause(
            next === null ? null : { since: next.since, message: next.message },
            replaced ? "hold" : "send",
          );
        } catch (error) {
          failed = true;
          console.error(JSON.stringify({ pause: "not told", app, error: String(error) }));
          continue;
        }
        this.ctx.storage.sql.exec(
          `INSERT INTO sf_app_pause (app, own, told) VALUES (?, '{}', ?)
           ON CONFLICT (app) DO UPDATE SET told = excluded.told`,
          app,
          next === null ? null : JSON.stringify(next),
        );
      }
      if (failed) await this.#ringBy(Date.now() + PAUSE_RETRY_MS);
    });
    this.#pausing = run.catch(() => undefined);
    return run;
  }

  /** Rings at `time` or before, for a pause or a push, and keeps the time of the backup it moves. */
  async #ringBy(time: number): Promise<void> {
    const { storage } = this.ctx;
    const at = await storage.getAlarm();
    if (at !== null && at <= time) return;
    // It may have been moved already: the alarm it finds is not the backup's then.
    if ((await storage.get(BACKUP_DUE)) === undefined) await storage.put(BACKUP_DUE, at);
    await storage.setAlarm(time);
  }

  /** The pause of an app; `null` when there is no such app. */
  async appPause(app: string): Promise<PauseView | null> {
    const state = this.installState(app);
    if (state === null) return null;
    const now = this.#pauseNow(app, state.current);
    const { heldMails } = await this.#appHost(this.#place().storage, app).pauseFacts();
    return {
      paused: now?.active === true ? now.pause : null,
      resumedUntil: now?.active === false ? now.pause.since : null,
      heldMails,
    };
  }

  /**
   * An owner pauses an app of theirs, or lets it run again. In spite of a stop order of Forgeron
   * it runs {@link RESUME_HOURS} hours, to move off the version, and never for malware.
   */
  async setAppPause(
    app: string,
    given: { paused: boolean; message: string | null },
    by: string,
  ): Promise<PauseView | null | { refused: string }> {
    const live = this.installState(app)?.current ?? null;
    if (live === null) return null;
    if (neverPaused(app)) return { refused: `${app} is never paused.` };
    const own = this.#ownPause(app);
    const at = rfc3339(Date.now());
    const stops = this.#stops(app, live);
    if (given.paused) own.paused = { message: given.message, at };
    else {
      const harmful = stops.find((o) => o.reason === "malware");
      if (harmful !== undefined)
        return {
          refused: `Forgeron stopped ${live.version} because it does harm: go to another version${
            harmful.safeVersion === undefined ? "" : `, such as ${harmful.safeVersion}`
          }.`,
        };
      if (stops.length > 0 && given.message === null)
        return {
          refused: "Say why it must run in spite of Forgeron's order: its history keeps it.",
        };
      const until = rfc3339(Date.now() + RESUME_HOURS * 3_600_000);
      delete own.paused;
      own.resumed = Object.fromEntries(stops.map((o) => [o.id, until]));
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO sf_app_pause (app, own) VALUES (?, ?)
       ON CONFLICT (app) DO UPDATE SET own = excluded.own`,
      app,
      JSON.stringify(own),
    );
    const { version, digest } = live;
    this.#history(app, [
      {
        at,
        action: given.paused ? "paused" : "resumed",
        version,
        digest,
        by,
        reason: given.message,
        ...(given.paused || stops.length === 0 ? {} : { until: own.resumed?.[stops[0]!.id] }),
      },
    ]);
    await this.#syncPauses();
    return this.appPause(app);
  }

  /** The mails held since a pause leave, or are dropped; `null` when there is no such app. */
  async settleHeldMails(app: string, how: "send" | "drop"): Promise<PauseView | null> {
    if (this.installState(app) === null) return null;
    await this.#appHost(this.#place().storage, app).settleHeldMails(how);
    return this.appPause(app);
  }

  // --- removing an app ---

  #removed(app: string): RemovedApp | null {
    return this.removedApps().find((r) => r.app === app) ?? null;
  }

  /** The apps that were removed and can still be put back, the first to go first. */
  removedApps(): RemovedApp[] {
    return this.#rows("SELECT app, slug, at, until FROM sf_removed ORDER BY until, app").map(
      ([app, slug, at, until]) => ({
        app: String(app),
        slug: String(slug),
        at: rfc3339(Number(at)),
        until: rfc3339(Number(until)),
      }),
    );
  }

  /** What removing an app takes away; `null` when there is no such app. */
  async removalPlan(app: string): Promise<RemovalPlan | null> {
    const removed = this.#removed(app);
    if (removed === null && this.#addressOf(app) === undefined) return null;
    const sizes = await this.#appHost(this.#place().storage, app)
      .sizes()
      .catch(() => null);
    return {
      app,
      database: sizes === null ? null : sizes.database + sizes.host,
      files: sizes?.files ?? null,
      usedBy: this.#consumers(app)
        .filter((c) => Object.values(c.consumes).some((bridge) => bridge.app === app))
        .map((c) => c.app),
      removed,
    };
  }

  /**
   * Takes an app off the Organization: its address closes, nothing of it runs, and no list of
   * apps, launcher or new backup has it. Its data waits `days` for {@link putBackApp}, then goes
   * for good; `0` erases it now. Said again, it changes how long the data waits. An app that others call through a bridge needs `force`.
   */
  removeApp(
    app: string,
    given: { days: number; force: boolean },
    by: string,
  ): Promise<RemovalPlan | null | { refused: string }> {
    return this.#alone(async () => {
      const plan = await this.removalPlan(app);
      if (plan === null) return null;
      if (neverPaused(app)) return { refused: `${app} is part of every Organization: it stays.` };
      const held = given.days === 0 ? await this.#holdsApp(app) : null;
      if (held !== null) return { refused: held };
      if (plan.removed === null) {
        if (plan.usedBy.length > 0 && !given.force)
          return { refused: `${plan.usedBy.join(", ")} would stop working without ${app}.` };
        await this.#takeOff(app, given.days, by);
      } else
        this.ctx.storage.sql.exec(
          "UPDATE sf_removed SET until = at + ? WHERE app = ?",
          given.days * DAY_MS,
          app,
        );
      if (given.days === 0) await this.#eraseApp(app, by);
      return { ...plan, removed: this.#removed(app) };
    });
  }

  async #takeOff(app: string, days: number, by: string): Promise<void> {
    const now = Date.now();
    const at = rfc3339(now);
    const live = this.installState(app)?.current ?? null;
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "INSERT INTO sf_removed (app, slug, at, until, rows) VALUES (?, ?, ?, ?, ?)",
        app,
        this.#addressOf(app),
        now,
        now + days * DAY_MS,
        JSON.stringify(dumpRows(this.ctx.storage, APP_TABLES, "app", app)),
      );
      for (const table of APP_TABLES)
        this.ctx.storage.sql.exec(`DELETE FROM ${table} WHERE app = ?`, app);
      for (const table of ["app_session", "handshake_code"])
        this.ctx.storage.sql.exec(`DELETE FROM ${table} WHERE app = ?`, app);
      this.#history(app, [
        { at, action: "removed", version: live?.version ?? "", digest: live?.digest ?? null, by },
      ]);
    });
    // Its host stops now, or in a minute should it not answer.
    await this.#syncPauses();
  }

  /** Puts a removed app back as it was, with its data; `null` when it is not one. */
  putBackApp(app: string, by: string): Promise<RemovalPlan | null | { refused: string }> {
    return this.#alone(async () => {
      const row = this.#rows("SELECT rows FROM sf_removed WHERE app = ?", app)[0];
      if (row === undefined) return null;
      // A restore may have brought back an app that had this address before.
      const holder = this.#rows(
        "SELECT a.app FROM sf_app a JOIN sf_removed r ON r.slug = a.slug WHERE r.app = ?",
        app,
      )[0];
      if (holder !== undefined)
        return { refused: `${String(holder[0])} has its address: remove that one first.` };
      this.ctx.storage.transactionSync(() => {
        insertRows(this.ctx.storage, JSON.parse(String(row[0])) as TableDump["rows"]);
        this.ctx.storage.sql.exec("DELETE FROM sf_removed WHERE app = ?", app);
        const live = this.installState(app)?.current ?? null;
        this.#history(app, [
          {
            at: rfc3339(Date.now()),
            action: "put-back",
            version: live?.version ?? "",
            digest: live?.digest ?? null,
            by,
          },
        ]);
      });
      await this.#syncPauses();
      return this.removalPlan(app);
    });
  }

  /** Erases a removed app for good. What a backup still holds of it never comes back. */
  async #eraseApp(app: string, by: string | null): Promise<void> {
    const at = Date.now();
    await this.#erasures()?.add({ kind: "app", app, at });
    await this.#appHost(this.#place().storage, app).destroy();
    this.ctx.storage.transactionSync(() => {
      for (const table of ["sf_removed", ...APP_LEFTOVERS])
        this.ctx.storage.sql.exec(`DELETE FROM ${table} WHERE app = ?`, app);
      this.#webhooksOut().forgetApp(app);
      this.#history(app, [{ at: rfc3339(at), action: "erased", version: "", by }]);
    });
  }

  /** Each night: the removed apps whose time is over go. One that fails waits for the next. */
  #eraseRemoved(): Promise<void> {
    return this.#alone(async () => {
      for (const { app, until } of this.removedApps())
        if (Date.parse(until) <= Date.now())
          // What is held waits, for as long as it is.
          await this.#holdsApp(app)
            .then((held) => (held === null ? this.#eraseApp(app, null) : undefined))
            .catch((error: unknown) =>
              console.error(JSON.stringify({ erase: app, error: String(error) })),
            );
    });
  }

  #heldPeople(): PersonHold[] {
    return this.#rows("SELECT person, why, at, by FROM sf_hold ORDER BY at, person").map(
      ([person, why, at, by]) => ({
        person: String(person),
        why: String(why),
        at: String(at),
        by: String(by),
      }),
    );
  }

  /** Why the data of an app cannot be erased now; `null` when nothing of it is held. */
  async #holdsApp(app: string): Promise<string | null> {
    if (this.#heldPeople().length > 0) return `${app} may hold data of a person who is held.`;
    const rows = await this.#appHost(this.#place().storage, app).holds();
    return rows.length > 0 ? `${rows.length} of its rows are held.` : null;
  }

  /** What an admin holds here: people, and rows of the apps, those removed included. */
  async holds(): Promise<Holds> {
    if (!this.configured()) return { people: [], rows: [] };
    const { storage } = this.#place();
    const rows = await Promise.all(
      this.#appsWithData().map(async (app) =>
        (await this.#appHost(storage, app).holds()).map((row) => ({ app, ...row })),
      ),
    );
    const people = this.#heldPeople().map((held) => ({
      ...held,
      email: this.person(held.person)?.email ?? null,
    }));
    return { people, rows: rows.flat() };
  }

  #appsWithData(): string[] {
    return [...this.#hostedApps(), ...this.removedApps().map((r) => r.app)];
  }

  /**
   * Holds a person, or a row of an app: nothing erases them until `why` is null, which ends the
   * hold. `null` when there is no such person, app or row.
   */
  async setHold(
    what: { person: string } | { app: string; table: string; row: string },
    why: string | null,
    by: string,
  ): Promise<Holds | null> {
    const { storage } = this.#place();
    const at = rfc3339(Date.now());
    if ("person" in what) {
      const id = this.#whoIs(what.person);
      if (id === null) return null;
      if (why === null) this.ctx.storage.sql.exec("DELETE FROM sf_hold WHERE person = ?", id);
      else
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO sf_hold (person, why, at, by) VALUES (?, ?, ?, ?)",
          id,
          why,
          at,
          by,
        );
      const people = this.#heldPeople();
      for (const app of this.#appsWithData()) await this.#appHost(storage, app).holdPeople(people);
      return this.holds();
    }
    const app = this.#appsWithData().find((a) => a === what.app || this.#addressOf(a) === what.app);
    if (app === undefined) return null;
    const { table, row } = what;
    const host = this.#appHost(storage, app);
    const done =
      why === null
        ? await host.releaseRow(table, row)
        : await host.holdRow({ table, row, why, at, by });
    if (!done) return null;
    this.#history(app, [
      { at, action: why === null ? "hold-ended" : "hold", version: "", table, row, by },
    ]);
    return this.holds();
  }

  #agreementsOf(app: string): Record<string, NonNullable<AgreementView["agreement"]>> {
    const rows = this.#rows("SELECT domain, agreement FROM sf_agreement WHERE app = ?", app);
    return Object.fromEntries(
      rows.map(([domain, given]) => [String(domain), JSON.parse(String(given))]),
    );
  }

  /** What the live versions of the apps ask for of their Enclave fields, and what was agreed. */
  agreements(): AgreementView[] {
    return this.#hostedApps().flatMap((app) => {
      const given = this.#agreementsOf(app);
      const asked = this.installState(app)?.current?.enclave ?? [];
      return asked.map((one) => ({ ...one, app, agreement: given[one.domain] ?? null }));
    });
  }

  /** What an app, by its name or its address, asks for in a data domain. */
  agreementAsked(name: string, domain: string): AgreementView | null {
    const of = (one: AgreementView) => one.app === name || this.#addressOf(one.app) === name;
    return this.agreements().find((one) => of(one) && one.domain === domain) ?? null;
  }

  /**
   * Agrees to what the live version of an app asks for in a data domain, or no more when `terms` is
   * null. A field that a later version adds waits for another agreement, one added since the owner
   * read them (`signed`) too. `null`: it asks nothing there. The history keeps what was signed.
   */
  async setAgreement(
    name: string,
    domain: string,
    terms: { days: number | null; perDay: number | null } | null,
    by: string,
    signed?: { mode: "read" | "write"; fields: string[]; proof: AgreementProof },
  ): Promise<AgreementView[] | null> {
    const asked = this.agreementAsked(name, domain);
    if (asked === null) return null;
    const { app } = asked;
    const { mode, fields } = signed ?? asked;
    const now = Date.now();
    const at = rfc3339(now);
    const { sql } = this.ctx.storage;
    if (terms === null)
      sql.exec("DELETE FROM sf_agreement WHERE app = ? AND domain = ?", app, domain);
    else {
      const { days, perDay } = terms;
      const agreement = {
        ...{ mode, fields, by, at },
        ...(days === null ? {} : { until: rfc3339(now + days * DAY_MS) }),
        ...(perDay === null ? {} : { per_day: perDay }),
      };
      sql.exec(
        "INSERT OR REPLACE INTO sf_agreement (app, domain, agreement) VALUES (?, ?, ?)",
        ...[app, domain, JSON.stringify(agreement)],
      );
    }
    this.#history(app, [
      {
        ...{
          at,
          action: terms === null ? "agreement-ended" : "agreement",
          version: "",
          domain,
          by,
        },
        ...(signed === undefined ? {} : { proof: signed.proof }),
      },
    ]);
    // An end counts at once: it is not said before the app's host knows it.
    await this.#appHost(this.#place().storage, app).directoryChanged();
    return this.agreements();
  }

  /** How many days the audit log of the apps is kept; `null`: without end. */
  auditDays(): number | null {
    return this.#organization().auditDays ?? null;
  }

  /**
   * Sets it. `gone` events are older than that: they go the next night, and nothing is set when
   * there are some and the owner is not `sure`.
   */
  async setAuditDays(
    days: number | null,
    sure: boolean,
  ): Promise<{ days: number | null; gone: number }> {
    const gone = days === null ? 0 : await this.#cutAudits(days, true);
    if (gone === 0 || sure) this.#configure({ auditDays: days ?? undefined });
    return { days: this.auditDays(), gone };
  }

  /** Takes from the audit log of every app what is older than `days`, or counts it. */
  async #cutAudits(days: number, count: boolean): Promise<number> {
    const { storage } = this.#place();
    const cut = this.#appsWithData().map((app) =>
      this.#appHost(storage, app).cutAudit(days, count),
    );
    return (await Promise.all(cut)).reduce((all, one) => all + one, 0);
  }

  /** Each night. While something is held, the log that may tell of it stays whole. */
  async #cutOldAudits(): Promise<void> {
    const days = this.auditDays();
    if (days === null) return;
    const { people, rows } = await this.holds();
    if (people.length + rows.length === 0) await this.#cutAudits(days, false);
  }

  /** The id of a person, by it or by their address; `null` when unknown. */
  #whoIs(person: string): string | null {
    const row = this.#rows(
      "SELECT id FROM person WHERE id = ? OR email = ?",
      person,
      normalizeEmail(person),
    )[0];
    return row === undefined ? null : String(row[0]);
  }

  /** What each app answers about a person, and those that could not. A removed one is not asked. */
  async #askApps(person: string, ask: PersonAsk["ask"]) {
    const { storage } = this.#place();
    const removed: AppUnable[] = this.removedApps().map(({ app }) => ({
      app,
      why: "it is removed, and its data waits: put it back or erase it",
    }));
    const asked = async (app: string): Promise<PersonAskReply> => {
      try {
        // The copy of a row is any JSON: too deep for the types of a call between objects.
        const host = this.#appHost(storage, app) as unknown as {
          askPerson(person: string, ask: PersonAsk["ask"]): Promise<PersonAskReply>;
        };
        return await host.askPerson(person, ask);
      } catch (error) {
        return { state: "failed", error: String(error) };
      }
    };
    const answers = await Promise.all(
      this.#hostedApps().map(async (app) => ({ app, reply: await asked(app) })),
    );
    return { answers, removed };
  }

  /** The copy of all that is held of a person, by id or address; `null` when unknown. */
  async exportPerson(who: string): Promise<PersonExport | null> {
    const person = this.#whoIs(who);
    if (person === null) return null;
    const { answers, removed } = await this.#askApps(person, "export");
    const copy: PersonExport = {
      person: memberCopy(this.ctx.storage, person),
      apps: {},
      unable: removed,
    };
    for (const { app, reply } of answers)
      if (reply.state === "copy") copy.apps[app] = { about: reply.about, mentions: reply.mentions };
      else copy.unable.push({ app, why: reply.state === "failed" ? reply.error : "" });
    return copy;
  }

  /**
   * Erases a person for good, by id or address: in each app, then in the Organization. They are
   * shut out first. While an app was unable to, the Organization keeps who they are, so that it can
   * be asked again; `force` goes on without it. `plan`: says what that would do, and does nothing.
   */
  erasePerson(
    who: string,
    { plan = false, force = false }: { plan?: boolean; force?: boolean } = {},
  ): Promise<PersonErasure | null | { refused: string }> {
    const work = async (): Promise<PersonErasure | null | { refused: string }> => {
      const id = this.#whoIs(who);
      const person = id === null ? null : this.person(id);
      if (id === null || person === null) return null;
      const admins = this.people().filter((p) => !p.disabled && p.teams.includes(ADMIN_TEAM));
      if (admins.length === 1 && admins[0]?.id === id)
        return { refused: `${person.email} is the only admin: name another one first.` };
      const held = this.#heldPeople().find((h) => h.person === id);
      if (held !== undefined)
        return { refused: `${person.email} is held (${held.why}): end that hold first.` };
      if (!plan) this.setActive(id, false);
      const at = Date.now();
      const { answers, removed } = await this.#askApps(id, plan ? "plan" : "erase");
      const done: PersonErasure = {
        person: { id, email: person.email, name: person.name },
        apps: {},
        unable: removed,
        erased: false,
      };
      for (const { app, reply } of answers)
        if (reply.state === "report")
          done.apps[app] = { deleted: reply.deleted, replaced: reply.replaced, kept: reply.kept };
        else done.unable.push({ app, why: reply.state === "failed" ? reply.error : "" });
      if (plan || (done.unable.length > 0 && !force)) return done;
      await this.#erasures()?.add({ kind: "person", person: id, at });
      this.ctx.storage.transactionSync(() => forgetMember(this.ctx.storage, id));
      return { ...done, erased: true };
    };
    return plan ? work() : this.#alone(work);
  }

  /** What was erased while a backup may hold it; `null` where nothing is backed up. */
  #erasures(): ErasureRegister | null {
    if (this.backupStore() === null || this.env.SF_BACKUP_KEY === undefined) return null;
    const { store, secret, org } = this.#backups();
    return new ErasureRegister(store, secret, org);
  }

  /**
   * What the shared bar and the hub read for `person` (P2-15), without addresses: who they are,
   * and the apps where they hold at least one level, the hub aside (the bar links it apart).
   */
  launcherOf(person: string): Launcher {
    const rows = this.#rows(
      `SELECT a.app, a.slug, c.digest, i.state FROM sf_app a
       LEFT JOIN sf_app_code c ON c.app = a.app LEFT JOIN sf_install i ON i.app = a.app
       ORDER BY a.app`,
    );
    const subjects = subjectsOf(this.#teams(person), person);
    let hub: InstalledApp | null = null;
    const apps: Launcher["apps"] = [];
    for (const row of rows) {
      const installed = this.#installed(row);
      if (installed.slug === "hub" || installed.paths.includes("/")) {
        hub = installed;
        continue;
      }
      if (installed.digest === null) continue;
      const found = this.#app(installed.app);
      if (!found || found.access.levelsOf(subjects, found.grants).length === 0) continue;
      const state = row[3] === null ? null : (JSON.parse(String(row[3])) as InstallState);
      const about = state?.current?.about;
      apps.push({
        ...installed,
        name: about?.name || installed.slug,
        summary: about?.summary ?? null,
        icon: about?.icon ?? null,
        // An install kept from an older version may not list its resources.
        works: state?.current?.resources?.some((r) => r.kind === "job") ?? true,
      });
    }
    apps.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    const row = this.person(person);
    const names = new Map(this.teams().map((t) => [t.id, t.name]));
    return {
      person: {
        id: person,
        name: row?.name ?? null,
        email: row?.email ?? null,
        teams: (row?.teams ?? []).map((id) => ({ id, name: names.get(id) ?? id })),
      },
      hub,
      apps,
    };
  }

  /** When each person last used a session (seconds), those who ever signed in. */
  lastSeen(): Map<string, number> {
    return new Map(
      this.#rows("SELECT person, MAX(touched) FROM org_session GROUP BY person").map((r) => [
        String(r[0]),
        Number(r[1]),
      ]),
    );
  }

  /** How many passkeys each person made here, those with one. */
  passkeyCounts(): Map<string, number> {
    return new Map(
      this.#rows("SELECT person, COUNT(*) FROM sf_passkey GROUP BY person").map((r) => [
        String(r[0]),
        Number(r[1]),
      ]),
    );
  }

  /** The open sessions of `person`, newest first, with the names of the apps each opened. */
  sessionsOf(person: string): OpenSession[] {
    const now = nowSeconds();
    const names = new Map<string, string>();
    for (const r of this.#rows(
      "SELECT a.app, a.slug, i.state FROM sf_app a LEFT JOIN sf_install i ON i.app = a.app",
    )) {
      const state = r[2] === null ? null : (JSON.parse(String(r[2])) as InstallState);
      names.set(String(r[0]), state?.current?.about?.name || String(r[1]));
    }
    return this.#rows(
      `SELECT id, method, created, touched, expires FROM org_session
       WHERE person = ? AND revoked = 0 AND expires > ? ORDER BY created DESC`,
      person,
      now,
    ).map((r) => ({
      id: String(r[0]),
      method: String(r[1]),
      created: Number(r[2]),
      lastUsed: Number(r[3]),
      expires: Number(r[4]),
      apps: this.#rows(
        "SELECT DISTINCT app FROM app_session WHERE org_session = ? AND expires > ? ORDER BY app",
        r[0],
        now,
      ).map((a) => names.get(String(a[0])) ?? String(a[0])),
    }));
  }

  /**
   * Ends sessions of `person` from their account: one by id, or every other one (`others`).
   * Never the session in use, which the bar's sign-out ends. Gives whether one was ended.
   */
  endOwnSessions(person: string, current: string, which: { session: string } | "others"): boolean {
    const mine = this.sessionsOf(person).map((s) => s.id);
    const ending =
      which === "others"
        ? mine.filter((id) => id !== current)
        : mine.filter((id) => id === which.session && id !== current);
    for (const session of ending) this.endSession({ session });
    return which === "others" || ending.length > 0;
  }

  /**
   * What a subject is given in an app, for good or `until` a time (seconds); `null` takes it
   * away. The time is kept beside the grant: past it, the grant gives nothing.
   */
  setGrant(app: string, subject: string, grant: Grant | null, until?: number): void {
    if (parseSubject(subject) === null) throw new Error(`\`${subject}\` is not a subject.`);
    if (grant === null)
      this.ctx.storage.sql.exec(
        "DELETE FROM app_access WHERE app = ? AND subject = ?",
        app,
        subject,
      );
    else
      this.ctx.storage.sql.exec(
        `INSERT INTO app_access (app, subject, grant_json) VALUES (?, ?, ?)
         ON CONFLICT (app, subject) DO UPDATE SET grant_json = excluded.grant_json`,
        app,
        subject,
        JSON.stringify(until === undefined ? grant : { ...grant, until }),
      );
  }

  #app(
    app: string,
  ): { access: AppAccess; grants: Grants; until: Partial<Record<Subject, number>> } | null {
    const row = this.#rows("SELECT access FROM sf_app WHERE app = ?", app)[0];
    if (!row) return null;
    const grants: Grants = {};
    const until: Partial<Record<Subject, number>> = {};
    const now = nowSeconds();
    for (const [subject, kept] of this.#rows(
      "SELECT subject, grant_json FROM app_access WHERE app = ?",
      app,
    )) {
      const { until: end, ...grant } = JSON.parse(String(kept)) as Grant & { until?: number };
      if (end !== undefined && end <= now) continue;
      grants[String(subject) as Subject] = grant;
      if (end !== undefined) until[String(subject) as Subject] = end;
    }
    return { access: AppAccess.fromManifest(JSON.parse(String(row[0]))), grants, until };
  }

  /** What an app declares to grant from (its manifest's `access`) and who has what. */
  appAccess(
    app: string,
  ): { access: unknown; grants: Grants; until: Partial<Record<Subject, number>> } | null {
    const row = this.#rows("SELECT access FROM sf_app WHERE app = ?", app)[0];
    const found = this.#app(app);
    return row && found
      ? { access: JSON.parse(String(row[0])), grants: found.grants, until: found.until }
      : null;
  }

  /** Whether a person may use what requires `level` in an app, and why. */
  decide(person: string, app: string, level: string): Decision {
    const found = this.#app(app);
    if (!found) return { decision: "deny", missing: level };
    return found.access.decide(subjectsOf(this.#teams(person), person), found.grants, level);
  }

  // --- sessions ---

  /**
   * Starts a session for a person the sign-in has proven. The token goes to the browser once;
   * only its sha256 is kept.
   */
  startSession(person: string, method: Method): { session: string; token: string } {
    const { session, token } = this.#open(person, method);
    return { session, token };
  }

  #open(
    person: string,
    method: Method,
    authenticated?: number,
  ): { session: string; token: string; expires: number } {
    const row = this.#rows("SELECT disabled FROM person WHERE id = ?", person)[0];
    if (!row || Number(row[0]) === 1)
      throw new Error(`unknown_person: no active person \`${person}\`.`);
    const now = nowSeconds();
    const s = startSession(DEFAULT_SESSION_POLICY, method, now);
    // A proof made elsewhere (Sign in with Forgeron) keeps its own time, never a later one.
    if (authenticated !== undefined) s.assurance.at = Math.min(authenticated, now);
    const session = this.#id("ses_");
    const token = randomToken();
    this.ctx.storage.sql.exec(
      `INSERT INTO org_session (id, token_sha256, person, method, authenticated_at, created,
         touched, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      session,
      sha256(token),
      person,
      s.assurance.method,
      s.assurance.at,
      s.created,
      s.touched,
      s.expires,
    );
    return { session, token, expires: s.expires };
  }

  /**
   * Sessions for the post-deploy smoke test (scripts/smoke-cloud.ts): a fixed test person in the admin
   * team, one fresh Organization session, and one app session per installed app asked for.
   * Only a test Organization reaches this (`smokeci*`, checked by the Control object).
   */
  smokeSessions(apps: string[]): { tokens: Record<string, string> } {
    const email = "smoke@forgeron.sh";
    const person = this.#personByEmail(email)?.id ?? this.addPerson({ name: "Smoke test", email });
    this.addToTeam(person, ADMIN_TEAM);
    const { session } = this.#open(person, "email_code");
    const org = this.#orgSession("id", session);
    if (typeof org === "string") throw new Error(`smoke_session: ${org}`);
    const tokens: Record<string, string> = {};
    for (const app of apps) {
      if (!this.#app(app)) continue;
      const token = randomToken();
      this.ctx.storage.sql.exec(
        "INSERT INTO app_session (token_sha256, org_session, app, expires) VALUES (?, ?, ?, ?)",
        sha256(token),
        org.id,
        app,
        appSessionExpiry(org.s, DEFAULT_SESSION_POLICY),
      );
      tokens[app] = token;
    }
    return { tokens };
  }

  /** Signs out (by token) or ends a session (by id, an admin): its app sessions go with it. */
  endSession(by: { token: string } | { session: string }): void {
    const id =
      "token" in by
        ? this.#rows("SELECT id FROM org_session WHERE token_sha256 = ?", sha256(by.token))[0]?.[0]
        : by.session;
    if (id === undefined) return;
    this.ctx.storage.sql.exec("UPDATE org_session SET revoked = 1 WHERE id = ?", id);
    this.ctx.storage.sql.exec("DELETE FROM app_session WHERE org_session = ?", id);
    this.#pushes.signedOut(String(id));
  }

  /** Ends every session of a person: removed, disabled, or "sign out everywhere". */
  endSessionsOf(person: string): void {
    this.ctx.storage.sql.exec(
      `DELETE FROM app_session WHERE org_session IN
         (SELECT id FROM org_session WHERE person = ?)`,
      person,
    );
    this.ctx.storage.sql.exec("UPDATE org_session SET revoked = 1 WHERE person = ?", person);
    this.ctx.storage.sql.exec("DELETE FROM device WHERE person = ?", person);
  }

  /** The Organization session of a token, checked and touched; or why it does not hold. */
  #orgSession(
    where: "token_sha256" | "id",
    value: string,
  ): { id: string; person: string; s: OrgSession } | Refusal {
    const row = this.#rows(
      `SELECT s.id, s.person, s.created, s.method, s.authenticated_at, s.touched, s.expires,
         s.revoked, p.disabled FROM org_session s JOIN person p ON p.id = s.person
       WHERE s.${where} = ?`,
      value,
    )[0];
    if (!row) return "unknown_session";
    const [id, person, created, method, assuredAt, touched, expires, revoked, disabled] = row;
    const session: OrgSession = {
      created: Number(created),
      assurance: { method: method as Method, at: Number(assuredAt) },
      touched: Number(touched),
      expires: Number(expires),
      revoked: Number(revoked) === 1,
    };
    const now = nowSeconds();
    const refusal = checkSession(session, DEFAULT_SESSION_POLICY, Number(disabled) === 0, now);
    if (refusal !== null) return refusal;
    const moved = touchSession(session, DEFAULT_SESSION_POLICY, now);
    if (moved !== null) {
      this.ctx.storage.sql.exec(
        "UPDATE org_session SET touched = ?, expires = ? WHERE id = ?",
        now,
        moved,
        id,
      );
      session.touched = now;
      session.expires = moved;
    }
    return { id: String(id), person: String(person), s: session };
  }

  /**
   * The handshake (C10), on the sign-in address: the Organization session of the person gives a
   * code for one app, used once within 30 seconds by that app's address.
   */
  handoff(
    orgToken: string,
    app: string,
  ): { ok: true; code: string } | { ok: false; reason: Refusal } {
    const org = this.#orgSession("token_sha256", sha256(orgToken));
    if (typeof org === "string") return { ok: false, reason: org };
    if (!this.#app(app)) return { ok: false, reason: "app_not_installed" };
    const code = randomToken();
    const now = nowSeconds();
    this.ctx.storage.sql.exec("DELETE FROM handshake_code WHERE expires <= ?", now);
    this.ctx.storage.sql.exec(
      "INSERT INTO handshake_code (code_sha256, org_session, app, expires) VALUES (?, ?, ?, ?)",
      sha256(code),
      org.id,
      app,
      now + HANDOFF_SECONDS,
    );
    return { ok: true, code };
  }

  /**
   * The app's address trades a handshake code for an app session: its token goes in the app's
   * own cookie, and it ends with the Organization session it comes from, never later.
   */
  exchange(
    code: string,
    app: string,
  ): { ok: true; token: string; expires: number } | { ok: false; reason: Refusal } {
    const hash = sha256(code);
    const row = this.#rows(
      "SELECT org_session, app, expires, used FROM handshake_code WHERE code_sha256 = ?",
      hash,
    )[0];
    if (!row || Number(row[3]) !== 0 || String(row[1]) !== app || Number(row[2]) <= nowSeconds())
      return { ok: false, reason: "unknown_session" };
    this.ctx.storage.sql.exec("UPDATE handshake_code SET used = 1 WHERE code_sha256 = ?", hash);
    const org = this.#orgSession("id", String(row[0]));
    if (typeof org === "string") return { ok: false, reason: org };
    const token = randomToken();
    const expires = appSessionExpiry(org.s, DEFAULT_SESSION_POLICY);
    this.ctx.storage.sql.exec(
      "INSERT INTO app_session (token_sha256, org_session, app, expires) VALUES (?, ?, ?, ?)",
      sha256(token),
      org.id,
      app,
      expires,
    );
    return { ok: true, token, expires };
  }

  /**
   * Who an app session token is, in its app: its Organization session must still let the person
   * in (signed out, ended by an admin, or the person disabled ends every app session at once).
   * The session the app sees is the Organization session's id, as sf-members gives it.
   */
  resolve(appToken: string, app: string): Resolution {
    const row = this.#rows(
      "SELECT org_session, app, expires FROM app_session WHERE token_sha256 = ?",
      sha256(appToken),
    )[0];
    if (!row || String(row[1]) !== app || Number(row[2]) <= nowSeconds())
      return { ok: false, reason: "unknown_session" };
    const org = this.#orgSession("id", String(row[0]));
    if (typeof org === "string") return { ok: false, reason: org };
    const found = this.#app(app);
    if (!found) return { ok: false, reason: "app_not_installed" };
    return {
      ok: true,
      person: {
        kind: "user",
        id: org.person,
        session: org.id,
        levels: found.access.levelsOf(
          subjectsOf(this.#teams(org.person), org.person),
          found.grants,
        ),
        assurance: org.s.assurance,
        about: this.#about(org.person),
      },
    };
  }

  #about(person: string): PersonAbout {
    const row = this.person(person);
    return {
      name: row?.name ?? person,
      teams: row?.teams ?? [],
      locale: row?.locale ?? null,
      timeZone: row?.timeZone ?? null,
    };
  }

  // --- the MCP address (oauth.ts): sign-in, clients, grants ---

  #oauthStore?: OAuthStore;

  #oauth(): OAuthStore {
    this.#oauthStore ??= new OAuthStore(
      this.ctx.storage.sql,
      (person) =>
        Number(this.#rows("SELECT disabled FROM person WHERE id = ?", person)[0]?.[0] ?? 1) === 0,
    );
    return this.#oauthStore;
  }

  /** The person of an Organization session token, with how they proved it; `null` if it does not hold. */
  orgSessionOf(
    orgToken: string,
  ): { person: string; name: string; session: string; assurance: Assurance } | null {
    const org = this.#orgSession("token_sha256", sha256(orgToken));
    if (typeof org === "string") return null;
    const row = this.#rows("SELECT name FROM person WHERE id = ?", org.person)[0];
    return {
      person: org.person,
      name: String(row?.[0] ?? ""),
      session: org.id,
      assurance: org.s.assurance,
    };
  }

  oauthRegister(metadata: unknown): Result<OAuthClient> {
    return this.#oauth().register(metadata);
  }

  oauthClient(id: string): OAuthClient | null {
    return this.#oauth().client(id);
  }

  oauthRemember(client: OAuthClient): void {
    this.#oauth().remember(client);
  }

  oauthCode(consent: Consent): string | null {
    return this.#oauth().authorizationCode(consent);
  }

  oauthRedeem(
    code: string,
    client: string,
    redirectUri: string,
    verifier: string,
    resource: string | null,
  ): Promise<Result<Tokens>> {
    return this.#oauth().redeemCode(code, client, redirectUri, verifier, resource);
  }

  oauthRefresh(refresh: string, client: string, resource: string | null): Result<Tokens> {
    return this.#oauth().refresh(refresh, client, resource);
  }

  oauthBearer(token: string, resource: string): Result<Bearer> {
    return this.#oauth().bearer(token, resource);
  }

  oauthRevoke(token: string): void {
    this.#oauth().revokeToken(token);
  }

  /** The MCP connections of a person, or of everyone with `null`. */
  mcpConnections(person: string | null = null): McpConnection[] {
    return this.#oauth().connections(person);
  }

  revokeMcpConnection(id: string, by: string | null = null): void {
    this.#oauth().revokeConnection(id);
    if (by !== null) this.mcpRecord(by, "", "mcp.disconnect", JSON.stringify({ connection: id }));
  }

  /** Whether the MCP address lists one tool per operation (classic) instead of code mode. */
  mcpClassic(): boolean {
    return this.#rows("SELECT v FROM sf_org_config WHERE k = 'mcp_classic'")[0]?.[0] === "1";
  }

  /** An admin turns the classic tool list on, or off (code mode, the default). */
  setMcpClassic(on: boolean): void {
    if (on)
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO sf_org_config (k, v) VALUES ('mcp_classic', '1')",
      );
    else this.ctx.storage.sql.exec("DELETE FROM sf_org_config WHERE k = 'mcp_classic'");
  }

  /** A line of the MCP log; only the last 500 are kept. */
  mcpRecord(person: string, session: string, op: string, detail: string): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO sf_mcp_log (at, person, session, op, detail) VALUES (?, ?, ?, ?, ?)",
      nowSeconds(),
      person,
      session,
      op,
      detail.slice(0, 2000),
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM sf_mcp_log WHERE seq <= (SELECT MAX(seq) FROM sf_mcp_log) - 500",
    );
  }

  /** The latest lines of the MCP log, newest first. */
  mcpLog(limit = 50): { at: number; person: string; op: string; detail: string }[] {
    return this.#rows(
      "SELECT at, person, op, detail FROM sf_mcp_log ORDER BY seq DESC LIMIT ?",
      Math.min(Math.max(limit, 1), 200),
    ).map((r) => ({
      at: Number(r[0]),
      person: String(r[1]),
      op: String(r[2]),
      detail: String(r[3]),
    }));
  }

  /** The apps a person may open (the launcher's rule: one level at least), for the MCP address. */
  mcpApps(
    person: string,
  ): { app: string; slug: string; digest: string; name: string; summary: string | null }[] {
    // Only the apps that offer MCP (the permission `mcp.expose`): asking the others is a 404 for nothing.
    const offering = new Set(
      this.#rows("SELECT app, state FROM sf_install").flatMap((row) => {
        const state = row[1] === null ? null : (JSON.parse(String(row[1])) as InstallState);
        return state?.current?.permissions["mcp.expose"] === undefined ? [] : [String(row[0])];
      }),
    );
    return this.launcherOf(person).apps.flatMap((a) =>
      a.digest === null || !offering.has(a.app)
        ? []
        : [{ app: a.app, slug: a.slug, digest: a.digest, name: a.name, summary: a.summary }],
    );
  }

  /** Who a call of the MCP address is for one app: the person's levels there, `null` with none. */
  mcpPerson(
    person: string,
    app: string,
    session: string,
    assurance: Assurance,
  ): ResolvedPerson | null {
    const found = this.#app(app);
    if (!found) return null;
    const levels = found.access.levelsOf(subjectsOf(this.#teams(person), person), found.grants);
    if (levels.length === 0) return null;
    return { kind: "user", id: person, session, levels, assurance, about: this.#about(person) };
  }

  // --- installing versions (C7): the same rules as sf-install ---

  /** Who the Organization is and what it trusts; its nightly backup is planned from then. */
  async configureOrganization(config: OrganizationConfig): Promise<void> {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_org_config (k, v) VALUES ('organization', ?)",
      JSON.stringify(config),
    );
    if (this.backupStore() === null) return;
    const { storage } = this.ctx;
    const next = nextBackupAt(placeOf(config).storage, Date.now());
    if ((await storage.getAlarm()) === null) await storage.setAlarm(next);
    else if ((await storage.get(BACKUP_DUE)) === null) await storage.put(BACKUP_DUE, next);
  }

  /** Whether only Official and Partner versions install here. */
  onlyTrusted(): boolean {
    return this.#organization().onlyTrusted ?? false;
  }

  /** Whether only versions built by Forgeron Cloud install here. */
  officialBuildsOnly(): boolean {
    return this.#organization().officialBuildsOnly ?? false;
  }

  /** An admin turns "only apps built by Forgeron Cloud" on or off. */
  setOfficialBuildsOnly(value: boolean): void {
    this.#configure({ officialBuildsOnly: value });
  }

  /** An admin turns "only Official and Partner apps" on or off. */
  setOnlyTrusted(value: boolean): void {
    this.#configure({ onlyTrusted: value });
  }

  /** Isolation mode, and the exceptional permissions it still opens. */
  isolation(): { on: boolean; allow: string[] } {
    const { isolation } = this.#organization();
    return { on: isolation !== undefined, allow: isolation ?? [] };
  }

  /** An admin turns isolation mode on or off. Installed versions keep running. */
  setIsolation({ on, allow }: { on: boolean; allow: string[] }): void {
    this.#configure({ isolation: on ? [...new Set(allow)].sort() : undefined });
  }

  /** The instance's own id, made the first time it is asked for. */
  instance(): string {
    const { instance } = this.#organization();
    if (instance !== undefined) return instance;
    const made = `inst_${ulid(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`;
    this.#configure({ instance: made });
    return made;
  }

  /** Changes some settings of the Organization. */
  #configure(change: {
    [K in keyof OrganizationConfig]?: OrganizationConfig[K] | undefined;
  }): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_org_config (k, v) VALUES ('organization', ?)",
      JSON.stringify({ ...this.#organization(), ...change }),
    );
  }

  /** Whether development versions install here. */
  developerMode(): { enabled: boolean; by: string | null; at: string | null } {
    const { developerMode = false, developerModeSet: set } = this.#organization();
    return { enabled: developerMode, by: set?.by ?? null, at: set?.at ?? null };
  }

  /** The Organization's owner, `by` (their account), turns developer mode on or off. */
  setDeveloperMode(enabled: boolean, by: string): void {
    this.#configure({
      developerMode: enabled,
      developerModeSet: { by, at: rfc3339(Date.now()) },
    });
  }

  /** Forgeron's revocation list as this Organization holds it, `null` before the first one. */
  revocations(): HeldRevocations | null {
    // Every request asks for it: the list is read again only when another one came.
    const sequence = this.#rows("SELECT sequence FROM sf_revocations")[0]?.[0];
    if (sequence === undefined) return null;
    if (this.#list?.sequence !== sequence) {
      const row = this.#rows("SELECT list FROM sf_revocations")[0];
      this.#list = row === undefined ? null : (JSON.parse(String(row[0])) as HeldRevocations);
    }
    return this.#list;
  }

  #list: HeldRevocations | null = null;

  /**
   * Takes Forgeron's revocation list, signed by its revocation key, when it is newer than the one
   * held. The versions it takes down stop installing, waiting and coming back; one that is live
   * is what {@link reactToRevocation} makes of it (`flagged`). The admins are mailed once for
   * each; a mail that did not leave goes with the next list, at most a day later.
   */
  async receiveRevocations(
    envelope: unknown,
  ): Promise<
    | { ok: true; sequence: number; flagged: RevokedVersion[] }
    | { ok: false; code: string; message: string }
  > {
    const received = await this.#takeRevocations(envelope);
    // Even when the list is not newer: a host may still have to hear of the last one.
    await this.#syncPauses();
    if (received.ok) await this.#tellRevoked();
    return received;
  }

  #takeRevocations(
    envelope: unknown,
  ): Promise<
    | { ok: true; sequence: number; flagged: RevokedVersion[] }
    | { ok: false; code: string; message: string }
  > {
    return this.ctx.blockConcurrencyWhile(async () => {
      const held = this.revocations();
      const now = rfc3339(Date.now());
      const { root } = this.#organization();
      const accepted = await acceptRevocations(
        envelope,
        root,
        held?.sequence ?? 0,
        now,
        held?.orders,
      );
      if (!accepted.ok) {
        const { code, message } = accepted;
        return { ok: false as const, code, message };
      }
      const { list } = accepted;
      const flagged: RevokedVersion[] = [];
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO sf_revocations (one, sequence, list, received) VALUES (1, ?, ?, ?)",
          list.sequence,
          JSON.stringify(list),
          now,
        );
        for (const [app, text] of this.#rows("SELECT app, state FROM sf_install")) {
          const live = (JSON.parse(String(text)) as InstallState).current;
          const entry = live === null ? null : revocationOf(live, list.entries);
          if (live === null || entry === null) continue;
          const newlyStopped =
            stopsOf(String(app), live, list.orders ?? [], root).length > 0 &&
            stopsOf(String(app), live, held?.orders ?? [], root).length === 0;
          if (!newlyStopped && revocationOf(live, held?.entries ?? []) !== null) continue;
          flagged.push({ app: String(app), version: live.version, reason: entry.reason });
          this.reactToRevocation(String(app), live, entry, now);
        }
      });
      return { ok: true as const, sequence: list.sequence, flagged };
    });
  }

  /**
   * What becomes of a version in service when Forgeron revokes something it stands on: it is
   * flagged with the reason in Administration and in its history, and its admins are mailed. It
   * keeps serving, unless a stop order names it (`#pauseNow`).
   */
  protected reactToRevocation(app: string, live: Release, entry: Revocation, at: string): void {
    const { kind, subject, reason } = entry;
    const { version, digest } = live;
    this.#history(app, [{ at, action: "revoked", version, digest, kind, subject, reason }]);
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO sf_revoked_notice (app, version, reason) VALUES (?, ?, ?)",
      app,
      version,
      reason,
    );
  }

  /** Whether what is live of `app` waits, stopped by Forgeron. */
  #stoppedByForgeron(app: string): boolean {
    const pause = this.#pauseNow(app, this.installState(app)?.current ?? null);
    return pause?.active === true && pause.pause.by === "forgeron";
  }

  /** Mails the admins what was revoked since the last mail that left. */
  async #tellRevoked(): Promise<void> {
    const waiting = this.#rows(
      "SELECT app, version, reason FROM sf_revoked_notice ORDER BY app, version, reason",
    ).map(([app, version, reason]) => ({
      app: String(app),
      version: String(version),
      reason: String(reason),
      ...(this.#stoppedByForgeron(String(app)) ? { paused: true } : {}),
    }));
    const admins = this.people().filter((p) => !p.disabled && p.teams.includes("admin"));
    if (waiting.length === 0 || admins.length === 0) return;
    try {
      await this.mailRevoked(
        this.#place().address,
        admins.map((p) => p.email),
        waiting,
      );
    } catch (error) {
      console.error(JSON.stringify({ revoked: "not mailed", error: String(error) }));
      return;
    }
    for (const { app, version, reason } of waiting)
      this.ctx.storage.sql.exec(
        "DELETE FROM sf_revoked_notice WHERE app = ? AND version = ? AND reason = ?",
        app,
        version,
        reason,
      );
  }

  /** Reads Forgeron's list again, when it can be reached; `checkTrust` then reads what is held. */
  async refreshRevocations(): Promise<void> {
    try {
      const envelope = await this.latestRevocations();
      if (envelope !== null) await this.receiveRevocations(envelope);
    } catch (error) {
      console.error(JSON.stringify({ revocations: "not refreshed", error: String(error) }));
    }
  }

  /** What this Organization accepts, as the installer checks it. */
  #policy(): SealPolicy {
    const org = this.#organization();
    const list = this.revocations();
    return {
      root: org.root,
      revoked: list === null ? new Set() : revokedSet(list),
      stolenSince: list === null ? undefined : stolenSince(list),
      organization: org.handle,
      instance: this.instance(),
      developerMode: org.developerMode ?? false,
      onlyTrusted: org.onlyTrusted ?? false,
      officialBuildsOnly: org.officialBuildsOnly ?? false,
      isolation: org.isolation,
    };
  }

  /**
   * Adds Forgeron's authorities the Organization does not trust yet (a release-ca or review key
   * made after it was created), as a phone's root store gains the vendor's new keys. Only
   * Forgeron's own roles: an organization authority is never added this way. The identity-ca is
   * the one the accounts sign with now: a root made before its key changed takes the new one, or
   * no developer's certificate would verify here. Gives the ids added or changed.
   */
  trustForgeronAuthorities(authorities: TrustRoot["authorities"]): string[] {
    const row = this.#rows("SELECT v FROM sf_org_config WHERE k = 'organization'")[0];
    if (!row) return [];
    const config = JSON.parse(String(row[0])) as OrganizationConfig;
    const known = new Map(config.root.authorities.map((a) => [a.id, a]));
    const added = authorities.filter((a) => {
      const held = known.get(a.id);
      if (a.role === "identity-ca" && held?.role === a.role) return held.key.spki !== a.key.spki;
      return a.role !== "organization" && held === undefined;
    });
    if (added.length === 0) return [];
    const changed = new Set(added.map((a) => a.id));
    const kept = config.root.authorities.filter((a) => !changed.has(a.id));
    config.root = { ...config.root, authorities: [...kept, ...added] };
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_org_config (k, v) VALUES ('organization', ?)",
      JSON.stringify(config),
    );
    return added.map((a) => a.id);
  }

  // --- backups, restore and deletion (P2-18) ---

  /**
   * Where the backups go. The platform worker's subclass says (an R2 bucket on Cloudflare);
   * without one, the Organization has no backup.
   */
  protected backupStore(): BackupStore | null {
    return null;
  }

  /**
   * Where installed versions' code is kept by digest, for a Worker Loader to load (`loader`
   * mode, see code.ts). Without one, nothing is kept: the code is somewhere else.
   */
  protected codeStore(): BackupStore | null {
    return null;
  }

  #backups(): { store: BackupStore; secret: string; org: string } {
    const store = this.backupStore();
    const secret = this.env.SF_BACKUP_KEY;
    if (store === null || secret === undefined)
      throw new Error("Backups are not set up on this platform.");
    return { store, secret, org: this.#place().storage };
  }

  /** The apps that have a host: installed once, whatever their state now. */
  #hostedApps(): string[] {
    return this.#rows("SELECT app FROM sf_install UNION SELECT app FROM sf_app ORDER BY 1").map(
      ([app]) => String(app),
    );
  }

  #appHost(org: string, app: string): DurableObjectStub<AppHostObject> {
    return euStub(this.env.SF_APP_HOST, `${org}/${app}`);
  }

  /**
   * Takes a backup now: the directory, then each app's data, sealed under this Organization's
   * key. Backups older than 30 days are deleted. Returns the new backup's key.
   */
  backup(): Promise<{ key: string; apps: number }> {
    return this.#alone(() => this.#backup());
  }

  #turn: Promise<unknown> = Promise.resolve();

  /**
   * Backups, restores and installs, one at a time. The Organization goes on answering meanwhile:
   * a big backup lasts longer than the 30 seconds `blockConcurrencyWhile` allows.
   */
  #alone<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#turn.then(work, work);
    this.#turn = turn.catch(() => undefined);
    return turn;
  }

  async #backup(): Promise<{ key: string; apps: number }> {
    const { store, secret, org } = this.#backups();
    const now = Date.now();
    const key = backupKey(org, now);
    const parts = backupPartsPrefix(org, key);
    const apps: Record<string, AppData> = {};
    for (const app of this.#rows("SELECT app FROM sf_install").map(([a]) => String(a)))
      apps[app] = await this.#appHost(org, app).exportData({ org, app, parts });
    const backup: OrganizationBackup = {
      format: "stackforge-backup/1",
      org,
      at: new Date(now).toISOString(),
      directory: dumpTables(this.ctx.storage, backedUp),
      apps,
    };
    const sealed = await sealBackup(secret, org, backup);
    await store.put(key, sealed);
    // Which saved bytes this backup needs, to keep them while it lives (see keepFiles).
    const refs = Object.entries(apps).flatMap(([app, data]) => backedUpRefs(app, data.files ?? []));
    await store.put(refsKey(org, key), new TextEncoder().encode(JSON.stringify(refs)));
    const sealedFiles = Object.values(apps).flatMap((data) => data.files ?? []);
    const meta: BackupMeta = {
      at: new Date(now).toISOString(),
      bytes: sealed.length + Object.values(apps).reduce((all, data) => all + partBytes(data), 0),
      apps: Object.keys(apps),
      files: sealedFiles.length,
      filesBytes: sealedFiles.reduce((total, f) => total + f.size, 0),
    };
    await store.put(backupMetaKey(org, key), new TextEncoder().encode(JSON.stringify(meta)));
    const old = (await store.list(`${org}/`)).filter(
      (k) => k !== key && now - takenAt(k) > BACKUP_DAYS * 86_400_000,
    );
    if (old.length > 0) {
      await store.delete([
        ...old,
        ...old.map((k) => refsKey(org, k)),
        ...old.map((k) => backupMetaKey(org, k)),
      ]);
    }
    await this.#dropUnusedFiles(store, org);
    await this.#dropUnusedParts(store, org);
    const oldest = (await store.list(`${org}/`))[0] ?? key;
    await new ErasureRegister(store, secret, org).prune(takenAt(oldest));
    return { key, apps: Object.keys(apps).length };
  }

  /** Deletes the pieces of backups that are gone, or that stopped before they were whole. */
  async #dropUnusedParts(store: BackupStore, org: string): Promise<void> {
    const kept = (await store.list(`${org}/`)).map((key) => backupPartsPrefix(org, key));
    const unused = (await store.list(`${org}.parts/`)).filter(
      (part) => !kept.some((prefix) => part.startsWith(prefix)),
    );
    if (unused.length > 0) await store.delete(unused);
  }

  /** Deletes the saved bytes of files that no backup left holds. */
  async #dropUnusedFiles(store: BackupStore, org: string): Promise<void> {
    const used = new Set<string>();
    for (const key of await store.list(`${org}.files-refs/`)) {
      const bytes = await store.get(key);
      if (bytes !== null)
        for (const ref of JSON.parse(new TextDecoder().decode(bytes)) as string[]) used.add(ref);
    }
    const prefix = `${org}.files/`;
    const unused = (await store.list(prefix)).filter((k) => !used.has(k.slice(prefix.length)));
    if (unused.length > 0) await store.delete(unused);
  }

  /** The keys of this Organization's backups, oldest first. */
  async listBackups(): Promise<string[]> {
    const { store, org } = this.#backups();
    return store.list(`${org}/`);
  }

  /** The backups kept, newest first, with what each holds; none where nothing takes them. */
  async backups(): Promise<HostingFacts["backups"]> {
    if (this.backupStore() === null || !this.configured()) return [];
    const { store, org } = this.#backups();
    const backups: HostingFacts["backups"] = [];
    for (const key of (await store.list(`${org}/`)).reverse()) {
      const bytes = await store.get(backupMetaKey(org, key));
      let meta: BackupMeta | null = null;
      try {
        meta = bytes === null ? null : (JSON.parse(new TextDecoder().decode(bytes)) as BackupMeta);
      } catch {
        meta = null;
      }
      backups.push({
        key,
        at: meta === null ? takenAt(key) : Date.parse(meta.at),
        bytes: meta?.bytes ?? null,
        apps: meta?.apps ?? null,
        files: meta?.files ?? null,
      });
    }
    return backups;
  }

  /**
   * What the console's Hosting page reads: the size of this server and of each app, the backups
   * with what each holds, and the latest install history. Sizes are what the storage reports;
   * nothing here is a measure of requests or compute, which nothing counts yet.
   */
  async hosting(): Promise<HostingFacts> {
    const org = this.configured() ? this.#place().storage : null;
    const apps = await Promise.all(
      this.#rows("SELECT app, slug FROM sf_app ORDER BY app").map(async ([app, slug]) => {
        const sizes =
          org === null
            ? null
            : await this.#appHost(org, String(app))
                .sizes()
                .catch(() => null);
        return {
          app: String(app),
          slug: String(slug),
          database: sizes === null ? null : sizes.database + sizes.host,
          files: sizes === null ? null : sizes.files,
          paths: addressPaths(this.installState(String(app))),
        };
      }),
    );
    return {
      server: this.ctx.storage.sql.databaseSize,
      apps,
      backups: await this.backups(),
      history: this.#history60(),
    };
  }

  /** The latest 60 entries of the install history, newest first, each marked if it installed. */
  #history60(): HostingFacts["history"] {
    const seen = new Set<string>();
    const entries = this.#rows("SELECT app, entry FROM sf_install_history ORDER BY seq").map(
      ([app, entry]) => {
        const e = JSON.parse(String(entry)) as HistoryEntry;
        const first = e.action === "live" && !seen.has(String(app));
        if (e.action === "live") seen.add(String(app));
        return { app: String(app), at: e.at, action: e.action, version: e.version, first };
      },
    );
    return entries.slice(-60).reverse();
  }

  /** One app as its Hosting page reads it; `null` when the Organization has no such address. */
  async appFacts(slug: string): Promise<AppFacts | null> {
    const row = this.#rows("SELECT app FROM sf_app WHERE slug = ?", slug)[0];
    if (row === undefined) return null;
    const app = String(row[0]);
    const state = this.installState(app);
    const live = state?.current ?? null;
    const org = this.configured() ? this.#place().storage : null;
    const sizes =
      org === null
        ? null
        : await this.#appHost(org, app)
            .sizes()
            .catch(() => null);
    const objectOf = (value: unknown): Record<string, Record<string, unknown>> =>
      typeof value === "object" && value !== null
        ? (value as Record<string, Record<string, unknown>>)
        : {};
    const bridges = (live?.bridges ?? null) as {
      provides?: ProvidedBridges;
      consumes?: Record<string, ConsumedBridge>;
    } | null;
    const profiles = Object.values(
      objectOf((live?.access as { profiles?: unknown } | null)?.profiles),
    ).flatMap((p) => (typeof p.label === "string" ? [p.label] : []));
    return {
      app,
      slug,
      paths: addressPaths(state),
      live:
        live === null
          ? null
          : {
              version: live.version,
              digest: live.digest,
              name: live.about?.name ?? app,
              receivedAt: live.receivedAt,
              liveSince: live.liveSince ?? null,
              sealedBy: live.sealedBy,
              trust:
                live.trustLevel === undefined
                  ? null
                  : shownLevel(live, this.#policy().revoked, rfc3339(Date.now())).level,
              permissions: live.permissions as PermissionFacts,
              bridges: {
                provides: Object.entries(bridges?.provides ?? {}).map(
                  ([name, p]) =>
                    `${name}${p.event !== undefined ? " (event)" : p.unattended ? " (also to apps by themselves)" : ""}`,
                ),
                consumes: Object.entries(bridges?.consumes ?? {}).map(
                  ([name, c]) =>
                    `${name} (${c.app}${c.event ? ", event" : c.unattended ? ", also by itself" : ""})`,
                ),
              },
              resources: live.resources,
              crons: live.crons,
              realtime: Object.entries(live.realtime ?? {}).map(([name, rule]) => ({
                name,
                presence: (rule as { presence?: boolean }).presence === true,
              })),
              files: live.files ?? null,
              profiles,
              outline: live.outline ?? null,
            },
      pending: state?.pending?.release.version ?? null,
      versions:
        live === null
          ? []
          : [
              { version: live.version, at: live.liveSince ?? live.receivedAt, live: true },
              ...(state?.kept ?? []).map((r) => ({
                version: r.version,
                at: r.liveSince ?? r.receivedAt,
                live: false,
              })),
            ],
      sizes,
    };
  }

  /**
   * Puts the Organization back as a backup holds it: its people, teams, grants, apps and each
   * app's data and version. Every session ends (people sign in again); the audit and the
   * install history are kept as they are. An app installed since the backup is erased. One that
   * was removed since stays removed, with its data; an app or a person erased does not come back.
   *
   * The Organization as it is now is backed up first (`before`, to come back from a restore of
   * the wrong day). When that fails nothing is touched: `withoutBackup` goes on without it, for
   * an Organization too broken to be backed up.
   *
   * The data is read, checked and prepared beside the live one first, and only then takes its
   * place: a backup with a missing piece (`damaged_backup`) changes nothing.
   */
  restoreBackup(key: string, options: { withoutBackup?: boolean } = {}): Promise<Restored> {
    return this.#alone(() => this.#restoreBackup(key, options));
  }

  async #restoreBackup(key: string, options: { withoutBackup?: boolean }): Promise<Restored> {
    const { store, secret, org } = this.#backups();
    // Another Organization's backup is not found here, whatever its key.
    const bytes = key.startsWith(`${org}/`) ? await store.get(key) : null;
    const backup = bytes === null ? null : await this.#unseal(secret, org, bytes);
    if (backup === null) return { ok: false, reason: "unknown_backup" };
    let before: string | null = null;
    if (options.withoutBackup !== true)
      try {
        before = (await this.#backup()).key;
      } catch (error) {
        console.error("backup failed", error instanceof Error ? error.message : error);
        return { ok: false, reason: "backup_failed" };
      }
    const parts = backupPartsPrefix(org, key);
    let gone: Set<string>;
    let people: string[];
    try {
      const register = await new ErasureRegister(store, secret, org).read();
      const erased = register.filter((e) => e.at >= Date.parse(backup.at));
      people = erased.flatMap((e) => (e.kind === "person" ? [e.person] : []));
      gone = new Set([
        ...erased.flatMap((e) => (e.kind === "app" ? [e.app] : [])),
        ...this.removedApps().map((r) => r.app),
      ]);
    } catch (error) {
      console.error("restore failed", error instanceof Error ? error.message : error);
      return { ok: false, reason: "damaged_backup" };
    }
    const apps = Object.entries(backup.apps).filter(([app]) => !gone.has(app));
    const back = new Set(apps.map(([app]) => app));
    try {
      for (const [app, data] of apps)
        await this.#appHost(org, app).prepareImport(data, { org, app, parts });
    } catch (error) {
      console.error("restore failed", error instanceof Error ? error.message : error);
      return { ok: false, reason: "damaged_backup" };
    }
    await this.ctx.blockConcurrencyWhile(async () => {
      for (const app of this.#hostedApps())
        if (!back.has(app)) await this.#appHost(org, app).destroy();
      for (const [app, data] of apps)
        await this.#appHost(org, app).finishImport(data, { org, app, parts });
      const settings = this.#organization();
      const live = this.#liveDigests();
      const { schema, rows } = backup.directory;
      loadTables(this.ctx.storage, { schema, slices: [rows] }, restored);
      // A backup from before a table existed took it away.
      this.#init();
      for (const app of gone)
        for (const table of APP_TABLES)
          this.ctx.storage.sql.exec(`DELETE FROM ${table} WHERE app = ?`, app);
      for (const person of people) forgetMember(this.ctx.storage, person);
      // Its id, what it trusts and its safeguards (isolation mode, ...) stay as they are now: an
      // older backup neither lowers them nor makes it another instance.
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO sf_org_config (k, v) VALUES ('organization', ?)",
        JSON.stringify(settings),
      );
      this.#flagRestored(live);
      for (const table of [
        "app_session",
        "handshake_code",
        "org_session",
        "sf_challenge",
        "device",
      ])
        this.ctx.storage.sql.exec(`DELETE FROM ${table}`);
    });
    for (const [app, data] of apps)
      await this.#appHost(org, app).importFiles(data, { org, app, parts });
    // The hosts of the apps erased just now hold no pause any more.
    for (const [app] of this.#rows(
      "SELECT app FROM sf_app_pause WHERE app NOT IN (SELECT app FROM sf_removed)",
    ))
      if (!back.has(String(app)))
        this.ctx.storage.sql.exec("UPDATE sf_app_pause SET told = NULL WHERE app = ?", app);
    await this.#syncPauses();
    await this.#tellRevoked();
    return { ok: true, apps: apps.length, before };
  }

  /** The digest of the version in service, by app. */
  #liveDigests(): Map<string, string | undefined> {
    return new Map(
      this.#rows("SELECT app, state FROM sf_install").map(([app, state]) => [
        String(app),
        (JSON.parse(String(state)) as InstallState).current?.digest,
      ]),
    );
  }

  /**
   * A revoked version that a restore put back in service is told like any other; one that was
   * live just `before` was told already.
   */
  #flagRestored(before: Map<string, string | undefined>): void {
    const entries = this.revocations()?.entries ?? [];
    for (const [app, text] of this.#rows("SELECT app, state FROM sf_install")) {
      const live = (JSON.parse(String(text)) as InstallState).current;
      if (live === null || before.get(String(app)) === live.digest) continue;
      const entry = revocationOf(live, entries);
      if (entry !== null) this.reactToRevocation(String(app), live, entry, rfc3339(Date.now()));
    }
  }

  async #unseal(
    secret: string,
    org: string,
    bytes: Uint8Array<ArrayBuffer>,
  ): Promise<OrganizationBackup | null> {
    try {
      const backup = (await openBackup(secret, org, bytes)) as OrganizationBackup;
      return backup.format === "stackforge-backup/1" && backup.org === org ? backup : null;
    } catch {
      return null;
    }
  }

  /** Whether this Org Host was set up for an Organization (an object made anew is not). */
  configured(): boolean {
    return this.#rows("SELECT v FROM sf_org_config WHERE k = 'organization'").length > 0;
  }

  /**
   * Deletes the Organization for good: every app's host and databases, every backup, then this
   * object's own storage. Nothing of it is left to restore. It waits for a backup
   * or a restore under way, which would otherwise write some of it again afterwards.
   */
  destroy(): Promise<void> {
    return this.#alone(() => this.#destroy());
  }

  async #destroy(): Promise<void> {
    const org = this.configured() ? this.#place().storage : null;
    await this.ctx.blockConcurrencyWhile(async () => {
      if (org !== null) {
        for (const app of [...this.#hostedApps(), ...this.removedApps().map((r) => r.app)])
          await this.#appHost(org, app).destroy();
        const store = this.backupStore();
        if (store !== null) {
          const keys = [
            ...(await store.list(`${org}/`)),
            ...(await store.list(`${org}.files-refs/`)),
            ...(await store.list(`${org}.meta/`)),
            ...(await store.list(`${org}.parts/`)),
            ...(await store.list(`${org}.files/`)),
            ...(await store.list(registerPrefix(org))),
          ];
          if (keys.length > 0) await store.delete(keys);
        }
      }
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      for (const socket of this.ctx.getWebSockets()) socket.close(1001, "This is gone.");
      // An address that still reaches this object finds a new, empty Organization.
      this.#init();
    });
  }

  /** The pushes that wait, then the nightly backup. */
  override async alarm(): Promise<void> {
    await this.#sendPushes();
    await this.#nightly();
    await this.#ringForPushes();
  }

  /** Rings when the next push is due. */
  async #ringForPushes(): Promise<void> {
    const due = this.#pushes.nextDue();
    if (due !== null) await this.#ringBy(due);
  }

  /** The nightly backup; on failure, another try in an hour. */
  async #nightly(): Promise<void> {
    const { storage } = this.ctx;
    const due = await storage.get<number | null>(BACKUP_DUE);
    if (due !== undefined) await storage.delete(BACKUP_DUE);
    // It rang for a pause alone: the backup keeps its time.
    if (due === null || (due !== undefined && due > Date.now())) {
      if (due !== null) await storage.setAlarm(due);
      return this.#syncPauses();
    }
    let next: number;
    try {
      const { org } = this.#backups();
      await this.#eraseRemoved();
      await this.#cutOldAudits().catch((error: unknown) =>
        console.error(JSON.stringify({ event: "audit.cut", error: String(error) })),
      );
      await this.backup();
      next = nextBackupAt(org, Date.now());
    } catch (error) {
      console.error("backup failed", error instanceof Error ? error.message : error);
      next = Date.now() + 3_600_000;
    }
    // A push that came meanwhile rings after this, with this time kept.
    await storage.delete(BACKUP_DUE);
    await storage.setAlarm(next);
    await this.#syncPauses();
  }

  #organization(): OrganizationConfig {
    const row = this.#rows("SELECT v FROM sf_org_config WHERE k = 'organization'")[0];
    if (!row) throw new InstallError("SF7009", "This Organization is not set up yet.");
    return JSON.parse(String(row[0])) as OrganizationConfig;
  }

  /**
   * Runs an install step on one app's state, one at a time: the state and its history are
   * written together, and only when the step ends (a refusal changes nothing but the history).
   */
  async #installing(
    app: string,
    step: (installer: Installer, now: string) => Promise<Outcome | void>,
  ): Promise<InstallResult> {
    const result = await this.#alone(() => this.#installingAlone(app, step));
    // Another version is live: what paused the last one may not hold any more.
    if (result.ok) await this.#syncPauses();
    return result;
  }

  #installingAlone(
    app: string,
    step: (installer: Installer, now: string) => Promise<Outcome | void>,
  ): Promise<InstallResult> {
    return this.ctx.blockConcurrencyWhile(async () => {
      let org: OrganizationConfig;
      try {
        org = this.#organization();
      } catch (error) {
        if (error instanceof InstallError)
          return {
            ok: false,
            code: error.code,
            message: "This Organization is not set up yet.",
            details: [],
          };
        throw error;
      }
      const removed = this.#removed(app);
      if (removed !== null)
        return {
          ok: false,
          code: "SF7009",
          message: `${app} was removed from this Organization, which keeps its data until ${removed.until.slice(0, 10)}: put it back, or delete it for good, first.`,
          details: [],
        };
      const row = this.#rows("SELECT state FROM sf_install WHERE app = ?", app)[0];
      const state = row ? (JSON.parse(String(row[0])) as InstallState) : emptyInstallState();
      // The build seals that vouch for migrations: Forgeron's release key, and its official key,
      // which only seals what the Builds service built (sealOfficialBuild).
      const builders = org.root.authorities
        .filter((a) => a.role === "release-ca" || a.role === "official")
        .map((a) => a.id);
      const first = state.current === null;
      const installer = new Installer(
        state,
        this.#runtime(placeOf(org), app),
        sealedBuildRule(builders),
      );
      const now = rfc3339(Date.now());
      let outcome: Outcome | void;
      try {
        outcome = await step(installer, now);
      } catch (error) {
        this.#history(app, installer.history);
        if (error instanceof InstallError)
          return {
            ok: false,
            code: error.code,
            message: error.message.replace(/^SF\d{4}: /, ""),
            details: error.details,
          };
        throw error;
      }
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO sf_install (app, state) VALUES (?, ?)",
        app,
        JSON.stringify(installer.state),
      );
      this.#history(app, installer.history);
      const live = installer.state.current;
      // A first install, or a version an admin approved: they said yes to its bridges as they are.
      const approved = installer.history.some((e) => e["approvedBy"] !== undefined);
      if (live) this.#joinPeers(app, first || approved);
      if (live) {
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO sf_app_code (app, digest) VALUES (?, ?)",
          app,
          live.digest,
        );
        // Grants are made at the first install and kept after; the levels follow the version.
        this.installApp(app, live.access, this.#addressOf(app));
      }
      const result: InstallResult = { ok: true, app, outcome: outcome ? outcome.kind : "live" };
      if (outcome?.kind === "live")
        Object.assign(result, { version: outcome.release.version, migrated: outcome.migrated });
      if (outcome?.kind === "waiting-approval")
        Object.assign(result, { version: outcome.release.version, added: outcome.added });
      return result;
    });
  }

  #history(app: string, entries: HistoryEntry[]): void {
    for (const entry of entries)
      this.ctx.storage.sql.exec(
        "INSERT INTO sf_install_history (app, entry) VALUES (?, ?)",
        app,
        JSON.stringify(entry),
      );
  }

  /** The App Host of one app, as the installer drives it. */
  #runtime({ address, storage }: Place, app: string): InstallRuntime {
    const host = () => this.#appHost(storage, app);
    const databases = (release: Release) =>
      release.resources.filter((r) => r.kind === "database").map((r) => r.name);
    return {
      ...(this.env.SF_COMPUTE_SMALL === undefined
        ? {}
        : { computes: { seconds: CLOUD_QUOTAS.compute_seconds ?? 0 } }),
      // An app has one database at most, named `main` (C2).
      restorePoint: async () => host().restorePoint(["main"]),
      restore: async (point) => host().restore(point as Record<string, RestorePoint>),
      serve: async (release) => {
        const slug = this.#freeAddress(app, this.#addressOf(app));
        const sqls = release.migrations.map((m) => m.sql);
        const migrated = await host().configure({
          setup: {
            app: { id: release.appId, version: release.version },
            hostVersion: "forgeron-cloud",
            resources: release.resources.map((r) =>
              r.kind === "database" ? { ...r, migrations: sqls } : r,
            ),
            agreements: [],
            ...(release.enclave === undefined ? {} : { enclave: release.enclave }),
            grants: Object.keys(release.permissions),
            // What an admin approved: a version that names more hosts waits for an approval.
            network: networkTargets(release.permissions),
            leaving: release.leaving ?? [],
            integrity: "official",
            ...(release.files === undefined ? {} : { files: release.files }),
            ...bridgesOf(release),
            computes: Object.keys(release.computes ?? {}),
          },
          computes: release.computes ?? {},
          migrations: Object.fromEntries(databases(release).map((name) => [name, sqls])),
          history: Object.fromEntries(
            databases(release).map((name) => [name, release.history ?? {}]),
          ),
          retain: Object.fromEntries(
            databases(release).map((name) => [name, release.retain ?? {}]),
          ),
          name: `${storage}/${app}`,
          address,
          slug,
          crons: release.crons,
          webhooks: release.webhooks ?? {},
          mail: release.mail ?? {},
          ...(release.guests === undefined ? {} : { guests: release.guests }),
          ...this.#senderOf(app),
          ...this.#domainOf(app),
          digest: release.digest,
          realtime: release.realtime,
        });
        const held = this.#heldPeople();
        if (held.length > 0) await host().holdPeople(held);
        const ran = Math.max(0, ...Object.values(migrated));
        return ran === 0 ? [] : release.migrations.slice(-ran).map((m) => m.name);
      },
      consumers: () => this.#consumers(app),
      lostSettings: (from, next) =>
        this.#settings().lost(app, from.settings ?? NO_SETTINGS, next.settings ?? NO_SETTINGS),
    };
  }

  /** What the other installed apps consume through bridges (their live versions). */
  #consumers(except: string): { app: string; consumes: Record<string, ConsumedBridge> }[] {
    return this.#rows("SELECT app, state FROM sf_install").flatMap((row) => {
      const app = String(row[0]);
      const state = row[1] === null ? null : (JSON.parse(String(row[1])) as InstallState);
      const consumes = state?.current ? bridgesOf(state.current).bridges : undefined;
      return app === except || consumes === undefined ? [] : [{ app, consumes }];
    });
  }

  /**
   * Whether a bridge still joins the apps of the same two developers as when it was approved. The
   * first time, it is kept. From then on, a developer no seal proves is another one.
   */
  #samePeers(consumer: Release, provider: Release): boolean {
    const names = [consumer.appId, provider.appId] as const;
    const now = [consumer.developer ?? null, provider.developer ?? null];
    const row = this.#rows(
      "SELECT app_developer, peer_developer FROM sf_bridge_peer WHERE app = ? AND peer = ?",
      ...names,
    )[0];
    const kept = now.map((developer, i) => row?.[i] ?? developer);
    if (now.some((developer, i) => developer !== kept[i])) return false;
    if (row === undefined || kept.some((developer, i) => developer !== row[i]))
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO sf_bridge_peer (app, peer, app_developer, peer_developer)
         VALUES (?, ?, ?, ?)`,
        ...names,
        ...(kept as (string | null)[]),
      );
    return true;
  }

  /** Keeps whose apps the bridges of `app` join, both ways, as soon as both are installed. */
  #joinPeers(app: string, approved: boolean): void {
    if (approved) this.ctx.storage.sql.exec("DELETE FROM sf_bridge_peer WHERE app = ?", app);
    const releases = this.#rows("SELECT state FROM sf_install").flatMap(([text]) => {
      const { current } = JSON.parse(String(text)) as InstallState;
      return current === null ? [] : [current];
    });
    for (const consumer of releases)
      for (const peer of new Set(Object.values(consumesOf(consumer)).map((c) => c.app))) {
        const provider = releases.find((r) => r.appId === peer);
        if (provider !== undefined && (consumer.appId === app || peer === app))
          this.#samePeers(consumer, provider);
      }
  }

  /**
   * The apps that may be told of the event `name` of the app `from`: those whose live version
   * consumes it, was granted it, and is of the developer it was granted to. A paused one is among
   * them: what it is told waits until it runs again.
   */
  bridgeSubscribers(from: string, name: string): BridgeSubscribers {
    const state = this.installState(from);
    const provider = expired(state) ? null : (state?.current ?? null);
    if (provider === null) return { provides: {}, subscribers: [] };
    const { storage } = this.#place();
    return {
      provides: (provider.bridges as { provides?: ProvidedBridges } | null)?.provides ?? {},
      subscribers: this.#rows("SELECT state FROM sf_install WHERE app <> ?", from).flatMap(
        (row) => {
          const other = JSON.parse(String(row[0])) as InstallState;
          const live = expired(other) ? null : other.current;
          if (live === null || live.permissions["bridges.consume"] === undefined) return [];
          const consumes = consumesOf(live);
          const wanted = Object.values(consumes).some(
            (c) => c.event === true && c.app === from && c.operation === name,
          );
          if (!wanted || !this.#samePeers(live, provider)) return [];
          const { handlers = {} } = live.bridges as Partial<ConsumerBridges>;
          return [{ host: `${storage}/${live.appId}`, bridges: { consumes, handlers } }];
        },
      ),
    };
  }

  /**
   * Where a bridge call of the app `from` goes, for the App Host that makes it: the
   * provider's host and code, the action its live version publishes under that name, and the
   * person as the provider sees them (their levels there). Without a person, the app itself, with
   * the access level of that action alone. The hashes must match.
   */
  bridgeTarget(
    from: string,
    consumed: ConsumedBridge,
    person: string | null,
    seen: { session: string; assurance: Assurance } | null,
  ): BridgeRoute {
    const row = this.#rows(
      `SELECT i.state, c.digest FROM sf_install i JOIN sf_app_code c ON c.app = i.app
       WHERE i.app = ?`,
      consumed.app,
    )[0];
    const state = row?.[0] == null ? null : (JSON.parse(String(row[0])) as InstallState);
    const live = expired(state) ? null : (state?.current ?? null);
    const pause = this.#pauseNow(consumed.app, live);
    if (pause?.active === true)
      return {
        ok: false,
        kind: "unavailable",
        message: pauseText(pause.pause, live?.about?.name ?? consumed.app),
      };
    const provides =
      live === null || row?.[1] == null
        ? undefined
        : ((live.bridges as { provides?: ProvidedBridges } | null)?.provides ?? {});
    const target = resolveBridge(consumed, provides);
    if (!target.ok) return target;
    const refused = (message: string) =>
      ({ ok: false, kind: "precondition_failed", message }) as const;
    const { action } = target;
    if (action === undefined)
      return refused(`${consumed.app} / ${consumed.operation} is an event: nobody calls it.`);
    const caller = this.installState(from)?.current ?? null;
    if (caller === null || live === null)
      return { ok: false, kind: "unavailable", message: `${from} is not installed here.` };
    if (!this.#samePeers(caller, live))
      return refused(
        `${consumed.app} or ${from} now comes from another developer than when their bridge was approved, or from one no seal proves: an admin has to approve ${from} again.`,
      );
    const where = {
      ok: true as const,
      host: `${this.#place().storage}/${consumed.app}`,
      address: this.#place().address,
      digest: String(row?.[1]),
      action,
    };
    if (person === null) {
      const level = live.unattended?.[consumed.operation];
      return level === undefined
        ? refused(`${consumed.app} / ${consumed.operation} is not open to an app by itself.`)
        : { ...where, person: { kind: "app", id: from, levels: [level] } };
    }
    // The session of the request that calls; without it (a fixed ticket), the person's newest.
    const newest = this.sessionsOf(person)[0];
    const session =
      seen ??
      (newest === undefined
        ? null
        : { session: newest.id, assurance: { method: newest.method as Method, at: 0 } });
    if (session === null)
      return { ok: false, kind: "unavailable", message: `${from}: no session to call with.` };
    const resolved = this.mcpPerson(person, consumed.app, session.session, session.assurance);
    if (resolved === null)
      return {
        ok: true,
        refused: { code: "FORBIDDEN", message: `You have no access to ${consumed.app}.` },
      };
    return { ...where, person: resolved };
  }

  /**
   * Receives a sealed bundle (its files, as the control plane fetched them by digest) with what
   * its install package says, and installs it or keeps it waiting for an admin.
   */
  async install(
    files: Record<string, Uint8Array<ArrayBuffer>>,
    update: Update = {},
  ): Promise<InstallResult> {
    const map = new Map(Object.entries(files));
    let app: string;
    try {
      const manifest = JSON.parse(new TextDecoder().decode(map.get("manifest.json"))) as {
        app?: { id?: unknown };
      };
      app = String(manifest.app?.id ?? "");
    } catch {
      app = "";
    }
    if (!/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(app))
      return { ok: false, code: "SF6003", message: "manifest.json has no app.id.", details: [] };
    // A label of an address is bounded: past it, the app would be installed and never answer.
    const label = `${this.#addressOf(app) ?? defaultAddress(app)}-${this.#place().address}`;
    if (label.length > LABEL_MAX)
      return {
        ok: false,
        code: "SF7009",
        message: `The address \`${label}\` is over ${LABEL_MAX} characters: give ${app} a shorter name.`,
        details: [],
      };
    // Its code is kept by digest before the version can serve: files that match their
    // bundle.json only, so a digest always names its own code (the seals are the installer's).
    const store = this.codeStore();
    if (store !== null && (await parseRelease(map)).ok) {
      await keepCode(store, map);
      await keepAssets(store, map);
    }
    const granted = await this.#granted(app);
    const given = { ...update, clearances: [...(update.clearances ?? []), ...granted] };
    return this.#installing(app, (installer, now) =>
      installer.receive(map, given, this.#policy(), now),
    );
  }

  /** What Forgeron granted in advance; when it cannot be read, the install goes on without. */
  async #granted(app: string): Promise<TrustEnvelope[]> {
    if (!this.configured()) return [];
    try {
      return await this.grantsFor({
        app,
        organization: this.#place().organization,
        instance: this.instance(),
      });
    } catch (error) {
      console.error(JSON.stringify({ grants: "not read", app, error: String(error) }));
      return [];
    }
  }

  /**
   * The Clearances and the Partner approval Forgeron signed that may matter to an install here:
   * the server checks each. The platform worker overrides it; here there is none.
   */
  protected async grantsFor(_place: InstallPlace): Promise<TrustEnvelope[]> {
    return [];
  }

  /**
   * Where Forgeron's system apps are kept sealed, by the control plane. The platform worker
   * overrides it; here there is none.
   */
  protected systemStore(): BackupStore | null {
    return null;
  }

  /** The sealed files of a system app, read from the control plane's store by their keys. */
  async #stored(digest: string, paths: string[]): Promise<Record<string, Uint8Array<ArrayBuffer>>> {
    const store = this.systemStore();
    if (store === null) throw new Error("No store keeps the system apps.");
    const files: Record<string, Uint8Array<ArrayBuffer>> = {};
    for (const path of paths) {
      const bytes = await store.get(systemKey(digest, path));
      if (bytes === null) throw new Error(`${path} is gone from the store`);
      files[path] = bytes;
    }
    return files;
  }

  /**
   * Installs a system app the control plane sealed, reading its files here instead of receiving
   * them: they never pass through the control plane's memory, nor cross the call.
   */
  async installStored(
    digest: string,
    paths: string[],
    update: Update = {},
  ): Promise<InstallResult> {
    return this.install(await this.#stored(digest, paths), update);
  }

  /** Keeps the pages and files of a stored version installed before they were kept. */
  async keepStoredAssets(digest: string, paths: string[]): Promise<void> {
    await this.keepAssetsOf(await this.#stored(digest, paths));
  }

  /** Whether the pages and files of `digest` are kept (always, where no code is kept here). */
  async assetsKept(digest: string): Promise<boolean> {
    const store = this.codeStore();
    return store === null || (await hasAssets(store, digest));
  }

  /** Keeps the pages and files of a version installed before they were kept. */
  async keepAssetsOf(files: Record<string, Uint8Array<ArrayBuffer>>): Promise<void> {
    const store = this.codeStore();
    const map = new Map(Object.entries(files));
    if (store !== null && (await parseRelease(map)).ok) await keepAssets(store, map);
  }

  /**
   * An Administration op (`admin.*`) for the person `by`, asked by the host of the app `caller`:
   * their platform permissions decide, then the Organization acts (see admin.ts).
   */
  admin(op: string, args: unknown, by: string, caller: string): Promise<AdminReply> {
    return adminOp(
      {
        platformPermissions: (p) => this.platformPermissions(p),
        teamPlatformPermissions: (t) => this.teamPlatformPermissions(t),
        people: () => this.people(),
        person: (id) => this.person(id),
        teams: () => this.teams(),
        putTeam: (id, name) => this.putTeam(id, name),
        deleteTeam: (id) => this.deleteTeam(id),
        endSessionsOf: (p) => this.endSessionsOf(p),
        revokeInvitation: (id) => this.revokeInvitation(id),
        lastSeen: () => this.lastSeen(),
        passkeyCounts: () => this.passkeyCounts(),
        accountLinks: () => this.accountLinks(),
        signInMethods: () => this.signInMethods(),
        setSignInMethod: (method, on) => this.setSignInMethod(method, on),
        mcpConnections: () => this.mcpConnections(),
        revokeMcpConnection: (id, by) => this.revokeMcpConnection(id, by),
        addToTeam: (p, t) => this.addToTeam(p, t),
        removeFromTeam: (p, t) => this.removeFromTeam(p, t),
        setActive: (p, a) => this.setActive(p, a),
        invite: (e, t, by) => this.invite(e, t, by),
        waitingInvitations: () => this.waitingInvitations(),
        memberByEmail: (e) => this.memberByEmail(e),
        apps: () => this.apps(),
        appAccess: (a) => this.appAccess(a),
        setGrant: (a, s, g, until) => this.setGrant(a, s, g, until),
        onlyTrusted: () => this.onlyTrusted(),
        setOnlyTrusted: (v) => this.setOnlyTrusted(v),
        officialBuildsOnly: () => this.officialBuildsOnly(),
        setOfficialBuildsOnly: (v) => this.setOfficialBuildsOnly(v),
        isolation: () => this.isolation(),
        setIsolation: (v) => this.setIsolation(v),
        refreshRevocations: () => this.refreshRevocations(),
        installState: (a) => this.installState(a),
        installHistory: (a) => this.installHistory(a),
        revocations: () => this.revocations(),
        approveInstall: (a, b) => this.approveInstall(a, b),
        declineInstall: (a, b) => this.declineInstall(a, b),
        rollbackInstall: (a, t, r) => this.rollbackInstall(a, t, r),
        sendInvitation: (invitation) => this.mailInvitation(this.#place().address, invitation),
        auditOfApps: () => this.#auditOfApps(),
        telemetryOf: (a) => this.#telemetryOf(a),
        quotasOf: (a) => this.#quotasOf(a),
        embedsOf: (a) => this.#embedsOf(a),
        blockedAddresses: (search, limit) => this.blockedAddresses(search, limit),
        unblockMail: (email) => this.unblockMail(email),
        secretDeclarations: (a) => this.secretDeclarations(a),
        secretsSet: (a) => this.secretsSet(a, ""),
        setSecret: (a, n, v, b) => this.setSecret(a, "", n, v, b),
        deleteSecret: (a, n) => this.deleteSecret(a, "", n),
        settings: (a) => this.settings(a),
        changeSetting: (a, c, b) => this.changeSetting(a, c, b),
        accounts: () => this.#accounts(),
        ai: (by) => this.#ai(by),
        isActive: (id) => this.person(id)?.disabled === false,
        marketplace: () => ({
          catalog: () => this.marketplaceCatalog(),
          installed: () => this.apps().flatMap((a) => (a.version === null ? [] : [a.app])),
          requests: () =>
            this.#rows(
              "SELECT app, person, note, requested FROM sf_app_request ORDER BY requested, app",
            ).map((r) => ({
              app_id: String(r[0]),
              person: String(r[1]),
              note: String(r[2]),
              requested_at: new Date(Number(r[3]) * 1000).toISOString(),
            })),
          addRequest: (r) => {
            this.ctx.storage.sql.exec(
              "INSERT OR IGNORE INTO sf_app_request (app, person, note, requested) VALUES (?, ?, ?, ?)",
              r.app_id,
              r.person,
              r.note,
              nowSeconds(),
            );
          },
          clearRequests: (app) => {
            this.ctx.storage.sql.exec("DELETE FROM sf_app_request WHERE app = ?", app);
          },
          install: (app, by) => this.installMarketplaceApp(app, by),
          now: () => new Date().toISOString(),
        }),
      },
      op,
      args,
      by,
      caller,
    );
  }

  /**
   * The Forgeron apps this Organization can install, as the control plane released them. The
   * platform worker overrides it; here the Marketplace is empty.
   */
  protected async marketplaceCatalog(): Promise<MarketplaceApp[]> {
    return [];
  }

  /** Installs one of them, as the control plane sealed it. The platform worker overrides it. */
  protected async installMarketplaceApp(
    _app: string,
    _by: string,
  ): Promise<{ ok: true; version: string } | { ok: false; message: string }> {
    return { ok: false, message: "This server has no Marketplace." };
  }

  /**
   * Mails an invitation's link. The platform worker overrides it with the mail it sends; here no
   * mail goes out.
   */
  protected async mailInvitation(
    _handle: string,
    _invitation: { email: string; token: string; by: string; teams: string[] },
  ): Promise<void> {}

  /** Mails the admins the installed versions a revocation reaches; here no mail goes out. */
  protected async mailRevoked(
    _handle: string,
    _admins: string[],
    _versions: RevokedVersion[],
  ): Promise<void> {}

  /** Forgeron's list as the control plane has it now (a signed envelope), `null` without one. */
  protected async latestRevocations(): Promise<unknown> {
    return null;
  }

  /** The label of this instance's address, or an empty one before it is set up. */
  protected address(): string {
    return this.#place().address;
  }

  /** What this instance goes by; empty names before it is set up. */
  #place(): Place {
    return this.configured() ? placeOf(this.#organization()) : mainPlace("");
  }

  /** The audit of every app's host, as Administration searches it. */
  async #auditOfApps(): Promise<AuditEvent[]> {
    const org = this.#place().storage;
    if (org === "") return [];
    const lists = await Promise.all(
      this.#hostedApps().map((app) => this.#appHost(org, app).audit()),
    );
    return lists.flat();
  }

  #telemetryOf(app: string): AppTelemetry {
    return this.#appHost(this.#place().storage, app) as unknown as AppTelemetry;
  }

  /**
   * What an app logged and how it runs, for the owner of the Organization at their terminal (the
   * deploy API checked who they are): by its id or its address label; null when it is not here.
   */
  async readTelemetry(
    app: string,
    op: TelemetryOp,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const row = this.apps().find((a) => a.app === app || a.slug === app);
    return row === undefined ? null : telemetryOp(this.#telemetryOf(row.app), op, args);
  }

  /** The mails an app sent and received, for the same people; null when the app is not here. */
  async appMails(app: string, limit: number): Promise<MailLogLine[] | null> {
    const row = this.apps().find((a) => a.app === app || a.slug === app);
    return row === undefined
      ? null
      : await this.#appHost(this.#place().storage, row.app).mailLog(limit);
  }

  /**
   * The chat channels of an app that an admin connected, and what it posted lately (never the
   * text, nor the addresses); null when the app is not here.
   */
  async chatChannels(app: string, limit: number): Promise<ChatChannels | null> {
    const row = this.apps().find((a) => a.app === app || a.slug === app);
    if (row === undefined) return null;
    const prefix = chatSecret("");
    const channels = [];
    for (const [name, { updated, by }] of this.secretsSet(row.app, "")) {
      if (!name.startsWith(prefix)) continue;
      const address = await this.secretValue(row.app, name, null);
      channels.push({
        name: name.slice(prefix.length),
        tool: address === undefined ? null : chatTool(address),
        at: new Date(updated * 1000).toISOString(),
        by,
      });
    }
    const messages = await this.#appHost(this.#place().storage, row.app).chatLog(limit);
    return { channels, messages };
  }

  /** Connects a channel of an app to `address`; null disconnects it. False without the app. */
  async connectChat(
    app: string,
    channel: string,
    address: string | null,
    by: string,
  ): Promise<boolean> {
    const row = this.apps().find((a) => a.app === app || a.slug === app);
    if (row === undefined) return false;
    if (address === null) this.deleteSecret(row.app, "", chatSecret(channel));
    else await this.setSecret(row.app, "", chatSecret(channel), address, by);
    return true;
  }

  /** Posts one message in a channel, to try it; null when the app is not here. */
  async testChat(app: string, channel: string): Promise<ChatTest | null> {
    const row = this.apps().find((a) => a.app === app || a.slug === app);
    return row === undefined
      ? null
      : await this.#appHost(this.#place().storage, row.app).testChat(channel);
  }

  /** The way to the providers of text messages. */
  protected smsAsk(): SmsAsk {
    return askProvider;
  }

  async #smsAccount(): Promise<SmsAccount | null> {
    const kept = await this.secretValue("", SMS_ACCOUNT, null);
    return kept === undefined ? null : smsAccount(JSON.parse(kept));
  }

  #smsRules(): SmsRules | null {
    const row = this.#rows("SELECT v FROM sf_org_config WHERE k = 'sms'")[0];
    return row === undefined ? null : (JSON.parse(String(row[0])) as SmsRules);
  }

  #setSmsRules(rules: SmsRules): void {
    this.#rows(
      "INSERT OR REPLACE INTO sf_org_config (k, v) VALUES ('sms', ?)",
      JSON.stringify(rules),
    );
  }

  /** What an app may send text messages with; null when no account is connected. */
  async smsRoute(app: string): Promise<SmsRoute | null> {
    const [account, rules] = [await this.#smsAccount(), this.#smsRules()];
    if (account === null || rules === null) return null;
    return { account, prefixes: rules.prefixes, limit: rules.apps[app] ?? rules.limit };
  }

  /** The account, its limits, and what each app sent lately: never a text nor a whole number. */
  async smsSettings(messages: number): Promise<SmsSettings> {
    const [account, rules] = [await this.#smsAccount(), this.#smsRules()];
    const limit = rules?.limit ?? SMS_LIMIT;
    const apps = [];
    for (const { app, slug } of this.apps()) {
      const own = rules?.apps[app];
      const sent = await this.#appHost(this.#place().storage, app).smsLog(messages);
      if (own !== undefined || sent.messages.length > 0)
        apps.push({ app: slug, limit: own ?? limit, ...sent });
    }
    return {
      account: account === null ? null : { provider: account.provider, sender: account.sender },
      prefixes: rules?.prefixes ?? [],
      limit,
      apps,
      at: rules?.at ?? null,
      by: rules?.by ?? null,
    };
  }

  /** Has the apps send their text messages through `account`; null forgets it, not the limits. */
  async connectSms(account: SmsAccount | null, prefixes: string[], by: string): Promise<void> {
    if (account === null) {
      this.deleteSecret("", "", SMS_ACCOUNT);
      return;
    }
    await this.setSecret("", "", SMS_ACCOUNT, JSON.stringify(account), by);
    const { limit = SMS_LIMIT, apps = {} } = this.#smsRules() ?? {};
    this.#setSmsRules({ prefixes, limit, apps, at: new Date().toISOString(), by });
  }

  /**
   * What each app may send in a month, or this one alone; null goes back to what is set for all.
   * False when the app is not here, or no account was ever connected.
   */
  setSmsLimit(app: string | null, limit: number | null): boolean {
    const rules = this.#smsRules();
    if (rules === null) return false;
    if (app === null) {
      this.#setSmsRules({ ...rules, limit: limit ?? SMS_LIMIT });
      return true;
    }
    const row = this.apps().find((a) => a.app === app || a.slug === app);
    if (row === undefined) return false;
    const { [row.app]: _replaced, ...apps } = rules.apps;
    this.#setSmsRules({ ...rules, apps: limit === null ? apps : { ...apps, [row.app]: limit } });
    return true;
  }

  /** Sends one text message at once, for the owner who tries the account; why it did not leave. */
  async testSms(to: string): Promise<{ sent: boolean; reason: string | null }> {
    const route = await this.smsRoute("");
    if (route === null) return { sent: false, reason: "not_connected" };
    if (!route.prefixes.some((prefix) => to.startsWith(prefix)))
      return { sent: false, reason: "country_closed" };
    const text = "This is a test: the text messages of your apps leave from here.";
    const answer = await sendSms(this.smsAsk(), route.account, { to, text });
    return answer.taken ? { sent: true, reason: null } : { sent: false, reason: answer.reason };
  }

  /** The number a person proved; null when they gave none, or left. */
  phoneOf(person: string): string | null {
    const row = this.#rows("SELECT phone FROM person WHERE id = ? AND disabled = 0", person)[0];
    return row?.[0] == null ? null : String(row[0]);
  }

  /** Sends a code to the number a person gives as theirs; null once it left. */
  async givePhone(person: string, phone: string): Promise<PhoneRefusal | null> {
    const route = await this.smsRoute("");
    if (route === null) return "not_connected";
    if (!route.prefixes.some((prefix) => phone.startsWith(prefix))) return "country_closed";
    if (!this.#maySendCode(`phone:${person}`)) return "too_many";
    const code = randomDigits(SIGN_IN_CODE.digits);
    this.#rows(
      `INSERT OR REPLACE INTO phone_code (person, phone, code_sha256, expires) VALUES (?, ?, ?, ?)`,
      person,
      phone,
      sha256(code),
      nowSeconds() + SIGN_IN_CODE.seconds,
    );
    const text = `${code} is your code to receive the urgent messages of your apps here.`;
    const answer = await sendSms(this.smsAsk(), route.account, { to: phone, text });
    return answer.taken ? null : "not_sent";
  }

  /** Keeps the number once its code is given back: right, in time, within 5 tries. */
  provePhone(person: string, code: string): PhoneRefusal | null {
    const row = this.#rows(
      "SELECT code_sha256, expires, attempts, phone FROM phone_code WHERE person = ?",
      person,
    )[0];
    if (!row || Number(row[2]) >= SIGN_IN_CODE.attempts || nowSeconds() >= Number(row[1]))
      return "wrong_code";
    if (!sameText(String(row[0]), sha256(code.trim()))) {
      this.#rows("UPDATE phone_code SET attempts = attempts + 1 WHERE person = ?", person);
      return "wrong_code";
    }
    this.#rows("DELETE FROM phone_code WHERE person = ?", person);
    this.#rows("UPDATE person SET phone = ? WHERE id = ?", row[3], person);
    return null;
  }

  forgetPhone(person: string): void {
    this.#rows("DELETE FROM phone_code WHERE person = ?", person);
    this.#rows("UPDATE person SET phone = NULL WHERE id = ?", person);
  }

  /** A person's own number as their account shows it. */
  phoneShown(person: string): string | null {
    const phone = this.phoneOf(person);
    return phone === null ? null : maskedNumber(phone);
  }

  #senderOf(app: string): { sender?: MailSender } {
    const [row] = this.#rows("SELECT sender FROM sf_mail_sender WHERE app = ?", app);
    return row === undefined ? {} : { sender: JSON.parse(String(row[0])) as MailSender };
  }

  /** The mail server of the Organization an app writes through; undefined without the app. */
  mailSender(app: string): MailSender | null | undefined {
    const row = this.apps().find((a) => a.app === app || a.slug === app);
    return row === undefined ? undefined : (this.#senderOf(row.app).sender ?? null);
  }

  /**
   * Has an app write from an address of the Organization, through its own mail server; null for
   * the platform's address again, and the password is erased. False when the app is not here.
   */
  async setMailSender(
    app: string,
    given: (MailSender & { password: string }) | null,
    by: string,
  ): Promise<boolean> {
    const row = this.apps().find((a) => a.app === app || a.slug === app);
    if (row === undefined) return false;
    const { sql } = this.ctx.storage;
    if (given === null) {
      sql.exec("DELETE FROM sf_mail_sender WHERE app = ?", row.app);
      this.deleteSecret(row.app, "", MAIL_PASSWORD);
    } else {
      const { password, ...sender } = given;
      await this.setSecret(row.app, "", MAIL_PASSWORD, password, by);
      sql.exec(
        "INSERT OR REPLACE INTO sf_mail_sender (app, sender, updated, updated_by) VALUES (?, ?, ?, ?)",
        row.app,
        JSON.stringify(sender),
        nowSeconds(),
        by,
      );
    }
    const { sender = null } = this.#senderOf(row.app);
    await this.#appHost(this.#place().storage, row.app).setMailSender(sender);
    return true;
  }

  /**
   * Sends one mail of an app at once, to try its settings; null when the app is not here. From
   * the platform's address, only to someone of the Organization: a stranger never asked for it.
   */
  async testMail(app: string, to: string): Promise<MailTest | null> {
    const row = this.apps().find((a) => a.app === app || a.slug === app);
    if (row === undefined) return null;
    const { sender } = this.#senderOf(row.app);
    const refused = (reason: string): MailTest => ({
      from: sender?.email ?? null,
      sent: false,
      step: "recipient",
      reason,
    });
    if (sender === undefined && this.memberByEmail(to) === null)
      return refused(`${to} is not someone of the Organization.`);
    if (this.blockedMail([to.toLowerCase()]).length > 0)
      return refused(`${to} is blocked: a mail came back from it, or its owner complained.`);
    return await this.#appHost(this.#place().storage, row.app).testMail(to);
  }

  #quotasOf(app: string): AppQuotas {
    return this.#appHost(this.#place().storage, app) as unknown as AppQuotas;
  }

  #embedsOf(app: string): AppEmbeds {
    return this.#appHost(this.#place().storage, app) as unknown as AppEmbeds;
  }

  /**
   * The sites that may show the app in a frame, after replacing them if asked, for the owner of
   * the Organization at their terminal; null when the app is not here.
   */
  async appEmbeds(app: string, set?: string[]): Promise<{ sites: string[] } | null> {
    const row = this.apps().find((a) => a.app === app || a.slug === app);
    if (row === undefined) return null;
    const host = this.#embedsOf(row.app);
    const sites = set === undefined ? await host.embeds() : await host.setEmbeds(set);
    return sites === null ? null : { sites };
  }

  /**
   * What an app may use here, after setting one quota if asked, for the owner of the Organization
   * at their terminal (the deploy API checked who they are); null when the app is not here.
   */
  async appQuotas(
    app: string,
    set?: { name: QuotaName; limit: number | null },
  ): Promise<{ quotas: QuotaView[] } | { message: string } | null> {
    const row = this.apps().find((a) => a.app === app || a.slug === app);
    if (row === undefined) return null;
    const host = this.#quotasOf(row.app);
    if (set !== undefined) {
      const done = await host.setQuota(set.name, set.limit);
      if (!done.ok) return { message: done.message };
    }
    return { quotas: await host.quotas() };
  }

  /**
   * How long the tables of an app keep their rows, first set for one of them. When that would erase
   * rows the next night, `gone` says how many, and nothing is set unless `sure`.
   */
  async retention(
    app: string,
    set?: { table: string; days: number | null | "declared"; sure: boolean; by: string },
  ): Promise<{ tables: Retention[]; gone?: number } | { refused: string } | null> {
    const row = this.apps().find((a) => a.app === app || a.slug === app);
    if (row === undefined) return null;
    const host = this.#appHost(this.#place().storage, row.app);
    if (set === undefined) return { tables: await host.retention() };
    const { table, days, sure, by } = set;
    const gone = await host.setRetention(table, days, sure);
    if (gone === null)
      return { refused: `${row.app} says of no table \`${table}\` how long it keeps its rows.` };
    if (gone === 0 || sure)
      this.#history(row.app, [
        { at: rfc3339(Date.now()), action: "retention", version: "", table, days, by },
      ]);
    return { tables: await host.retention(), gone };
  }

  /** Those of `emails` (in lower case) that no app here writes to any more. */
  blockedMail(emails: string[]): string[] {
    const marks = emails.map(() => "?").join(", ");
    return this.#rows(`SELECT email FROM sf_mail_blocked WHERE email IN (${marks})`, ...emails).map(
      ([email]) => String(email),
    );
  }

  /** An address that does not exist, or whose owner reported a mail of `app` as spam. */
  blockMail(blocked: Omit<BlockedAddress, "at">): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO sf_mail_blocked (email, why, reason, app, at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (email) DO UPDATE SET why = excluded.why, reason = excluded.reason,
         app = excluded.app, at = excluded.at`,
      blocked.email,
      blocked.why,
      blocked.reason,
      blocked.app,
      Date.now(),
    );
  }

  /** The blocked addresses, latest first; `search`: only those that hold this text. */
  blockedAddresses(search: string, limit: number): BlockedAddress[] {
    return this.#rows(
      `SELECT email, why, reason, app, at FROM sf_mail_blocked WHERE instr(email, ?) > 0
       ORDER BY at DESC, email LIMIT ?`,
      search.toLowerCase(),
      limit,
    ).map(([email, why, reason, app, at]) => ({
      email: String(email),
      why: why as BlockedAddress["why"],
      reason: reason === null ? null : String(reason),
      app: String(app),
      at: Number(at),
    }));
  }

  /** Lets the apps write to an address again; false when it was not blocked. */
  unblockMail(email: string): boolean {
    const known = this.blockedMail([email.toLowerCase()]).length > 0;
    this.ctx.storage.sql.exec("DELETE FROM sf_mail_blocked WHERE email = ?", email.toLowerCase());
    return known;
  }

  /** Tells every admin that an app has used most of a quota, before anything is refused. */
  quotaNearlyUsed(app: string, name: QuotaName, used: number, limit: number): void {
    const row = this.apps().find((a) => a.app === app);
    if (row === undefined) return;
    // An inbox shows what comes from an app the person may open: admins open Administration.
    const from = this.apps().some((a) => a.app === "forgeron.admin") ? "forgeron.admin" : app;
    for (const person of this.people())
      if (!person.disabled && person.teams.includes(ADMIN_TEAM))
        void this.notify(from, {
          person: person.id,
          title: `The app ${row.slug} is close to its limit`,
          body: `${quotaText(name, used)} so far, and it may use ${quotaText(name, limit)}.`,
          link: null,
          by: null,
          tag: `quota.${name}`,
          message: null,
        });
  }

  /** An admin approves the version of `app` waiting for more access. */
  approveInstall(app: string, by: string): Promise<InstallResult> {
    return this.#installing(app, (installer, now) => installer.approve(by, this.#policy(), now));
  }

  /** An admin refuses the version of `app` waiting for more access. */
  declineInstall(app: string, by: string): Promise<InstallResult> {
    return this.#installing(app, async (installer, now) => {
      installer.decline(by, now);
      return { kind: "skipped" };
    });
  }

  /** Goes back to a kept version of `app` (C7 `rollback-request`). */
  rollbackInstall(
    app: string,
    to: string,
    restore: "code-only" | "before-migration" = "code-only",
  ): Promise<InstallResult> {
    return this.#installing(app, (installer, now) =>
      installer.rollback(to, restore, this.#policy(), now),
    );
  }

  /** Remembers a deploy of this Organization, for its console's Builds page to list. */
  recordDeploy(id: string, app: string): void {
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO sf_deploy (id, app, at) VALUES (?, ?, ?)",
      id,
      app,
      Date.now(),
    );
  }

  /** The latest deploys of this Organization, newest first. */
  deploys(limit = 30): { id: string; app: string; at: number }[] {
    return this.#rows(
      "SELECT id, app, at FROM sf_deploy ORDER BY at DESC, id DESC LIMIT ?",
      Math.min(Math.max(limit, 1), 100),
    ).map((r) => ({ id: String(r[0]), app: String(r[1]), at: Number(r[2]) }));
  }

  /** The versions of `app` this Organization keeps, and the one waiting. */
  // --- the Vault (vault.ts) ---

  /** The key of this Organization's Vault; throws when the platform has no root secret. */
  async #vaultKey(): Promise<{ key: CryptoKey; org: string }> {
    const root = this.env.SF_BACKUP_KEY;
    const org = this.#place().storage;
    if (root === undefined || org === "")
      throw new Error("vault_unavailable: The Vault is not set up on this server yet.");
    return { key: await vaultKey(root, org), org };
  }

  /** The secrets the live version of `app` declares, its own and each person's. */
  secretDeclarations(app: string): SecretDeclaration[] {
    const current = this.installState(app)?.current;
    if (!current) return [];
    if (current.secrets !== undefined) return current.secrets;
    // A version kept from before the Vault: names only.
    return current.resources
      .filter((r) => r.kind === "secret")
      .map((r) => ({ name: r.name, scope: r.scope ?? "app", why: "" }));
  }

  /** What is set for `app`: by person (empty for the app's own) then name; never a value. */
  secretsSet(app: string, person: string): Map<string, { updated: number; by: string }> {
    return new Map(
      this.#rows(
        "SELECT name, updated, updated_by FROM sf_vault WHERE app = ? AND person = ?",
        app,
        person,
      ).map((r) => [String(r[0]), { updated: Number(r[1]), by: String(r[2]) }]),
    );
  }

  /** Seals a value: the app's (`person` empty) or a person's. Returns when (seconds). */
  async setSecret(
    app: string,
    person: string,
    name: string,
    value: string,
    by: string,
  ): Promise<number> {
    const { key, org } = await this.#vaultKey();
    const sealed = await sealSecret(key, { org, app, person, name }, value);
    const at = nowSeconds();
    this.ctx.storage.sql.exec(
      `INSERT INTO sf_vault (app, person, name, sealed, updated, updated_by) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (app, person, name) DO UPDATE SET sealed = excluded.sealed,
         updated = excluded.updated, updated_by = excluded.updated_by`,
      app,
      person,
      name,
      sealed,
      at,
      by,
    );
    return at;
  }

  /** Removes a value; `false` when there was none. */
  deleteSecret(app: string, person: string, name: string): boolean {
    const had = this.#rows(
      "SELECT 1 FROM sf_vault WHERE app = ? AND person = ? AND name = ?",
      app,
      person,
      name,
    ).length;
    this.ctx.storage.sql.exec(
      "DELETE FROM sf_vault WHERE app = ? AND person = ? AND name = ?",
      app,
      person,
      name,
    );
    return had > 0;
  }

  /**
   * The value an App Host reads at `secret.get`: the app's own (`person` null) or that person's.
   * Undefined when it has none, or when it does not open (another key, a changed row).
   */
  async secretValue(app: string, name: string, person: string | null): Promise<string | undefined> {
    const row = this.#rows(
      "SELECT sealed FROM sf_vault WHERE app = ? AND person = ? AND name = ?",
      app,
      person ?? "",
      name,
    )[0];
    if (!row) return undefined;
    try {
      const { key, org } = await this.#vaultKey();
      const bytes = new Uint8Array(row[0] as ArrayBuffer);
      return await openSecret(key, { org, app, person: person ?? "", name }, bytes);
    } catch {
      return undefined;
    }
  }

  // --- the accounts the apps act with (host-core, accounts.ts) ---

  /** How the Organization calls a service that gives tokens. The tests answer it themselves. */
  protected outside(): Outside {
    return outsideFetch((url, init) => fetch(url, { ...init, cache: "no-store" }));
  }

  /** One for the life of this object: it holds the renewals under way. */
  #accountsBook: Accounts | undefined;
  #accounts(): Accounts {
    const { sql } = this.ctx.storage;
    return (this.#accountsBook ??= new Accounts({
      open: (app, person, name) => this.secretValue(app, name, person),
      keep: (app, person, name, value, by) => this.setSecret(app, person, name, value, by),
      forget: (app, person, name) => this.deleteSecret(app, person, name),
      known: (app) =>
        new Map(
          Array.from(this.secretsSet(app, ""), ([name, { updated, by }]) => [
            name,
            { at: new Date(updated * 1000).toISOString(), by },
          ]),
        ),
      declared: (app) => this.installState(app)?.current?.connectors ?? [],
      flows: {
        put: (state, flow, until) => {
          sql.exec("DELETE FROM sf_connect WHERE until < ?", Date.now());
          sql.exec(
            "INSERT INTO sf_connect (state, flow, until) VALUES (?, ?, ?)",
            state,
            flow,
            until,
          );
        },
        take: (state) => {
          const row = this.#rows("DELETE FROM sf_connect WHERE state = ? RETURNING flow", state)[0];
          return row === undefined ? null : String(row[0]);
        },
      },
      outside: this.outside(),
      now: () => Date.now(),
      random: randomToken,
      ownDomains: ownDomainsOf(this.env),
      callback: () => {
        const domains = domainsOf(this.env);
        const origin = domains === null ? "" : orgOrigin(this.#place().address, domains.domain);
        return `${origin}${CONNECTED_PATH}`;
      },
      agents: this.#agents,
    }));
  }

  /** An agent connects from the Organization's network, with the token an admin gave it. */
  override async fetch(request: Request): Promise<Response> {
    const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const name = token === undefined ? null : await this.#accounts().agentOf(token);
    if (name === null) return new Response("This token opens nothing here.", { status: 401 });
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response("An agent opens a WebSocket here.", { status: 426 });
    return this.#agents.accept(name);
  }

  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    this.#agents.receive(socket, message);
  }

  override webSocketClose(socket: WebSocket): void {
    this.#agents.gone(socket);
  }

  override webSocketError(socket: WebSocket): void {
    this.#agents.gone(socket);
  }

  /** A call of an app that one of the agents makes. */
  async callAgent(name: string, call: AgentCall): Promise<HostOutcome<object>> {
    try {
      return { ok: true, result: await this.#agents.call(name, call) };
    } catch (error) {
      if (Failure.is(error)) return { ok: false, error: error.error };
      throw error;
    }
  }

  /** What an App Host calls a connector with; null, it is not connected. */
  async connectionOf(
    app: string,
    name: string,
    person: string | null,
    stale?: string,
  ): Promise<HostOutcome<Connection | null>> {
    try {
      const found = await this.#accounts().connection(app, name, person, stale);
      return { ok: true, result: found ?? null };
    } catch (error) {
      if (Failure.is(error)) return { ok: false, error: error.error };
      throw error;
    }
  }

  /** Sends a person to connect their own account, for an app they may open. */
  async startConnecting(app: string, name: string, by: string, back: string): Promise<Started> {
    const own = this.#accounts();
    const asked = (await own.ofPerson(app, by)).some((c) => c.name === name);
    return asked
      ? own.start(app, name, { by, person: by, back })
      : { ok: false, why: "This app asks you for no such account." };
  }

  /** They come back from the service, with the Organization's session: they have to be the same. */
  async finishConnecting(query: string, orgToken: string | undefined): Promise<Finished> {
    const session =
      orgToken === undefined ? null : this.#orgSession("token_sha256", sha256(orgToken));
    const by = session === null || typeof session === "string" ? null : session.person;
    const done = await this.#accounts().finish(new URLSearchParams(query), by);
    if (done.ok) await this.#noteAccount(done.app, "account.connect", done.connector, by ?? "");
    return done;
  }

  async #noteAccount(app: string, op: string, name: string, person: string): Promise<void> {
    await this.#appHost(this.#place().storage, app)
      .note(op, name, person)
      .catch(() => {});
  }

  /** The accounts the apps `person` may open ask them for, connected or not. */
  async accountsOf(person: string) {
    const all = this.launcherOf(person).apps.map(async (app) =>
      (await this.#accounts().ofPerson(app.app, person)).map((c) => ({
        app: app.slug,
        appName: app.name,
        ...c,
      })),
    );
    return (await Promise.all(all)).flat();
  }

  /** A person takes their account back from the app at `slug`. */
  async disconnectOwn(person: string, slug: string, name: string): Promise<boolean> {
    const app = this.launcherOf(person).apps.find((a) => a.slug === slug);
    if (app === undefined || !this.#accounts().disconnect(app.app, name, person)) return false;
    await this.#noteAccount(app.app, "account.disconnect", name, person);
    return true;
  }

  /**
   * The Organization's AI: its settings and counts here, the keys of its sources in the Vault
   * under a label no app can have. `by`: who writes a key.
   */
  #ai(by = ""): AiBook {
    return new AiBook(
      durableSql(this.ctx.storage),
      {
        known: () => [...this.secretsSet(AI_LABEL, "").keys()],
        open: (source) => this.secretValue(AI_LABEL, source, null),
        set: async (source, key) => void (await this.setSecret(AI_LABEL, "", source, key, by)),
        delete: (source) => void this.deleteSecret(AI_LABEL, "", source),
      },
      { now: () => new Date().toISOString(), id: () => crypto.randomUUID(), anyAddress: false },
    );
  }

  /** What its owner reads and sets with `stackforge ai`. */
  aiOverview(month?: string): { settings: AiSettings; usage: AiUsageReport } {
    const book = this.#ai();
    return { settings: book.view(), usage: book.usage(month) };
  }

  /** Null once done, or why not. */
  async setAi(patch: AiSettingsPatch, by: string): Promise<{ message: string } | null> {
    try {
      await this.#ai(by).set(patch);
      return null;
    } catch (error) {
      if (error instanceof Failure) return { message: error.error.message };
      throw error;
    }
  }

  aiModels(): AiModelInfo[] {
    return this.#ai().models();
  }

  /** Counts a call of an app before it leaves, or says why it may not (a throw loses its code). */
  async aiReserve(request: AiRequest): Promise<HostOutcome<AiReservation>> {
    try {
      return { ok: true, result: await this.#ai().reserve(request) };
    } catch (error) {
      if (error instanceof Failure) return { ok: false, error: error.error };
      throw error;
    }
  }

  aiSettle(id: string, real: AiSpent): void {
    this.#ai().settle(id, real);
  }

  /** Leaves a notification of `app` in a person's inbox, and forgets the oldest past the bound. */
  async notify(app: string, n: OutgoingNotification): Promise<string> {
    const id = this.#rows(
      `INSERT INTO notification (person, app, tag, title, body, link, created, message, pushed, actor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      n.person,
      app,
      n.tag,
      n.title,
      n.body,
      n.link,
      nowSeconds(),
      n.message ?? null,
      n.push === undefined ? null : 1,
      n.by,
    )[0]?.[0];
    this.#rows(
      `DELETE FROM notification WHERE person = ?1 AND id <= (SELECT id FROM notification
       WHERE person = ?1 ORDER BY id DESC LIMIT 1 OFFSET ${INBOX_KEPT})`,
      n.person,
    );
    if (n.push !== undefined) {
      this.#pushes.queue(n.person, Number(id), n.push);
      await this.#ringForPushes();
    }
    return String(id);
  }

  /** The way to the push services of the browsers. */
  protected pushPost(): PushPost {
    return postPush;
  }

  async #pushKey(): Promise<PushKey> {
    const read = () => this.secretValue(PUSH_LABEL, "key", null);
    let kept = await read();
    if (kept === undefined)
      // Two pages may ask at once: a browser is bound to the key it was given.
      await this.ctx.blockConcurrencyWhile(async () => {
        kept = await read();
        if (kept !== undefined) return;
        kept = JSON.stringify(await newPushKey());
        await this.setSecret(PUSH_LABEL, "", "key", kept, "");
      });
    return JSON.parse(kept!) as PushKey;
  }

  /** The key a browser subscribes with (`applicationServerKey`), made the first time. */
  async pushPublicKey(): Promise<string> {
    return (await this.#pushKey()).public;
  }

  /** Sends the pushes that are due; nothing here stops the backup. */
  async #sendPushes(): Promise<void> {
    const due = this.#pushes.nextDue();
    if (due === null || due > Date.now()) return;
    try {
      await this.#pushes.sendDue(await this.#pushSender());
    } catch (error) {
      console.error(JSON.stringify({ push: "stopped", error: String(error) }));
      this.#pushes.postpone();
    }
  }

  async #pushSender(): Promise<PushSender> {
    const domains = domainsOf(this.env);
    if (domains === null) throw new Error("The Organizations have no domain here.");
    const names = new Map<string, Map<string, string>>();
    return {
      post: this.pushPost(),
      key: await this.#pushKey(),
      origin: orgOrigin(this.#place().address, domains.domain),
      appName: (person, app) => {
        let opens = names.get(person);
        if (opens === undefined) {
          const active = this.person(person)?.disabled === false;
          const apps = active ? this.launcherOf(person).apps : [];
          opens = new Map(apps.map((a) => [a.app, a.name]));
          names.set(person, opens);
        }
        return opens.get(app) ?? null;
      },
      off: (person, app, message) => this.#chosen("push", person, app, message) === "off",
    };
  }

  /** Adds the browser of this session, for its person; null when nobody is signed in. */
  addDevice(orgToken: string, label: string, target: PushTarget): string | null {
    const org = this.#orgSession("token_sha256", sha256(orgToken));
    return typeof org === "string" ? null : this.#pushes.add(org.person, org.id, label, target);
  }

  /** A browser that was added signs in anew: it is this session's, or nobody's. */
  deviceSignedIn(id: string, orgToken: string): void {
    const org = this.#orgSession("token_sha256", sha256(orgToken));
    if (typeof org !== "string") this.#pushes.signedIn(id, org.person, org.id);
  }

  devicesOf(person: string): Device[] {
    return this.#pushes.list(person);
  }

  /** Removes a device of the person, or hides what the pushes say on it; false when not theirs. */
  changeDevice(person: string, id: string, change: "delete" | "hide" | "show"): boolean {
    return change === "delete"
      ? this.#pushes.remove(person, id)
      : this.#pushes.hide(person, id, change === "hide");
  }

  /**
   * What a push opens: the app and the link of its notification, which is read then. Null when it
   * is gone, or not for the person of this session.
   */
  openPush(orgToken: string, id: number): { app: InstalledApp; link: string | null } | null {
    const org = this.#orgSession("token_sha256", sha256(orgToken));
    if (typeof org === "string") return null;
    const row = this.#rows(
      "SELECT app, link FROM notification WHERE id = ? AND person = ?",
      id,
      org.person,
    )[0];
    const app = this.launcherOf(org.person).apps.find((a) => a.app === row?.[0]);
    if (row === undefined || app === undefined) return null;
    this.markRead(org.person, id);
    return { app, link: row[1] as string | null };
  }

  /** What was chosen for the mail of a message, and whether the person saw its notification. */
  notice(
    app: string,
    person: string,
    { id, tag }: { id: string; tag: string | null },
  ): MessageNotice {
    const read = this.#rows(
      `SELECT 1 FROM notification WHERE person = ? AND app = ? AND message = ?
       AND read IS NOT NULL`,
      person,
      app,
      id,
    );
    return { mail: this.#chosen("mail", person, app, tag) ?? "wait", read: read.length > 0 };
  }

  /** What an admin imposes comes first, then the closest choice of the person. */
  #chosen<Kind extends keyof ChoiceKinds>(
    kind: Kind,
    person: string,
    app: string,
    message: string | null,
  ): ChoiceKinds[Kind] | undefined {
    return this.#rows(
      `SELECT ${kind} FROM message_${kind} WHERE person IN ('', ?1) AND app IN ('', ?2)
       AND message IN ('', ?3) ORDER BY person <> '', message = '', app = '' LIMIT 1`,
      person,
      app,
      message ?? "",
    )[0]?.[0] as ChoiceKinds[Kind] | undefined;
  }

  /**
   * What was chosen for the mails or the pushes of the messages: by the admins alone (`null`), or
   * by them and by this person, with the messages this person had lately.
   */
  #choices<Kind extends keyof ChoiceKinds>(
    kind: Kind,
    person: string | null,
  ): MessageChoices<Kind> {
    const slugs = new Map(this.apps().map((a) => [a.app, a.slug]));
    const opens =
      person === null ? null : new Set(this.launcherOf(person).apps.map(({ app }) => app));
    const shown = (app: string) => app === "" || (slugs.has(app) && opens?.has(app) !== false);
    const choices = this.#rows(
      `SELECT person, app, message, ${kind} FROM message_${kind} WHERE person IN ('', ?)
       ORDER BY 1, 2, 3`,
      person ?? "",
    )
      .filter(([, app]) => shown(String(app)))
      .map(([who, app, message, choice]) => ({
        app: slugs.get(String(app)) ?? null,
        message: message === "" ? null : String(message),
        choice: choice as ChoiceKinds[Kind],
        imposed: who === "",
      }));
    const messages = this.#rows(
      `SELECT DISTINCT app, tag FROM notification
       WHERE tag IS NOT NULL AND ${kind === "mail" ? "message" : "pushed"} IS NOT NULL
       AND (?1 IS NULL OR person = ?1) ORDER BY 1, 2`,
      person,
    )
      .filter(([app]) => shown(String(app)))
      .map(([app, message]) => ({ app: slugs.get(String(app))!, message: String(message) }));
    return { choices, messages };
  }

  mailChoices(person: string | null) {
    const { choices, messages } = this.#choices("mail", person);
    return { choices: choices.map(({ choice: mail, ...rest }) => ({ ...rest, mail })), messages };
  }

  pushChoices(person: string | null) {
    const { choices, messages } = this.#choices("push", person);
    return { choices: choices.map(({ choice: push, ...rest }) => ({ ...rest, push })), messages };
  }

  /**
   * Chooses when the mails of a message leave, or forgets it (`mail` null): for `person`, or for
   * everyone as an admin (`null`). `app` null is every app, `message` null every message of it.
   * False when the app is not here, or not theirs.
   */
  chooseMail(
    person: string | null,
    { mail, ...of }: { app: string | null; message: string | null; mail: MailChoice | null },
  ): boolean {
    return this.#choose("mail", person, of, mail);
  }

  /** The same, for whether the devices show the pushes of a message. */
  choosePush(
    person: string | null,
    { push, ...of }: { app: string | null; message: string | null; push: "on" | "off" | null },
  ): boolean {
    return this.#choose("push", person, of, push);
  }

  #choose<Kind extends keyof ChoiceKinds>(
    kind: Kind,
    person: string | null,
    { app, message }: { app: string | null; message: string | null },
    choice: ChoiceKinds[Kind] | null,
  ): boolean {
    const apps = person === null ? this.apps() : this.launcherOf(person).apps;
    const id = app === null ? "" : apps.find((a) => a.app === app || a.slug === app)?.app;
    if (id === undefined || (app === null && message !== null)) return false;
    const key = [person ?? "", id, message ?? ""];
    if (choice === null)
      this.#rows(
        `DELETE FROM message_${kind} WHERE person = ? AND app = ? AND message = ?`,
        ...key,
      );
    else
      this.#rows(
        `INSERT OR REPLACE INTO message_${kind} (person, app, message, ${kind}) VALUES (?, ?, ?, ?)`,
        ...key,
        choice,
      );
    return true;
  }

  /** A person's inbox, newest first: what the apps they may open now sent them. */
  inboxOf(person: string, before: number | null): Inbox {
    const apps = new Map(this.launcherOf(person).apps.map((a) => [a.app, a]));
    const open = JSON.stringify([...apps.keys()]);
    const mine = "person = ? AND app IN (SELECT value FROM json_each(?))";
    const rows = this.#rows(
      `SELECT id, app, title, body, link, created, read, tag, actor,
         (SELECT name FROM person WHERE id = notification.actor) FROM notification
       WHERE ${mine} AND id < ? ORDER BY id DESC LIMIT ${INBOX_PAGE + 1}`,
      person,
      open,
      before ?? Number.MAX_SAFE_INTEGER,
    );
    const unread = this.#rows(
      `SELECT count(*) FROM notification WHERE ${mine} AND read IS NULL`,
      person,
      open,
    )[0]?.[0];
    const entries = rows
      .slice(0, INBOX_PAGE)
      .map(([id, app, title, body, link, created, read, tag, actor, name]) => ({
        id: String(id),
        app: apps.get(String(app))!,
        title: String(title),
        body: body as string | null,
        link: link as string | null,
        by: actor === null ? null : { id: String(actor), name: name as string | null },
        tag: tag as string | null,
        at: Number(created),
        read: read !== null,
      }));
    return {
      unread: Number(unread ?? 0),
      entries,
      next: rows.length > INBOX_PAGE ? (entries.at(-1)?.id ?? null) : null,
    };
  }

  /** The names of these people, those the directory knows. */
  namesOf(people: string[]): Record<string, string | null> {
    return Object.fromEntries(
      this.#rows(
        "SELECT id, name FROM person WHERE id IN (SELECT value FROM json_each(?))",
        JSON.stringify(people),
      ).map(([id, name]) => [String(id), name as string | null]),
    );
  }

  /** Puts one notification of the person's back among the unread; false when it is not theirs. */
  markUnread(person: string, id: number): boolean {
    return (
      this.#rows(
        "UPDATE notification SET read = NULL WHERE person = ? AND id = ? RETURNING id",
        person,
        id,
      ).length > 0
    );
  }

  /** Marks one notification of the person's read, or all of them (`null`); false when it is not theirs. */
  markRead(person: string, id: number | null): boolean {
    if (id === null) {
      this.#rows(
        "UPDATE notification SET read = ? WHERE person = ? AND read IS NULL",
        nowSeconds(),
        person,
      );
      return true;
    }
    return (
      this.#rows(
        "UPDATE notification SET read = coalesce(read, ?) WHERE person = ? AND id = ? RETURNING id",
        nowSeconds(),
        person,
        id,
      ).length > 0
    );
  }

  /** The person secrets of the apps `person` may open, set or not, for their account. */
  personSecretsOf(person: string): PersonSecret[] {
    const out: PersonSecret[] = [];
    for (const app of this.launcherOf(person).apps) {
      const set = this.secretsSet(app.app, person);
      for (const d of this.secretDeclarations(app.app).filter((d) => d.scope === "person")) {
        const given = set.get(d.name);
        out.push({
          app: app.slug,
          appName: app.name,
          name: d.name,
          label: d.label ?? d.name,
          help: d.help ?? null,
          why: d.why,
          kind: d.kind ?? null,
          set: given !== undefined,
          updatedAt: given === undefined ? null : new Date(given.updated * 1000).toISOString(),
        });
      }
    }
    return out;
  }

  /**
   * A person sets (`value`) or removes (`null`) their own secret of an app they may open that
   * declares it, at its address `slug`. Written to that app's audit log, never the value.
   */
  async setOwnSecret(
    person: string,
    slug: string,
    name: string,
    value: string | null,
  ): Promise<boolean> {
    const app = this.launcherOf(person).apps.find((a) => a.slug === slug);
    if (!app) return false;
    const declared = this.secretDeclarations(app.app).some(
      (d) => d.scope === "person" && d.name === name,
    );
    if (!declared) return false;
    if (value === null) this.deleteSecret(app.app, person, name);
    else await this.setSecret(app.app, person, name, value, person);
    const org = this.#place().storage;
    await this.#appHost(org, app.app)
      .note(value === null ? "account.secrets.delete" : "account.secrets.set", name, person)
      .catch(() => {});
    return true;
  }

  installState(app: string): InstallState | null {
    const row = this.#rows("SELECT state FROM sf_install WHERE app = ?", app)[0];
    return row ? (JSON.parse(String(row[0])) as InstallState) : null;
  }

  /** What happened to `app`'s versions, oldest first. */
  installHistory(app: string): HistoryEntry[] {
    return this.#rows("SELECT entry FROM sf_install_history WHERE app = ? ORDER BY seq", app).map(
      (r) => JSON.parse(String(r[0])) as HistoryEntry,
    );
  }

  // --- signing in (C10): a code by mail, a passkey ---

  /**
   * The person of a session token, for the sign-in's own pages, and how many passkeys they have
   * for this address (`rpId`); `null` when the token does not hold.
   */
  whoIs(
    orgToken: string,
    rpId: string,
  ): { person: string; name: string; email: string; passkeys: number } | null {
    const org = this.#orgSession("token_sha256", sha256(orgToken));
    if (typeof org === "string") return null;
    const row = this.#rows("SELECT name, email FROM person WHERE id = ?", org.person)[0];
    const passkeys = this.#rows(
      "SELECT COUNT(*) FROM sf_passkey WHERE person = ? AND (rp IS NULL OR rp = ?)",
      org.person,
      rpId,
    )[0];
    return {
      person: org.person,
      name: String(row?.[0] ?? ""),
      email: String(row?.[1] ?? ""),
      passkeys: Number(passkeys?.[0] ?? 0),
    };
  }

  /** Counts one more code to an address or a phone; false past those of an hour. */
  #maySendCode(address: string): boolean {
    const now = nowSeconds();
    const rate = this.#rows(
      "SELECT window_start, sent FROM sign_in_rate WHERE email = ?",
      address,
    )[0];
    const current = rate && now < Number(rate[0]) + SIGN_IN_CODE.window;
    const start = current ? Number(rate[0]) : now;
    const sent = current ? Number(rate[1]) : 0;
    if (sent >= SIGN_IN_CODE.perHour) return false;
    this.ctx.storage.sql.exec(
      `INSERT INTO sign_in_rate (email, window_start, sent) VALUES (?, ?, ?)
       ON CONFLICT (email) DO UPDATE SET window_start = excluded.window_start, sent = excluded.sent`,
      address,
      start,
      sent + 1,
    );
    return true;
  }

  /**
   * A code for an address, to send by mail. `null` when nothing is to be sent: nobody active has
   * this address, or it got too many codes this hour. The page says the same either way, so it
   * never tells who is a member.
   */
  requestCode(email: string): { to: string; name: string; code: string } | null {
    const person = this.#personByEmail(normalizeEmail(email));
    if (!person || person.disabled) return null;
    // Where the company's account is required, an admin's other way in is a passkey.
    if (this.#company().declared()?.required) return null;
    const address = normalizeEmail(email);
    const now = nowSeconds();
    if (!this.#maySendCode(address)) return null;
    const code = randomDigits(SIGN_IN_CODE.digits);
    // A new code replaces the last one.
    this.ctx.storage.sql.exec(
      `INSERT INTO sign_in_code (email, code_sha256, expires, attempts) VALUES (?, ?, ?, 0)
       ON CONFLICT (email) DO UPDATE SET code_sha256 = excluded.code_sha256,
         expires = excluded.expires, attempts = 0`,
      address,
      sha256(code),
      now + SIGN_IN_CODE.seconds,
    );
    return { to: address, name: person.name, code };
  }

  /** Signs in with the code sent by mail: right, in time, within 5 tries, once. */
  signInWithCode(email: string, code: string): Opened | { ok: false; reason: SignInRefusal } {
    const address = normalizeEmail(email);
    const row = this.#rows(
      "SELECT code_sha256, expires, attempts FROM sign_in_code WHERE email = ?",
      address,
    )[0];
    const wrong = { ok: false as const, reason: "wrong_code" as const };
    if (!row || Number(row[2]) >= SIGN_IN_CODE.attempts || nowSeconds() >= Number(row[1]))
      return wrong;
    if (!sameText(String(row[0]), sha256(code.trim()))) {
      this.ctx.storage.sql.exec(
        "UPDATE sign_in_code SET attempts = attempts + 1 WHERE email = ?",
        address,
      );
      return wrong;
    }
    // Used up: the code is gone; the hourly count stays in sign_in_rate.
    this.ctx.storage.sql.exec("DELETE FROM sign_in_code WHERE email = ?", address);
    const person = this.#personByEmail(address);
    if (!person || person.disabled || this.#company().declared()?.required) return wrong;
    const opened = this.#open(person.id, "email_code");
    return { ok: true, token: opened.token, expires: opened.expires };
  }

  /** `signed`: what an answer says, whose digest is then the challenge. */
  #challenge(
    purpose: Ceremony,
    session: string | null,
    challenge = toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    signed: string | null = null,
  ): string {
    this.ctx.storage.sql.exec("DELETE FROM sf_challenge WHERE expires <= ?", nowSeconds());
    this.ctx.storage.sql.exec(
      "INSERT INTO sf_challenge (challenge, purpose, session, expires, signed) VALUES (?, ?, ?, ?, ?)",
      sha256(challenge),
      purpose,
      session,
      nowSeconds() + CHALLENGE_SECONDS,
      signed,
    );
    return challenge;
  }

  /** Takes a challenge back, once: the session it was given to, or `null` when it is not one. */
  #redeem(
    clientDataJSON: string,
    purpose: Ceremony,
  ): { challenge: string; session: string | null; signed: string | null } | null {
    const raw = fromBase64Url(clientDataJSON);
    if (!raw) return null;
    let challenge: unknown;
    try {
      challenge = (JSON.parse(new TextDecoder().decode(raw)) as { challenge?: unknown }).challenge;
    } catch {
      return null;
    }
    if (typeof challenge !== "string") return null;
    const hash = sha256(challenge);
    const row = this.#rows(
      "SELECT purpose, session, expires, signed FROM sf_challenge WHERE challenge = ?",
      hash,
    )[0];
    this.ctx.storage.sql.exec("DELETE FROM sf_challenge WHERE challenge = ?", hash);
    if (!row || row[0] !== purpose || Number(row[2]) <= nowSeconds()) return null;
    const text = (cell: unknown) => (cell === null ? null : String(cell));
    return { challenge, session: text(row[1]), signed: text(row[3]) };
  }

  /** Options to sign in with a passkey: any passkey of the Organization may answer. */
  signInOptions(): PasskeyOptions {
    return { challenge: this.#challenge("sign-in", null), algorithms: ALGORITHMS };
  }

  /** Options to add a passkey, for the person of an Organization session. */
  registerOptions(orgToken: string): PasskeyOptions | null {
    const org = this.#orgSession("token_sha256", sha256(orgToken));
    if (typeof org === "string") return null;
    const row = this.#rows("SELECT name, email FROM person WHERE id = ?", org.person)[0];
    return {
      challenge: this.#challenge("register", org.id),
      user: {
        id: toBase64Url(new TextEncoder().encode(org.person)),
        name: String(row?.[1] ?? ""),
        displayName: String(row?.[0] ?? ""),
      },
      exclude: this.#rows("SELECT id FROM sf_passkey WHERE person = ?", org.person).map((r) =>
        String(r[0]),
      ),
      algorithms: ALGORITHMS,
    };
  }

  /** Adds a passkey to the person of the session that asked for the options. */
  async registerPasskey(
    orgToken: string,
    credential: RegistrationResponse,
    at: RelyingParty,
  ): Promise<{ ok: true } | { ok: false; reason: SignInRefusal | Refusal }> {
    const org = this.#orgSession("token_sha256", sha256(orgToken));
    if (typeof org === "string") return { ok: false, reason: org };
    const taken = this.#redeem(credential?.response?.clientDataJSON ?? "", "register");
    if (!taken || taken.session !== org.id) return { ok: false, reason: "wrong_challenge" };
    const checked = await verifyRegistration(credential, { ...at, challenge: taken.challenge });
    if (!checked.ok) return checked;
    const { id, alg, jwk, counter } = checked.passkey;
    if (this.#rows("SELECT 1 FROM sf_passkey WHERE id = ?", id).length > 0)
      return { ok: false, reason: "malformed" };
    this.ctx.storage.sql.exec(
      `INSERT INTO sf_passkey (id, person, alg, jwk, counter, created, rp)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      org.person,
      alg,
      JSON.stringify(jwk),
      counter,
      nowSeconds(),
      at.rpId,
    );
    return { ok: true };
  }

  /** Signs in with a passkey the person registered. */
  async signInWithPasskey(
    credential: AssertionResponse,
    at: RelyingParty,
  ): Promise<Opened | { ok: false; reason: SignInRefusal }> {
    const taken = this.#redeem(credential?.response?.clientDataJSON ?? "", "sign-in");
    if (!taken) return { ok: false, reason: "wrong_challenge" };
    const row = this.#rows(
      `SELECT k.person, k.alg, k.jwk, k.counter FROM sf_passkey k
       JOIN person p ON p.id = k.person WHERE k.id = ? AND p.disabled = 0`,
      String(credential?.id ?? ""),
    )[0];
    if (!row) return { ok: false, reason: "unknown_passkey" };
    const checked = await this.#checkPasskey(credential, row, {
      ...at,
      challenge: taken.challenge,
    });
    if (!checked.ok) return checked;
    if (this.#companyOnly(String(row[0]))) return { ok: false, reason: "company_only" };
    const opened = this.#open(String(row[0]), "passkey");
    return { ok: true, token: opened.token, expires: opened.expires };
  }

  /** Checks what a passkey signed; `row`: its person, algorithm, key and counter. */
  async #checkPasskey(
    credential: AssertionResponse,
    row: unknown[],
    expected: RelyingParty & { challenge: string },
  ): Promise<{ ok: true; passkey: StoredPasskey } | { ok: false; reason: PasskeyRefusal }> {
    const passkey: StoredPasskey = {
      id: String(credential.id),
      alg: Number(row[1]) as StoredPasskey["alg"],
      jwk: JSON.parse(String(row[2])) as JsonWebKey,
      counter: Number(row[3]),
    };
    const checked = await verifyAssertion(credential, passkey, expected);
    if (!checked.ok) return checked;
    this.ctx.storage.sql.exec(
      "UPDATE sf_passkey SET counter = ?, used = ? WHERE id = ?",
      checked.counter,
      nowSeconds(),
      passkey.id,
    );
    return { ok: true, passkey };
  }

  // --- approvals: an answer signed with a passkey, out of reach of the app that asks ---

  /** An App Host, for the approvals of its app. */
  #approvalsIn(app: string): Pick<AppHostObject, "approvalFor"> {
    const host: unknown = this.#appHost(this.#place().storage, app);
    return host as Pick<AppHostObject, "approvalFor">;
  }

  /** The approval of an app (by its address) that waits for a person. */
  async #asked(person: string, slug: string, run: string, step: string) {
    const installed = this.appAt(slug);
    if (installed === null) return null;
    const reply = await this.#approvalsIn(installed.app).approvalFor(person, null);
    if (!reply.ok) return null;
    const { approvals } = reply.result as OpResult<"approval.list">;
    const asked = approvals.find((a) => a.run === run && a.step === step);
    return asked === undefined ? null : { ...asked, app: installed.app };
  }

  /** The approval that waits for the person of an Organization session, for the page to show. */
  async approvalOf(
    orgToken: string,
    slug: string,
    run: string,
    step: string,
  ): Promise<AskedApproval | null> {
    const org = this.#orgSession("token_sha256", sha256(orgToken));
    const asked = typeof org === "string" ? null : await this.#asked(org.person, slug, run, step);
    if (asked === null) return null;
    const row = this.#rows("SELECT state FROM sf_install WHERE app = ?", asked.app)[0];
    const state = row === undefined ? null : (JSON.parse(String(row[0])) as InstallState);
    return {
      app: slug,
      appName: state?.current?.about?.name || slug,
      run,
      step,
      title: asked.title,
      show: Object.entries(asked.show).map(([label, value]) => ({
        label,
        value: JSON.stringify(value),
      })),
    };
  }

  /**
   * Options to sign an answer: the challenge is the digest of what the person reads and says, so
   * the signature is worth for that alone.
   */
  async approvalOptions(
    orgToken: string,
    { app, run, step, approved }: { app: string; run: string; step: string; approved: boolean },
    at: RelyingParty,
  ): Promise<PasskeyOptions | null> {
    const org = this.#orgSession("token_sha256", sha256(orgToken));
    if (typeof org === "string") return null;
    const asked = await this.#asked(org.person, app, run, step);
    if (asked === null) return null;
    const signed = JSON.stringify({
      format: "stackforge.approval-answer/1",
      origin: at.origin,
      person: org.person,
      app,
      run,
      step,
      title: asked.title,
      show: asked.show,
      approved,
      nonce: randomToken(),
    });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signed));
    return {
      challenge: this.#challenge("approve", org.id, toBase64Url(new Uint8Array(digest)), signed),
      allow: this.#rows(
        "SELECT id FROM sf_passkey WHERE person = ? AND (rp IS NULL OR rp = ?)",
        org.person,
        at.rpId,
      ).map((row) => String(row[0])),
      algorithms: ALGORITHMS,
    };
  }

  /** The answer of the person of the session, once their passkey signed it. */
  async signApproval(
    orgToken: string,
    credential: AssertionResponse,
    at: RelyingParty,
  ): Promise<{ ok: true } | { ok: false; reason: SignInRefusal | Refusal | "refused" }> {
    const org = this.#orgSession("token_sha256", sha256(orgToken));
    if (typeof org === "string") return { ok: false, reason: org };
    const taken = this.#redeem(credential?.response?.clientDataJSON ?? "", "approve");
    if (!taken || taken.session !== org.id || taken.signed === null)
      return { ok: false, reason: "wrong_challenge" };
    const row = this.#rows(
      "SELECT person, alg, jwk, counter FROM sf_passkey WHERE id = ? AND person = ?",
      String(credential?.id ?? ""),
      org.person,
    )[0];
    if (!row) return { ok: false, reason: "unknown_passkey" };
    const checked = await this.#checkPasskey(credential, row, {
      ...at,
      challenge: taken.challenge,
    });
    if (!checked.ok) return checked;
    const { app, run, step, approved } = JSON.parse(taken.signed) as {
      app: string;
      run: string;
      step: string;
      approved: boolean;
    };
    const installed = this.appAt(app);
    if (installed === null) return { ok: false, reason: "refused" };
    const { alg, jwk } = checked.passkey;
    const { clientDataJSON, authenticatorData, signature } = credential.response;
    const reply = await this.#approvalsIn(installed.app).approvalFor(org.person, {
      args: { run, step, approved },
      // All it takes to check it again, even once the passkey is gone.
      signature: JSON.stringify({
        signed: taken.signed,
        passkey: { id: checked.passkey.id, alg, jwk },
        clientDataJSON,
        authenticatorData,
        signature,
      }),
    });
    return reply.ok ? { ok: true } : { ok: false, reason: "refused" };
  }

  /** Signs out from an app's address: its Organization session ends, so every app session. */
  signOutFromApp(appToken: string, app: string): void {
    const row = this.#rows(
      "SELECT org_session FROM app_session WHERE token_sha256 = ? AND app = ?",
      sha256(appToken),
      app,
    )[0];
    if (row) this.endSession({ session: String(row[0]) });
  }
}

/** `n` digits, each as likely as the others (no modulo bias). */
function randomDigits(n: number): string {
  let out = "";
  while (out.length < n) {
    for (const byte of crypto.getRandomValues(new Uint8Array(n))) {
      if (byte < 250 && out.length < n) out += String(byte % 10);
    }
  }
  return out;
}

/** 32 random bytes in base64url: a session, app session, handshake or invitation token. */
function randomToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** An address as the directory compares it: trimmed, lowercase (sf-core::access). */
function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function personRow(row: unknown[]): Omit<PersonRow, "teams"> {
  const text = (v: unknown) => (v === null || v === undefined ? null : String(v));
  return {
    id: String(row[0]),
    kind: row[1] === "guest" ? "guest" : "member",
    email: String(row[2]),
    name: text(row[3]),
    locale: text(row[4]),
    timeZone: text(row[5]),
    disabled: Number(row[6]) === 1,
  };
}

interface Invitation {
  email: string;
  expires: number;
  accepted: boolean;
  revoked: boolean;
}

/** Why the person who proved `email` at `now` may not accept an invitation; `null` when they may. */
function invitationRefusal(
  invitation: Invitation,
  email: string,
  now: number,
): InvitationRefusal | null {
  if (invitation.accepted) return "already_accepted";
  if (invitation.revoked) return "revoked";
  if (now >= invitation.expires) return "expired";
  if (normalizeEmail(email) !== invitation.email) return "other_address";
  return null;
}

/** Compares two digests without stopping at the first difference. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The bridges a release consumes. */
const consumesOf = (release: { bridges: unknown }): Record<string, ConsumedBridge> =>
  (release.bridges as { consumes?: Record<string, ConsumedBridge> } | null)?.consumes ?? {};

/** The bridges a release consumes and the events it publishes, as a HostSetup takes them. */
function bridgesOf(release: {
  bridges: unknown;
}): Partial<Pick<HostSetup, "bridges" | "publishes">> {
  const bridges = consumesOf(release);
  const provides = (release.bridges as { provides?: ProvidedBridges } | null)?.provides ?? {};
  const publishes = Object.keys(provides).filter((name) => provides[name]?.event !== undefined);
  return {
    ...(Object.keys(bridges).length > 0 ? { bridges } : {}),
    ...(publishes.length > 0 ? { publishes } : {}),
  };
}
