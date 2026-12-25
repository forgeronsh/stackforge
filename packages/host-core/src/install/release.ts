/**
 * What an installer reads of a received bundle: its digest, its manifest, its migrations, and
 * the host setup it asks for. The same reading as sf-install's `release::parse` and sf-serve's
 * `AppBundle::read`.
 */
import type { ConnectorDeclaration } from "../connectors.ts";
import type { EnclaveRequest } from "../enclave.ts";
import { declaredSettings, type DeclaredSettings } from "../settings.ts";
import {
  BUNDLE_INDEX,
  BundleSchema,
  bundleContentProblems,
  bundleDigest,
} from "@stackforge/contracts/bundle";

import {
  MailTriggerSchema,
  WebhookSchema,
  type MailTrigger,
  type Compute,
  type GuestRules,
  GuestsSchema,
  type Webhook,
} from "@stackforge/contracts/manifest";
import type { RealtimeChannelRule } from "@stackforge/contracts/realtime";

import type { HistoryRules } from "../history.ts";
import type { RetainRules } from "../retention.ts";
import { NIGHTLY_CRON, type CronJob } from "../state.ts";
import type { InstallRefusal } from "./seal.ts";

/** The comment that marks a migration as destructive on purpose (sf-migrate). */
export const DESTRUCTIVE_MARK = "-- stackforge: destructive";

/** A migration as the install state keeps it: its file name, its digest and its text. */
export interface Migration {
  name: string;
  digest: string;
  sql: string;
}

/** A resource the host gives the app, as host-api/1's setup lists it. */
export interface DeclaredResource {
  kind:
    | "database"
    | "kv"
    | "blob"
    | "queue"
    | "job"
    | "schedule"
    | "secret"
    | "realtime"
    | "connector";
  name: string;
  /**
   * A secret each person gives their own value of (`resources.personSecrets`), or a connector
   * each person connects an account of their own to (`delegated`).
   */
  scope?: "person";
}

/** A secret the manifest declares, with what the Vault's screens show of it. */
export interface SecretDeclaration {
  name: string;
  /** The app's, set by an admin; or each person's own. */
  scope: "app" | "person";
  why: string;
  /** For a person secret: the label of its field, a help line, the kind of value. */
  label?: string;
  help?: string;
  kind?: string;
}

export interface Parsed {
  /** `sha256:` of bundle.json in canonical form: what its seals sign. */
  digest: string;
  appId: string;
  version: string;
  manifest: Record<string, unknown>;
  migrations: Migration[];
  /** The manifest's permissions, by id, with what each declares. */
  permissions: Record<string, unknown>;
  bridges: unknown;
  resources: DeclaredResource[];
  crons: CronJob[];
  webhooks: Record<string, Webhook>;
  leaving: string[];
  mail: Record<string, MailTrigger>;
  /** Who may become a guest of the app, and how long they stay; absent, it has none. */
  guests?: GuestRules;
  secrets: SecretDeclaration[];
  connectors: ConnectorDeclaration[];
  /** Its Enclave fields (`data` of the manifest); absent, it has none. */
  enclave?: EnclaveRequest[];
  /** Its settings and flags; absent, it has none. */
  settings?: DeclaredSettings;
  /** The realtime channels the manifest declares, by name (`resources.realtime`). */
  realtime: Record<string, RealtimeChannelRule>;
  /** The heavy work it asks for (`resources.computes`), by name; absent, it has none. */
  computes?: Record<string, Compute>;
}

/** The name the host gives the app's single database, kv, blob store and queue. */
const SINGLE = "main";

const decoder = new TextDecoder();

export const objectOr = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Checks the files against bundle.json (C1) and reads the rest. A broken bundle is SF6003. */
export async function parseRelease(
  files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
): Promise<{ ok: true; release: Parsed } | ({ ok: false } & InstallRefusal)> {
  const broken = (message: string) => ({ ok: false as const, code: "SF6003", message });
  let index: unknown;
  try {
    index = JSON.parse(decoder.decode(files.get(BUNDLE_INDEX) ?? new Uint8Array()));
  } catch {
    return broken("The bundle cannot be read.");
  }
  const bundle = BundleSchema.safeParse(index);
  if (!bundle.success) return broken("The bundle cannot be read.");
  if ((await bundleContentProblems(bundle.data, files)).length > 0)
    return broken("The bundle does not match its index: it was altered or is incomplete.");
  if (bundle.data.kind !== "app")
    return { ok: false, code: "SF7009", message: "Only an app bundle installs on a server." };
  let manifest: Record<string, unknown>;
  try {
    manifest = objectOr(JSON.parse(decoder.decode(files.get("manifest.json"))));
  } catch {
    return broken("manifest.json is not valid JSON.");
  }
  const app = objectOr(manifest.app);
  if (typeof app.id !== "string") return broken("manifest.json has no app.id.");
  if (typeof app.version !== "string") return broken("manifest.json has no app.version.");
  const migrations = bundle.data.files
    .filter((f) => f.path.startsWith("migrations/"))
    .map((f) => ({
      name: f.path.slice("migrations/".length),
      digest: f.digest,
      sql: decoder.decode(files.get(f.path)),
    }));
  return {
    ok: true,
    release: {
      digest: await bundleDigest(bundle.data),
      appId: app.id,
      version: app.version,
      manifest,
      migrations,
      permissions: objectOr(manifest.permissions),
      bridges: manifest.bridges ?? null,
      ...resourcesOf(manifest),
      webhooks: webhooksOf(manifest),
      leaving: leavingOf(manifest),
      mail: mailOf(manifest),
      ...guestsOf(manifest),
      ...computesOf(manifest),
      ...(Array.isArray(manifest.data) && manifest.data.length > 0
        ? { enclave: manifest.data as EnclaveRequest[] }
        : {}),
      ...((manifest.settings ?? manifest.flags) === undefined
        ? {}
        : { settings: declaredSettings(manifest) }),
    },
  };
}

/**
 * The resources a manifest declares (C2): one database, which every app has, kv, blob store and
 * queue at most, each named `main`; schedules and
 * secrets by their names; every cron, schedule, workflow and queue is a job.
 */
function resourcesOf(manifest: Record<string, unknown>): {
  resources: DeclaredResource[];
  crons: CronJob[];
  secrets: SecretDeclaration[];
  connectors: ConnectorDeclaration[];
  realtime: Record<string, RealtimeChannelRule>;
} {
  const declared = objectOr(manifest.resources);
  const has = (key: string) => declared[key] !== undefined && declared[key] !== null;
  const resources: DeclaredResource[] = [];
  // Every app has it, declared or not: the host keeps the app's runs there.
  resources.push({ kind: "database", name: SINGLE });
  if (has("kv")) resources.push({ kind: "kv", name: SINGLE });
  if (has("blob")) resources.push({ kind: "blob", name: SINGLE });
  // A handler of mode `queue` waits in the app's queue, which the manifest then need not declare.
  const handlers = Object.values(objectOr(objectOr(manifest.events).handlers));
  if (has("queue") || handlers.some((h) => objectOr(h).mode === "queue"))
    resources.push({ kind: "queue", name: SINGLE }, { kind: "job", name: SINGLE });
  for (const name of Object.keys(objectOr(declared.schedules)))
    resources.push({ kind: "schedule", name }, { kind: "job", name });
  for (const name of Object.keys(objectOr(declared.workflows)))
    resources.push({ kind: "job", name });
  const secrets: SecretDeclaration[] = [];
  const text = (o: Record<string, unknown>, key: string) =>
    typeof o[key] === "string" ? { [key]: o[key] as string } : {};
  for (const [name, value] of Object.entries(objectOr(declared.secrets))) {
    resources.push({ kind: "secret", name });
    const d = objectOr(value);
    secrets.push({ name, scope: "app", why: typeof d.why === "string" ? d.why : "" });
  }
  for (const [name, value] of Object.entries(objectOr(declared.personSecrets))) {
    resources.push({ kind: "secret", name, scope: "person" });
    const d = objectOr(value);
    secrets.push({
      name,
      scope: "person",
      why: typeof d.why === "string" ? d.why : "",
      ...text(d, "label"),
      ...text(d, "help"),
      ...text(d, "kind"),
    });
  }
  for (const name of Object.keys(objectOr(declared.realtime)))
    resources.push({ kind: "realtime", name });
  const connectors: ConnectorDeclaration[] = [];
  for (const [name, value] of Object.entries(objectOr(manifest.connectors))) {
    const { type, why, mode, scopes, write } = objectOr(value);
    const delegated = mode === "delegated";
    resources.push({
      kind: "connector",
      name,
      ...(delegated ? { scope: "person" as const } : {}),
      ...(write === true ? { write } : {}),
    });
    connectors.push({
      name,
      type: String(type),
      why: typeof why === "string" ? why : "",
      mode: delegated ? "delegated" : "application",
      scopes: Array.isArray(scopes) ? scopes.map(String) : [],
      ...(write === true ? { write } : {}),
    });
  }
  const crons: CronJob[] = [];
  for (const [name, job] of Object.entries(objectOr(manifest.jobs))) {
    const j = objectOr(job);
    resources.push({ kind: "job", name });
    crons.push({
      name,
      cron: typeof j.cron === "string" ? j.cron : "",
      timezone: typeof j.timezone === "string" ? j.timezone : "UTC",
    });
  }
  const tables = Object.values(objectOr(manifest.tables)).map(objectOr);
  // Guests who no longer come are erased each night too.
  if (
    guestsOf(manifest).guests !== undefined ||
    tables.some((t) => (t.trash ?? t.retain ?? t.history ?? t.customFields) !== undefined)
  ) {
    resources.push({ kind: "job", name: NIGHTLY_CRON.name });
    crons.push(NIGHTLY_CRON);
  }
  return { resources, crons, secrets, connectors, realtime: realtimeOf(declared.realtime) };
}

/** The computes of the manifest: none without the permission, which an admin approves. */
function computesOf(manifest: Record<string, unknown>): { computes?: Record<string, Compute> } {
  const computes = objectOr(manifest.resources).computes;
  if (computes === undefined || objectOr(manifest.permissions)["compute.run"] === undefined)
    return {};
  return { computes: computes as Record<string, Compute> };
}

/** The guests of the manifest: none without the permission, which an admin approves. */
function guestsOf(manifest: Record<string, unknown>): { guests?: GuestRules } {
  if (objectOr(manifest.permissions)["guests.sign-in"] === undefined) return {};
  const guests = GuestsSchema.safeParse(manifest.guests);
  return guests.success ? { guests: guests.data } : {};
}

/** The webhooks of the manifest: none without the permission, which an admin approves. */
function webhooksOf(manifest: Record<string, unknown>): Record<string, Webhook> {
  if (objectOr(manifest.permissions)["webhooks.receive"] === undefined) return {};
  const webhooks: Record<string, Webhook> = {};
  for (const [name, value] of Object.entries(objectOr(manifest.webhooks))) {
    const webhook = WebhookSchema.safeParse(value);
    if (webhook.success) webhooks[name] = webhook.data;
  }
  return webhooks;
}

/** The events an admin may have sent to other services (`webhook: true`). */
function leavingOf(manifest: Record<string, unknown>): string[] {
  return Object.entries(objectOr(objectOr(manifest.events).emits))
    .filter(([, event]) => objectOr(event).webhook === true)
    .map(([name]) => name);
}

/** The triggers of its mails: none without the permission to send some, or to receive some. */
function mailOf(manifest: Record<string, unknown>): Record<string, MailTrigger> {
  const permissions = objectOr(manifest.permissions);
  const triggers: Record<string, MailTrigger> = {};
  for (const [name, value] of Object.entries(objectOr(manifest.mail))) {
    const trigger = MailTriggerSchema.safeParse(value);
    if (!trigger.success) continue;
    const needed = trigger.data.on === "status" ? "email.send" : "email.receive";
    if (permissions[needed] !== undefined) triggers[name] = trigger.data;
  }
  return triggers;
}

/** The tables that keep a history, as the host makes their triggers. */
export function historyRules(manifest: Record<string, unknown>): HistoryRules {
  return Object.fromEntries(
    Object.entries(objectOr(manifest.tables)).flatMap(([name, table]) => {
      const { history } = objectOr(table);
      if (history === undefined) return [];
      const { except } = objectOr(history);
      return [[name, { except: Array.isArray(except) ? except.map(String) : [] }]];
    }),
  );
}

/** How long the tables that say so keep their rows (`tables.*.retain`). */
export function retainRules(manifest: Record<string, unknown>): RetainRules {
  return Object.fromEntries(
    Object.entries(objectOr(manifest.tables)).flatMap(([name, table]) => {
      const { days, after } = objectOr(objectOr(table).retain);
      if (typeof days !== "number") return [];
      return [[name, { days, ...(typeof after === "string" ? { after } : {}) }]];
    }),
  );
}

/** The channels of `resources.realtime`, as the host checks a join against them. */
function realtimeOf(value: unknown): Record<string, RealtimeChannelRule> {
  const channels: Record<string, RealtimeChannelRule> = {};
  for (const [name, channel] of Object.entries(objectOr(value))) {
    const c = objectOr(channel);
    if (typeof c.access !== "string") continue;
    channels[name] = {
      access: c.access,
      presence: c.presence === true,
      ...(typeof c.send === "string" ? { send: c.send } : {}),
      ...(typeof c.authorize === "string" ? { authorize: c.authorize } : {}),
    };
  }
  return channels;
}

/** The hosts a release's `network.fetch` names: what its calls outside may reach. */
export function networkTargets(permissions: Readonly<Record<string, unknown>>): string[] {
  const asked = permissions["network.fetch"] as { targets?: unknown } | undefined;
  return Array.isArray(asked?.targets)
    ? asked.targets.filter((t): t is string => typeof t === "string")
    : [];
}

/**
 * The access a new version asks for beyond the live one: each new or widened permission whose
 * level is not `standard`, and the bridges it consumes when they change: what it publishes for
 * other apps asks for nothing (sf-install's `added_access`).
 */
export function addedAccess(
  live: { permissions: Record<string, unknown>; bridges: unknown },
  next: { permissions: Record<string, unknown>; bridges: unknown },
): string[] {
  const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
  const added = Object.entries(next.permissions)
    .filter(([id, value]) => {
      const standard = objectOr(value).level === "standard";
      return !standard && (!(id in live.permissions) || !same(live.permissions[id], value));
    })
    .map(([id]) => id)
    .sort();
  const consumes = (b: unknown) => objectOr(objectOr(b).consumes);
  if (
    !same(consumes(live.bridges), consumes(next.bridges)) &&
    Object.keys(consumes(next.bridges)).length > 0
  )
    added.push("bridges");
  return added;
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sorted((value as Record<string, unknown>)[k])]),
    );
  return value;
}

/** Whether a migration says it is destructive on purpose (its first comment lines). */
export const declaredDestructive = (sql: string): boolean =>
  sql.split("\n").some((line) => line.trim().startsWith(DESTRUCTIVE_MARK));
