/**
 * The deploy API of Forgeron Cloud (C7), under `/v1/` of the account address: what
 * `stackforge deploy`, `rollback` and `status` call. Every call is signed by the developer's
 * device (`SIGNED_CALL`), whatever its method; an error is an `ApiError` with an SF code.
 *
 *   POST /v1/orgs/{org}/apps/{app}/deploys     a deploy, and the files Forgeron Cloud lacks
 *   PUT  /v1/blobs/{digest}                    one file, raw
 *   POST /v1/deploys/{id}/start                build once every file is there
 *   GET  /v1/deploys/{id}                      where it is
 *   GET  /v1/deploys/{id}/events?after=<seq>   what happened since, NDJSON
 *   POST /v1/deploys/{id}/seal                 the developer's seal (role publisher)
 *   POST /v1/deploys/{id}/confirm              the destructive migrations accepted
 *   POST /v1/deploys/{id}/cancel
 *   POST /v1/orgs/{org}/apps/{app}/rollbacks   back to a version the Organization keeps
 *   GET  /v1/orgs/{org}/apps/{app}             the version live, those kept, the address
 *   GET  /v1/orgs/{org}/apps/{app}/logs?filter=<json>      its runs with their log lines
 *   GET  /v1/orgs/{org}/apps/{app}/logs/{run}              one run in full
 *   GET  /v1/orgs/{org}/apps/{app}/metrics?filter=<json>   how it runs, by minute or hour
 *   GET  /v1/orgs/{org}/apps/{app}/errors                  its errors, grouped
 *   GET  /v1/orgs/{org}/apps/{app}/mails?limit=<n>         the mails it sent and received
 *   GET  /v1/orgs/{org}/apps/{app}/mail-sender             the mail server it writes through
 *   POST /v1/orgs/{org}/apps/{app}/mail-sender {email, host, port, user, password}
 *                                              its owner has it write from their own domain
 *   DELETE /v1/orgs/{org}/apps/{app}/mail-sender           from the platform's address again
 *   POST /v1/orgs/{org}/apps/{app}/mail-tests {to}         sends one mail, says what stops it
 *   GET  /v1/orgs/{org}/message-mail           when the mails that go with notifications leave
 *   POST /v1/orgs/{org}/message-mail {app, message, mail}
 *                                              its owner imposes it: wait, now, never, or null
 *   GET  /v1/orgs/{org}/sms                    the account of the text messages, what they used
 *   POST /v1/orgs/{org}/sms {account, prefixes}            its owner connects one
 *   DELETE /v1/orgs/{org}/sms                  no text message leaves any more
 *   POST /v1/orgs/{org}/sms/limits {app, limit}            what each app may send in a month
 *   POST /v1/orgs/{org}/sms/tests {to}         sends one text message, says what stops it
 *   GET  /v1/orgs/{org}/apps/{app}/chat-channels           its channels, and what it posted
 *   POST /v1/orgs/{org}/apps/{app}/chat-channels {name, address}
 *                                              its owner connects one to Slack or Teams
 *   DELETE /v1/orgs/{org}/apps/{app}/chat-channels/{name}  posts there no more
 *   POST /v1/orgs/{org}/apps/{app}/chat-tests {name}       posts one message, says what stops it
 *   GET  /v1/orgs/{org}/apps/{app}/versions/{version}/bundle   its sealed .sfb
 *   GET  /v1/orgs/{org}/people/{person}        what erasing them does (?copy=1: what is held of them)
 *   POST /v1/orgs/{org}/people/{person}        erases them, by id or address
 *   GET  /v1/orgs/{org}/holds                 the people and rows nothing erases meanwhile
 *   POST /v1/orgs/{org}/holds {person | app, table, row, why}   its owner holds one; why null ends it
 *   GET  /v1/orgs/{org}/agreements            the Enclave fields its apps ask for, and what it agreed to
 *   POST /v1/orgs/{org}/agreements {app, domain, days, perDay}   where its owner signs it; {ended: true} ends it
 *   GET  /v1/orgs/{org}/audit                 how many days the audit log is kept; null: without end
 *   POST /v1/orgs/{org}/audit {days, sure}    its owner sets it; not done when events would go unsure
 *   GET  /v1/orgs/{org}/apps/{app}/retention   how long its tables keep their rows
 *   POST /v1/orgs/{org}/apps/{app}/retention {table, days, sure}   its owner sets it for one
 *   GET  /v1/orgs/{org}/apps/{app}/removal     what removing it takes away, and whether it is removed
 *   POST /v1/orgs/{org}/apps/{app}/removal {days, force}   its owner removes it, for `days` days
 *   DELETE /v1/orgs/{org}/apps/{app}/removal   puts a removed app back, with its data
 *   GET  /v1/orgs/{org}/removed                the apps removed that can still be put back
 *   GET  /v1/orgs/{org}/developers             who the Organization counts among its developers
 *   POST /v1/orgs/{org}/developers {handle, publishes}   its owner vouches for a developer
 *                                              (Countersign), who may also publish in its name
 *   DELETE /v1/orgs/{org}/developers/{handle}  they leave: no new version of theirs installs
 *   GET  /v1/orgs/{org}/developer-mode         whether development versions install
 *   POST /v1/orgs/{org}/developer-mode {enabled}   its owner turns that on or off
 *   GET  /v1/orgs/{org}/isolation              whether isolation mode is on, and what it opens
 *   POST /v1/orgs/{org}/isolation {on, allow}  its owner turns it on or off
 *   GET  /v1/orgs/{org}/ai?month=<YYYY-MM>     its AI: sources, models, budgets, what was spent
 *   POST /v1/orgs/{org}/ai {sources, models, budgets, ...}   its owner changes the fields given
 *   GET  /v1/orgs/{org}/settings?app=<app>     the settings and flags of an app, what was given
 *   POST /v1/orgs/{org}/settings {app, change}   its owner makes one change (`SettingChange`)
 *   GET  /v1/orgs/{org}/blocked-mail?search=<text>   the addresses its apps no longer write to
 *   DELETE /v1/orgs/{org}/blocked-mail/{email}       they write to it again
 *   GET  /v1/orgs/{org}/domains                its own domains, and the DNS lines they need
 *   POST /v1/orgs/{org}/domains {app, host}    an app answers at a domain of its own
 *   POST /v1/orgs/{org}/domains/{host}/check   looks at its DNS and certificate now
 *   POST /v1/orgs/{org}/domains/{host}/primary   the app's other addresses lead there
 *   DELETE /v1/orgs/{org}/domains/{host}       the app leaves it
 *   GET  /v1/orgs/{org}/developer              its own place in the Developer Program
 *   POST /v1/orgs/{org}/developer {name}       it joins, to publish in its own name
 *   POST /v1/orgs/{org}/partner {note}         it asks to become a Partner
 *
 * The owner of an Organization and the developers it vouches for deploy to it; only its owner
 * vouches, and turns developer mode on.
 */
import {
  IN_TOTO_PAYLOAD_TYPE,
  SignatureEntrySchema,
  type SignatureEntry,
} from "@stackforge/contracts/bundle";
import {
  DeployConfirmSchema,
  DeployRequestSchema,
  DeploySealSchema,
  RollbackRequestSchema,
  deployRequestProblems,
} from "@stackforge/contracts/deploy";
import { MetricsFilter, RunFilter, operations } from "@stackforge/contracts/host-api";
import { MachineChange } from "@stackforge/contracts/machines";
import { CompanyChange } from "@stackforge/contracts/company";
import { SettingChange } from "@stackforge/contracts/settings";
import { WebhookChange } from "@stackforge/contracts/webhooks-out";
import { isExceptional } from "@stackforge/contracts/manifest";
import { preAuthEncoding } from "@stackforge/contracts/trust";
import {
  MACHINE_TOKEN_PATH,
  AUDIT_DAYS,
  MAIL_CHOICES,
  chatTool,
  fromBase64,
  isPrefix,
  smsAccount,
  ulid,
} from "@stackforge/host-core";

import type { AccountsObject } from "./accounts.ts";
import type { TelemetryOp } from "./admin.ts";
import type { Owned } from "./attestations.ts";
import type { ControlObject } from "./control.ts";
import { HOST_NAME, appOrigin, orgOrigin, readPlace, type Place } from "./address.ts";
import { organizationPublisher } from "./developer.ts";
import { blobKey, type BlobStore, type DeployObject, type DeployOrgHost } from "./deploys.ts";
import { NO_STORE, type PlatformMail } from "./http.ts";
import { MESSAGE_NAME } from "./hub.ts";
import type { MailSender } from "./smtp.ts";
import { REMOVED_DAYS } from "./org.ts";
import { writeZip } from "./zip.ts";

/** What the deploy API reaches. */
export interface DeployDoor {
  deploy(id: string): DurableObjectStub<DeployObject>;
  blobs(): BlobStore | null;
  /** By an instance's name in storage (`Place`). */
  orgHost(storage: string): DeployOrgHost;
  /** Sends a mail of the platform for an instance (its first admin's invitation). */
  mail?(address: string, message: PlatformMail): Promise<void>;
}

/** The headers of a call signed by the device (as `SIGNED_CALL` in account.ts). */
const DEVICE = "x-stackforge-device";
const AT = "x-stackforge-at";
const SIGNATURE = "x-stackforge-signature";

/** The largest file of a deploy, and the largest JSON body. */
export const BLOB_BYTES = 64 * 1024 * 1024;
const JSON_BYTES = 8 * 1024 * 1024;

const DIGEST = /^sha256:[0-9a-f]{64}$/;
/** What only the owner of an Organization reads and sets, under `/v1/orgs/{org}/`. */
const OWNER_ONLY = [
  "developers",
  "developer-mode",
  "isolation",
  "ai",
  "machines",
  "webhooks",
  "sign-in",
  "settings",
  "developer",
  "partner",
  "removed",
  "people",
  "holds",
  "audit",
  "agreements",
  "blocked-mail",
  "message-mail",
  "sms",
  "domains",
];
/** The app's own name of a chat channel. */
const CHAT_CHANNEL = /^[a-z][a-z0-9-]{0,39}$/;
/** The messages of chat channels shown, latest first; the text messages of each app too. */
const CHATS = 50;
/** The most lines a list of mails holds. */
const MAILS = 500;
/** What an owner says of an app's pause, or of the mails that waited; `null` when malformed. */
function pauseRequest(
  given: unknown,
): { mails: "send" | "drop" } | { paused: boolean; message: string | null } | null {
  const { paused, message, mails } = (given ?? {}) as Record<string, unknown>;
  if (mails === "send" || mails === "drop") return paused === undefined ? { mails } : null;
  if (typeof paused !== "boolean" || (message !== undefined && typeof message !== "string"))
    return null;
  const text = message?.trim() ?? "";
  return text.length > 500 ? null : { paused, message: text === "" ? null : text };
}
/** How long a removed app waits, and whether others may lose it; `null` when malformed. */
function removalRequest(given: unknown): { days: number; force: boolean } | null {
  const { days = REMOVED_DAYS.default, force = false } = (given ?? {}) as Record<string, unknown>;
  if (typeof days !== "number" || !Number.isInteger(days) || typeof force !== "boolean")
    return null;
  return days < 0 || days > REMOVED_DAYS.max ? null : { days, force };
}
/** What to hold, or no more (`why` null). */
function holdRequest(
  given: unknown,
): [{ person: string } | { app: string; table: string; row: string }, string | null] | null {
  const { person, app, table, row, why } = (given ?? {}) as Record<string, unknown>;
  const text = (value: unknown): value is string =>
    typeof value === "string" && value.trim() !== "" && value.length <= 500;
  if (why !== null && !text(why)) return null;
  if (text(person) && app === undefined) return [{ person }, why];
  return text(app) && text(table) && text(row) && person === undefined
    ? [{ app, table, row }, why]
    : null;
}

/** How long a table keeps its rows: some days, null for no end, or what the app declares. */
function retentionRequest(
  given: unknown,
): { table: string; days: number | null | "declared"; sure: boolean } | null {
  const { table, days, sure = false } = (given ?? {}) as Record<string, unknown>;
  if (typeof table !== "string" || typeof sure !== "boolean") return null;
  if (days === null || days === "declared") return { table, days, sure };
  if (typeof days !== "number" || !Number.isInteger(days)) return null;
  return days >= 1 && days <= 36_500 ? { table, days, sure } : null;
}

/** Which agreement, and its terms: null to end it. */
function agreementRequest(
  given: unknown,
):
  | [app: string, domain: string, terms: { days: number | null; perDay: number | null } | null]
  | null {
  const asked = (given ?? {}) as Record<string, unknown>;
  const { app, domain, days = null, perDay = null, ended = false } = asked;
  const whole = (n: unknown, max: number): n is number | null =>
    n === null || (typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= max);
  if (typeof app !== "string" || typeof domain !== "string" || typeof ended !== "boolean")
    return null;
  if (ended) return [app, domain, null];
  return whole(days, 36_500) && whole(perDay, 1_000_000) ? [app, domain, { days, perDay }] : null;
}

/** How long the audit log is kept: some days, or null for no end. */
function auditRequest(given: unknown): { days: number | null; sure: boolean } | null {
  const { days, sure = false } = (given ?? {}) as Record<string, unknown>;
  if (typeof sure !== "boolean") return null;
  if (days === null) return { days, sure };
  if (typeof days !== "number" || !Number.isInteger(days)) return null;
  return days >= AUDIT_DAYS.min && days <= AUDIT_DAYS.max ? { days, sure } : null;
}
const DEPLOY_ID = /^dep_[0-9A-HJKMNP-TV-Z]{26}$/;

/** An address, as far as a mail server is needed to know more. */
const EMAIL = /^[^\s@<>\p{Cc}]{1,64}@[^\s@<>\p{Cc}]{1,255}$/u;

/** The mail server an owner gives, or what is wrong with it. */
function senderIn(given: unknown): (MailSender & { password: string }) | string {
  const { email, host, port, user, password } = (given ?? {}) as Record<string, unknown>;
  const short = (text: unknown): text is string =>
    typeof text === "string" && text !== "" && text.length <= 1000;
  if (!short(email) || !EMAIL.test(email)) return "`email` is not an address.";
  if (!short(host) || !HOST_NAME.test(host.toLowerCase()))
    return "`host` is not the name of a server, such as smtp.example.com.";
  if (port !== 465 && port !== 587)
    return "`port` is 465 or 587, where a mail server takes mail from an account.";
  if (!short(user) || user.includes("\0")) return "`user` is the name of the mail account.";
  if (!short(password) || password.includes("\0")) return "`password` is missing.";
  return { email, host: host.toLowerCase(), port, user, password };
}

/** An `ApiError` (C7). */
export function apiError(
  status: number,
  code: string,
  message: string,
  extra: { retryable?: boolean; missing?: string[] } = {},
): Response {
  return Response.json(
    {
      error: { code, status, message, retryable: extra.retryable ?? false },
      ...(extra.missing ? { missing: extra.missing } : {}),
    },
    { status, headers: NO_STORE },
  );
}

const ok = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

async function verifyEd25519(rawKey: Uint8Array, message: Uint8Array, signature: Uint8Array) {
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      Uint8Array.from(rawKey),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      Uint8Array.from(signature),
      Uint8Array.from(message),
    );
  } catch {
    return false;
  }
}

/**
 * Reads a call of the CLI and checks the device's signature over it: the body and who signed
 * it, or the refusal to send back.
 */
export async function signedCall(
  request: Request,
  url: URL,
  accounts: DurableObjectStub<AccountsObject>,
): Promise<
  | Response
  | {
      raw: Uint8Array<ArrayBuffer>;
      signed: { account: string; handle: string };
      /** What the device signed, to keep as a seal: the call itself. */
      proof: {
        device: string;
        at: string;
        signature: string;
        method: string;
        path: string;
        bodySha256: string;
      };
    }
> {
  const raw = new Uint8Array(await request.arrayBuffer());
  const isBlob = url.pathname.startsWith("/v1/blobs/");
  if (raw.length > (isBlob ? BLOB_BYTES : JSON_BYTES))
    return apiError(413, "SF7011", "The body is larger than Forgeron Cloud takes.");
  const proof = {
    device: request.headers.get(DEVICE) ?? "",
    at: request.headers.get(AT) ?? "",
    signature: request.headers.get(SIGNATURE) ?? "",
    method: request.method,
    path: url.pathname,
    bodySha256: hex(await crypto.subtle.digest("SHA-256", raw)),
  };
  const signed = await accounts.authorizeCall(proof);
  if (!signed.ok)
    return apiError(401, "SF0015", `This device is not signed in (${signed.reason}).`);
  return { raw, signed: { account: signed.account, handle: signed.handle }, proof };
}

/**
 * The developer's seal as a server checks it: `value` must name the device that sends it and
 * verify with its key; the device's name then gives way to its Identity certificate, issued now,
 * which lists the `organizations` that vouch for its account.
 */
export async function publisherEntry(
  value: unknown,
  device: string,
  accounts: DurableObjectStub<AccountsObject>,
  organizations: Owned[],
): Promise<Response | SignatureEntry> {
  const parsed = DeploySealSchema.safeParse(value);
  if (!parsed.success) return apiError(400, "SF7001", "The seal is malformed.");
  const entry = SignatureEntrySchema.parse(parsed.data.entry);
  const material = entry.verificationMaterial;
  if (!("publicKey" in material) || material.publicKey.hint !== device)
    return apiError(400, "SF6003", "The seal must name the device that sends it.");
  const key = await accounts.devicePublicKey(device);
  const sig = entry.dsseEnvelope.signatures[0]?.sig ?? "";
  const message = preAuthEncoding(IN_TOTO_PAYLOAD_TYPE, fromBase64(entry.dsseEnvelope.payload));
  if (key === null || !(await verifyEd25519(fromBase64(key), message, fromBase64(sig))))
    return apiError(400, "SF6003", "The seal does not verify with this device's key.");
  const rawBytes = await accounts.sealingCertificate(device, organizations);
  if (rawBytes === null) return apiError(401, "SF0015", "This device is not signed in.");
  return { ...entry, verificationMaterial: { certificate: { rawBytes }, tlogEntries: [] } };
}

/** `PUT /v1/blobs/{digest}` by a service key: the same check, no device. */
export async function serviceBlob(
  request: Request,
  path: string,
  door: DeployDoor,
): Promise<Response> {
  const digest = decodeURIComponent(path.slice("/v1/blobs/".length));
  if (!DIGEST.test(digest)) return apiError(400, "SF7001", "This is not a sha256 digest.");
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.length > BLOB_BYTES) return apiError(413, "SF7011", "The file is too large.");
  if (`sha256:${hex(await crypto.subtle.digest("SHA-256", raw))}` !== digest)
    return apiError(400, "SF7001", "The file does not match its digest.");
  const store = door.blobs();
  if (store === null) return apiError(503, "SF7009", "Forgeron Cloud keeps no files.");
  await store.put(blobKey(digest), raw);
  return ok({ digest, size: raw.length });
}

/** Which reading of an app's logs a path asks for, its filter checked; null for another path. */
function telemetryRead(
  parts: string[],
  url: URL,
):
  | { ok: true; op: TelemetryOp; args: Record<string, unknown> }
  | { ok: false; message: string }
  | null {
  const [what, run, ...rest] = parts;
  if (rest.length > 0) return null;
  if (what === "logs" && run !== undefined) {
    try {
      return { ok: true, op: "admin.logs.run", args: { run: decodeURIComponent(run) } };
    } catch {
      return { ok: false, message: "The run is not written as an address." };
    }
  }
  if (run !== undefined) return null;
  if (what === "errors") return { ok: true, op: "admin.errors.list", args: {} };
  if (what !== "logs" && what !== "metrics") return null;
  let filter: unknown;
  try {
    filter = JSON.parse(url.searchParams.get("filter") ?? "{}");
  } catch {
    return { ok: false, message: "The filter is not JSON." };
  }
  const parsed = (what === "logs" ? RunFilter : MetricsFilter).safeParse(filter);
  if (!parsed.success)
    return { ok: false, message: `The filter is malformed: ${parsed.error.message}` };
  return {
    ok: true,
    op: what === "logs" ? "admin.logs.search" : "admin.metrics.get",
    args: parsed.data,
  };
}

/**
 * A Countersign that ended goes on the revocation list, for the certificates that already list
 * it. Without a revocation key yet it only stops being given: `false`, and the last certificate
 * that lists it ends within 7 days.
 */
export async function endCountersign(
  control: DurableObjectStub<ControlObject>,
  subject: string,
  reason: "left-organization" | "superseded" = "left-organization",
): Promise<boolean> {
  try {
    const entry = { kind: "countersign", subject, reason } as const;
    return (await control.revoke(entry)).ok;
  } catch (error) {
    console.error(JSON.stringify({ countersign: subject, error: String(error) }));
    return false;
  }
}

/**
 * The deploy that brought a version an instance keeps, live or waiting, and its sealed files:
 * found by the digest the Org Host installed. `null` when it keeps no such version, or got it
 * otherwise (the Marketplace).
 */
async function sealedFiles(door: DeployDoor, place: Place, app: string, digest?: string) {
  if (digest === undefined) return null;
  for (const { id } of (await door.orgHost(place.storage).deploys(100)).filter(
    (d) => d.app === app,
  )) {
    const deploy = door.deploy(id);
    if ((await deploy.view()).bundle?.digest !== digest) continue;
    const files = await deploy.sealed();
    if (files !== null) return { id, files };
  }
  return null;
}

export async function deployApi(
  request: Request,
  url: URL,
  accounts: DurableObjectStub<AccountsObject>,
  control: DurableObjectStub<ControlObject>,
  door: DeployDoor,
  /** The domain of the apps' addresses. */
  domain: string,
): Promise<Response> {
  const call = await signedCall(request, url, accounts);
  if (call instanceof Response) return call;
  const { raw, signed } = call;
  const device = request.headers.get(DEVICE) ?? "";
  const identity = `@${signed.handle}`;
  const body = (): unknown => {
    try {
      return JSON.parse(new TextDecoder().decode(raw) || "{}");
    } catch {
      return undefined;
    }
  };
  /** The Organization `org`, when the caller owns it or is one of its developers. */
  const memberOf = async (org: string): Promise<Owned | null> => {
    const found = await control.owned(org);
    return found !== null && (await accounts.vouchedFor(found, signed.account)) ? found : null;
  };
  const parts = url.pathname.split("/").slice(2);
  // `{org}` in a path is the address of an instance: the Organization's handle for its main one.
  const label = parts[0] === "orgs" ? (parts[1] ?? "") : "";
  const org = readPlace(label)?.organization ?? label;
  /** The instance the path names; `null` when the Organization has none there. */
  const placed = () => control.place(label);
  const noInstance = () => apiError(404, "SF7001", `${org} has no instance at ${label}.`);
  const newId = () => `dep_${ulid(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`;

  // PUT /v1/blobs/{digest}
  if (parts[0] === "blobs" && parts.length === 2) {
    if (request.method !== "PUT") return apiError(405, "SF7001", "PUT a file.");
    const digest = decodeURIComponent(parts[1] ?? "");
    if (!DIGEST.test(digest)) return apiError(400, "SF7001", "This is not a sha256 digest.");
    if (`sha256:${hex(await crypto.subtle.digest("SHA-256", raw))}` !== digest)
      return apiError(400, "SF7001", "The file does not match its digest.");
    const store = door.blobs();
    if (store === null) return apiError(503, "SF7009", "Forgeron Cloud keeps no files.");
    await store.put(blobKey(digest), raw);
    return ok({ digest, size: raw.length });
  }

  // /v1/orgs/{org}/instances[/{name}]
  if (parts[0] === "orgs" && parts[2] === "instances" && label === org) {
    const organization = await memberOf(org);
    if (organization === null)
      return apiError(403, "SF7002", `${org} is not an Organization of your account.`);
    if (parts.length === 3 && request.method === "GET") {
      const instances = (await control.instances(org)).map((i) => ({
        ...i,
        url: `${orgOrigin(i.address, domain)}/`,
      }));
      return ok({ organization: org, instances });
    }
    if (organization.owner !== signed.account)
      return apiError(403, "SF7002", `Only the owner of ${org} opens and deletes its instances.`);
    if (parts.length === 3 && request.method === "POST") {
      const given = (body() ?? {}) as Record<string, unknown>;
      const said = (v: unknown) => (typeof v === "string" ? v : "");
      const created = await control.createInstance({
        organization: org,
        name: said(given.name),
        title: said(given.title),
        adminEmail: said(given.adminEmail),
      });
      if (!created.ok) return apiError(400, "SF7001", created.message);
      const { instance, invitation } = created;
      const home = orgOrigin(instance.address, domain);
      await door.mail?.(instance.address, {
        to: invitation.email,
        subject: `You are invited to ${instance.title}`,
        text: `${identity} opened ${instance.title}, an instance of ${org} on Forgeron Cloud, and invited you as its admin.\n\nJoin within 7 days: ${home}/invite?token=${invitation.token}\n`,
      });
      return ok({ ...instance, url: `${home}/`, invited: invitation.email }, 201);
    }
    if (parts.length === 4 && request.method === "DELETE") {
      const name = parts[3] ?? "";
      const gone = await control.removeInstance(`${org}--${name}`);
      if (gone === "held")
        return apiError(
          409,
          "SF7001",
          `Something in ${name} is held: end that hold first (stackforge org holds).`,
        );
      if (!gone) return apiError(404, "SF7001", `${org} has no instance ${name} to delete.`);
      return ok({ organization: org, deleted: name });
    }
    return apiError(405, "SF7001", "GET, POST {name, title, adminEmail}, or DELETE …/{name}.");
  }

  // /v1/orgs/{org}/developers[/{handle}], and what else only its owner sets
  if (parts[0] === "orgs" && OWNER_ONLY.includes(parts[2] ?? "")) {
    const organization = await control.owned(org);
    if (organization === null || organization.owner !== signed.account)
      return apiError(403, "SF7002", `Only the owner of ${org} does this.`);
    const given = (body() ?? {}) as Record<string, unknown>;
    if (parts[2] === "developer-mode" && parts.length === 3) {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      if (request.method === "GET") return ok(await host.developerMode());
      if (request.method !== "POST" || typeof given.enabled !== "boolean")
        return apiError(400, "SF7001", "GET, or POST {enabled: true or false}.");
      await host.setDeveloperMode(given.enabled, signed.account);
      return ok(await host.developerMode());
    }
    if (parts[2] === "removed" && parts.length === 3) {
      const place = await placed();
      if (place === null) return noInstance();
      if (request.method !== "GET") return apiError(405, "SF7001", "GET.");
      return ok({ apps: await door.orgHost(place.storage).removedApps() });
    }
    if (parts[2] === "people" && parts.length === 4) {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      const who = decodeURIComponent(parts[3] ?? "");
      const force = given.force ?? false;
      if (!["GET", "POST"].includes(request.method) || typeof force !== "boolean")
        return apiError(
          400,
          "SF7001",
          "GET what erasing them does, GET ?copy=1 for the copy of what is held of them, or POST {force: true or false} to erase them.",
        );
      const found =
        request.method === "POST"
          ? await host.erasePerson(who, { force })
          : url.searchParams.has("copy")
            ? await host.exportPerson(who)
            : await host.erasePerson(who, { plan: true });
      if (found === null)
        return apiError(404, "SF7001", `There is no ${who.slice(0, 100)} in ${org}.`);
      return "refused" in found ? apiError(409, "SF7001", found.refused) : ok(found);
    }
    if (parts[2] === "agreements" && parts.length === 3) {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      if (request.method === "GET") return ok({ agreements: await host.agreements() });
      const asked = request.method === "POST" ? agreementRequest(given) : null;
      if (asked === null)
        return apiError(
          400,
          "SF7001",
          "GET, or POST {app, domain, days, perDay}, or {app, domain, ended: true}.",
        );
      const [name, inDomain, terms] = asked;
      const one = await host.agreementAsked(name, inDomain);
      if (one === null) return apiError(404, "SF7001", `${name} asks for nothing in ${inDomain}.`);
      // Closing needs no signature. Opening does: the page of the console asks for the passkey.
      if (terms === null)
        return ok({ agreements: await host.setAgreement(one.app, inDomain, null, signed.account) });
      const { app, mode, fields, why, agreement } = one;
      const { id, expiresIn } = await accounts.askAgreement(signed.account, {
        ...{ org: label, app, domain: inDomain, mode, fields: [...fields], why, ...terms },
      });
      const sign = `${url.origin}/agree?request=${id}`;
      return ok({ sign, expiresIn, app, domain: inDomain, agreement }, 202);
    }
    if (parts[2] === "audit" && parts.length === 3) {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      if (request.method === "GET") return ok({ days: await host.auditDays() });
      const asked = request.method === "POST" ? auditRequest(given) : null;
      return asked === null
        ? apiError(
            400,
            "SF7001",
            `GET, or POST {days, sure}: from ${AUDIT_DAYS.min} days, or null to keep the audit log without end.`,
          )
        : ok(await host.setAuditDays(asked.days, asked.sure));
    }
    if (parts[2] === "holds" && parts.length === 3) {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      if (request.method === "GET") return ok(await host.holds());
      const asked = request.method === "POST" ? holdRequest(given) : null;
      if (asked === null)
        return apiError(
          400,
          "SF7001",
          "GET, or POST {person, why} or {app, table, row, why}: why it is held, null to end it.",
        );
      const held = await host.setHold(...asked, signed.account);
      return held === null
        ? apiError(404, "SF7001", `There is nothing such to hold in ${org}.`)
        : ok(held);
    }
    if (parts[2] === "isolation" && parts.length === 3) {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      if (request.method === "GET") return ok(await host.isolation());
      const allow = given.allow ?? [];
      if (request.method !== "POST" || typeof given.on !== "boolean" || !Array.isArray(allow))
        return apiError(400, "SF7001", "GET, or POST {on: true or false, allow: [permission]}.");
      const unknown = allow.find((p) => typeof p !== "string" || !isExceptional(p));
      if (unknown !== undefined)
        return apiError(
          400,
          "SF7001",
          `${String(unknown).slice(0, 100)} is not an exceptional permission (system.* or feature.*).`,
        );
      await host.setIsolation({ on: given.on, allow: given.on ? (allow as string[]) : [] });
      return ok(await host.isolation());
    }
    if (parts[2] === "ai" && parts.length === 3) {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      const month = url.searchParams.get("month") ?? undefined;
      const asked = operations["admin.ai.usage"].args.safeParse(
        month === undefined ? {} : { month },
      );
      if (!asked.success) return apiError(400, "SF7001", "A month is written 2026-12.");
      if (request.method === "GET") return ok(await host.aiOverview(asked.data.month));
      if (request.method !== "POST") return apiError(405, "SF7001", "GET, or POST the settings.");
      const patch = operations["admin.ai.set"].args.safeParse(given);
      if (!patch.success) {
        // Where, never what: a key may be next to it.
        const where = patch.error.issues.map((issue) => issue.path.join(".") || "the settings");
        return apiError(400, "SF7001", `The AI settings are malformed at ${where.join(", ")}.`);
      }
      const refused = await host.setAi(patch.data, signed.account);
      return refused === null
        ? ok(await host.aiOverview())
        : apiError(409, "SF7001", refused.message);
    }
    if (parts[2] === "machines" && parts.length === 3) {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      const found = async () => ({
        machines: await host.machines(),
        token_address: `${orgOrigin(place.address, domain)}${MACHINE_TOKEN_PATH}`,
      });
      if (request.method === "GET") return ok(await found());
      if (request.method !== "POST") return apiError(405, "SF7001", "GET, or POST a change.");
      const change = MachineChange.safeParse(given);
      if (!change.success)
        return apiError(400, "SF7001", `The change is malformed: ${change.error.message}`);
      const made = await host.changeMachine(change.data, signed.account);
      return "refused" in made
        ? apiError(409, "SF7001", made.refused)
        : ok({ ...(await found()), ...(made.key === null ? {} : { key: made.key }) });
    }
    if (parts[2] === "webhooks" && parts.length === 3) {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      if (request.method === "GET") return ok({ webhooks: await host.webhooksOut() });
      if (request.method !== "POST") return apiError(405, "SF7001", "GET, or POST a change.");
      const change = WebhookChange.safeParse(given);
      if (!change.success)
        return apiError(400, "SF7001", `The change is malformed: ${change.error.message}`);
      const done = await host.changeWebhook(change.data, signed.account);
      return "refused" in done
        ? apiError(409, "SF7001", done.refused)
        : ok({ webhooks: await host.webhooksOut(), ...(done.made === null ? {} : done.made) });
    }
    if (parts[2] === "sign-in" && parts.length === 3) {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      if (request.method === "GET") return ok(await host.companySignIn());
      if (request.method !== "POST") return apiError(405, "SF7001", "GET, or POST a change.");
      const change = CompanyChange.safeParse(given);
      if (!change.success)
        return apiError(400, "SF7001", `The change is malformed: ${change.error.message}`);
      const done = await host.changeCompany(change.data, signed.account);
      return done !== null && "refused" in done
        ? apiError(409, "SF7001", done.refused)
        : ok({ ...(await host.companySignIn()), ...done });
    }
    if (parts[2] === "settings" && parts.length === 3) {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      const post = request.method === "POST";
      if (!post && request.method !== "GET")
        return apiError(405, "SF7001", "GET, or POST a change.");
      const app = post ? String(given.app) : (url.searchParams.get("app") ?? "");
      if (post) {
        const change = SettingChange.safeParse(given.change);
        if (!change.success)
          return apiError(400, "SF7001", `The change is malformed: ${change.error.message}`);
        const made = await host.changeSetting(app, change.data, signed.account);
        if ("refused" in made) return apiError(409, "SF7001", made.refused);
      }
      const view = await host.settings(app);
      return view === null ? apiError(404, "SF7001", `There is no app ${app}.`) : ok(view);
    }
    if (parts[2] === "blocked-mail") {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      if (parts.length === 3 && request.method === "GET") {
        const found = await host.blockedAddresses(url.searchParams.get("search") ?? "", MAILS);
        const addresses = found.map((a) => ({ ...a, at: new Date(a.at).toISOString() }));
        return ok({ addresses });
      }
      if (parts.length === 4 && request.method === "DELETE")
        return ok({ unblocked: await host.unblockMail(decodeURIComponent(parts[3] ?? "")) });
      return apiError(405, "SF7001", "GET, or DELETE …/blocked-mail/{email}.");
    }
    if (parts.length === 3 && parts[2] === "message-mail") {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      if (request.method === "GET") return ok(await host.mailChoices(null));
      const { app = null, message = null, mail } = given;
      const known = MAIL_CHOICES.find((choice) => choice === mail);
      if (
        request.method !== "POST" ||
        (known === undefined && mail !== null) ||
        (app !== null && typeof app !== "string") ||
        (message !== null && (typeof message !== "string" || !MESSAGE_NAME.test(message)))
      )
        return apiError(400, "SF7001", "GET, or POST {app, message, mail}: wait, now or never.");
      return (await host.chooseMail(null, { app, message, mail: known ?? null }))
        ? ok(await host.mailChoices(null))
        : apiError(404, "SF7001", `There is no app ${app ?? ""} in ${label}.`);
    }
    if (parts[2] === "sms" && parts.length <= 4) {
      const place = await placed();
      if (place === null) return noInstance();
      const host = door.orgHost(place.storage);
      const { account, prefixes, app = null, limit, to } = given;
      const what = `${request.method} ${parts[3] ?? ""}`;
      if (what === "GET ") return ok(await host.smsSettings(CHATS));
      if (what === "DELETE ") {
        await host.connectSms(null, [], `@${signed.handle}`);
        return ok(await host.smsSettings(0));
      }
      if (what === "POST ") {
        const read = smsAccount(account);
        if (read === null)
          return apiError(400, "SF7001", "`account` is neither one of OVHcloud nor of Twilio.");
        if (
          !Array.isArray(prefixes) ||
          prefixes.length === 0 ||
          prefixes.length > 50 ||
          !prefixes.every((p) => typeof p === "string" && isPrefix(p))
        )
          return apiError(400, "SF7001", "`prefixes` lists the countries to write to: +33, +32.");
        await host.connectSms(read, prefixes as string[], `@${signed.handle}`);
        return ok(await host.smsSettings(0));
      }
      if (what === "POST limits") {
        const fine = Number.isInteger(limit) && Number(limit) >= 0 && Number(limit) <= 1_000_000;
        if ((!fine && limit !== null) || (app !== null && typeof app !== "string"))
          return apiError(400, "SF7001", "`limit` is a number of messages a month, or null.");
        return (await host.setSmsLimit(app, limit === null ? null : Number(limit)))
          ? ok(await host.smsSettings(0))
          : apiError(404, "SF7001", "Connect an account first, and name an app that is here.");
      }
      if (what === "POST tests") {
        if (typeof to !== "string" || !/^\+[1-9][0-9]{6,14}$/.test(to))
          return apiError(400, "SF7001", "`to` is a number with its country: +33612345678.");
        return ok(await host.testSms(to));
      }
      return apiError(405, "SF7001", "GET, POST or DELETE …/sms, POST …/sms/limits or /tests.");
    }
    if (parts[2] === "domains") {
      const place = await placed();
      if (place === null) return noInstance();
      const { address } = place;
      if (parts.length === 3 && request.method === "GET")
        return ok({ domains: await control.domains(address) });
      if (parts.length === 3 && request.method === "POST") {
        const { app, host } = given;
        if (typeof app !== "string" || typeof host !== "string")
          return apiError(400, "SF7001", "POST {app, host}: the app, and its domain.");
        const added = await control.addDomain(address, app, host, identity);
        return added.ok ? ok(added.domain, 201) : apiError(400, "SF7001", added.message);
      }
      const written = `https://${decodeURIComponent(parts[3] ?? "")}`;
      const host = URL.canParse(written) ? new URL(written).hostname : "";
      const unknown = () => apiError(404, "SF7001", `${label} has no domain ${host}.`);
      if (parts.length === 4 && request.method === "DELETE")
        return (await control.removeDomain(address, host, identity))
          ? ok({ removed: host })
          : unknown();
      if (parts.length === 5 && request.method === "POST") {
        if (parts[4] === "primary" && !(await control.setMainDomain(address, host, identity)))
          return unknown();
        if (parts[4] === "check" || parts[4] === "primary") {
          const domain = await control.checkDomain(address, host);
          return domain === null ? unknown() : ok(domain);
        }
      }
      return apiError(405, "SF7001", "GET, POST {app, host}, or DELETE …/domains/{host}.");
    }
    if (parts[2] === "developer" && parts.length === 3) {
      if (request.method === "POST") {
        const joined = await control.joinAsOrganization(
          org,
          signed.account,
          typeof given.name === "string" ? given.name : "",
        );
        if (!joined.ok) return apiError(400, "SF7001", joined.message);
      } else if (request.method !== "GET") return apiError(405, "SF7001", "GET, or POST {name}.");
      const place = await control.organizationDeveloper(org);
      return ok({ joined: place !== null, ...(place ?? { developer: null, partner: null }) });
    }
    if (parts[2] === "partner" && parts.length === 3) {
      if (request.method !== "POST") return apiError(405, "SF7001", "POST {note}.");
      const asked = await control.requestPartner(
        organizationPublisher(organization),
        typeof given.note === "string" ? given.note : "",
      );
      return asked.ok ? ok(asked.request, 201) : apiError(403, asked.code, asked.message);
    }
    if (parts[2] === "developers" && parts.length === 3) {
      if (request.method === "GET")
        return ok({ organization: org, developers: await accounts.developersOf(organization) });
      if (request.method !== "POST" || typeof given.handle !== "string")
        return apiError(400, "SF7001", "GET, or POST {handle, publishes}.");
      const vouched = await accounts.vouch(
        organization,
        given.handle.replace(/^@/, ""),
        call.proof,
        given.publishes === true,
      );
      if (!vouched.ok) return apiError(404, "SF7001", `There is no developer @${given.handle}.`);
      if (vouched.replaced !== null) await endCountersign(control, vouched.replaced, "superseded");
      return ok(vouched.developer, 201);
    }
    if (parts[2] === "developers" && parts.length === 4 && request.method === "DELETE") {
      const handle = decodeURIComponent(parts[3] ?? "").replace(/^@/, "");
      const countersign = await accounts.unvouch(organization, handle);
      if (countersign === null)
        return apiError(404, "SF7001", `@${handle} is not one of the developers of ${org}.`);
      return ok({ handle, countersign, revoked: await endCountersign(control, countersign) });
    }
    return apiError(405, "SF7001", "GET, POST {handle}, or DELETE …/developers/{handle}.");
  }

  // /v1/orgs/{org}/apps/{app}[/deploys|/rollbacks]
  if (parts[0] === "orgs" && parts[2] === "apps" && parts.length >= 4) {
    const app = parts[3] ?? "";
    const organization = await memberOf(org);
    if (organization === null)
      return apiError(
        403,
        "SF7002",
        `You cannot deploy to ${org}: it is not an Organization of your account, and it does not count you among its developers.`,
      );
    const place = await placed();
    if (place === null) return noInstance();
    const host = door.orgHost(place.storage);
    // What runs in the Organization is its owner's to read, whoever made the app: a log can hold
    // what its people wrote. A developer it vouches for reads their own apps.
    const read = request.method === "GET" ? telemetryRead(parts.slice(4), url) : null;
    if (read !== null) {
      if (organization.owner !== signed.account && app.split(".")[0] !== signed.handle)
        return apiError(
          403,
          "SF7002",
          `Only the owner of ${org} reads the logs of ${app}: it is not one of your apps.`,
        );
      if (!read.ok) return apiError(400, "SF7001", read.message);
      const found = await host.readTelemetry(app, read.op, read.args);
      return found === null
        ? apiError(404, "SF7001", `There is no app ${app} in ${label}.`)
        : ok(found);
    }
    if (parts.length === 5 && parts[4] === "mails" && request.method === "GET") {
      if (organization.owner !== signed.account && app.split(".")[0] !== signed.handle)
        return apiError(
          403,
          "SF7002",
          `Only the owner of ${org} reads the mails of ${app}: it is not one of your apps.`,
        );
      const asked = Number(url.searchParams.get("limit") ?? 50);
      const limit = Number.isInteger(asked) ? Math.min(Math.max(asked, 1), MAILS) : 50;
      const mails = await host.appMails(app, limit);
      return mails === null
        ? apiError(404, "SF7001", `There is no app ${app} in ${label}.`)
        : ok({ mails });
    }
    if (parts.length === 5 && (parts[4] === "mail-sender" || parts[4] === "mail-tests")) {
      if (organization.owner !== signed.account)
        return apiError(403, "SF7002", `Only the owner of ${org} sets how its apps send mail.`);
      const noApp = () => apiError(404, "SF7001", `There is no app ${app} in ${label}.`);
      if (parts[4] === "mail-tests") {
        const { to } = (body() ?? {}) as { to?: unknown };
        if (request.method !== "POST" || typeof to !== "string" || !EMAIL.test(to))
          return apiError(400, "SF7001", "POST {to}: the address to write to.");
        const tested = await host.testMail(app, to);
        return tested === null ? noApp() : ok(tested);
      }
      if (request.method === "GET") {
        const sender = await host.mailSender(app);
        return sender === undefined ? noApp() : ok({ sender });
      }
      const by = `@${signed.handle}`;
      if (request.method === "DELETE")
        return (await host.setMailSender(app, null, by)) ? ok({ sender: null }) : noApp();
      const sender = senderIn(body());
      if (request.method !== "POST" || typeof sender === "string")
        return apiError(
          400,
          "SF7001",
          typeof sender === "string" ? sender : "GET, DELETE, or POST a mail server.",
        );
      if (!(await host.setMailSender(app, sender, by))) return noApp();
      const { password: _never, ...shown } = sender;
      return ok({ sender: shown });
    }
    if (parts[4] === "chat-channels" || (parts.length === 5 && parts[4] === "chat-tests")) {
      if (organization.owner !== signed.account)
        return apiError(403, "SF7002", `Only the owner of ${org} sets where its apps post.`);
      const noApp = () => apiError(404, "SF7001", `There is no app ${app} in ${label}.`);
      if (parts.length === 5 && parts[4] === "chat-channels" && request.method === "GET") {
        const found = await host.chatChannels(app, CHATS);
        return found === null ? noApp() : ok(found);
      }
      const removed = request.method === "DELETE" && parts.length === 6;
      const { name, address } = (removed ? { name: parts[5] } : (body() ?? {})) as {
        name?: unknown;
        address?: unknown;
      };
      if (!removed && (request.method !== "POST" || parts.length !== 5))
        return apiError(405, "SF7001", "GET, POST {name, address}, or DELETE …/{name}.");
      if (typeof name !== "string" || !CHAT_CHANNEL.test(name))
        return apiError(400, "SF7001", "`name` is the app's name of a channel, such as sales.");
      if (parts[4] === "chat-tests") {
        const tested = await host.testChat(app, name);
        return tested === null ? noApp() : ok(tested);
      }
      const tool = typeof address === "string" ? chatTool(address) : null;
      if (!removed && tool === null)
        return apiError(
          400,
          "SF7001",
          "`address` is neither a Slack incoming webhook nor a Teams workflow.",
        );
      const given = removed ? null : String(address);
      if (!(await host.connectChat(app, name, given, `@${signed.handle}`))) return noApp();
      return ok({ channel: removed ? null : { name, tool } });
    }
    // What an app may use: read by the same people, set by the owner alone.
    if (parts.length === 5 && parts[4] === "quotas") {
      const owns = organization.owner === signed.account;
      if (!owns && (request.method !== "GET" || app.split(".")[0] !== signed.handle))
        return apiError(
          403,
          "SF7002",
          request.method === "GET"
            ? `Only the owner of ${org} reads the quotas of ${app}: it is not one of your apps.`
            : `Only the owner of ${org} sets the quotas of its apps.`,
        );
      if (request.method !== "GET" && request.method !== "POST")
        return apiError(405, "SF7001", "GET, or POST {name, limit}.");
      const set = operations["admin.quotas.set"].args.omit({ app: true }).safeParse(body());
      if (request.method === "POST" && !set.success)
        return apiError(400, "SF7001", `The quota is malformed: ${set.error.message}`);
      const found = await host.appQuotas(app, request.method === "POST" ? set.data : undefined);
      if (found === null) return apiError(404, "SF7001", `There is no app ${app} in ${label}.`);
      return "message" in found ? apiError(409, "SF7001", found.message) : ok(found);
    }
    // Which sites may show its pages in a frame: the owner's to say.
    if (parts.length === 5 && parts[4] === "embeds") {
      if (organization.owner !== signed.account)
        return apiError(403, "SF7002", `Only the owner of ${org} says which sites show its apps.`);
      if (request.method !== "GET" && request.method !== "POST")
        return apiError(405, "SF7001", "GET, or POST {sites}.");
      const set = operations["admin.embeds.set"].args.omit({ app: true }).safeParse(body());
      if (request.method === "POST" && !set.success)
        return apiError(400, "SF7001", `The sites are malformed: ${set.error.message}`);
      const found = await host.appEmbeds(
        app,
        request.method === "POST" ? set.data?.sites : undefined,
      );
      return found === null
        ? apiError(404, "SF7001", `There is no app ${app} in ${label}.`)
        : ok(found);
    }
    // Pausing an app, or running it again, is its owner's, whoever made it.
    if (parts.length === 5 && parts[4] === "pause") {
      if (organization.owner !== signed.account)
        return apiError(403, "SF7002", `Only the owner of ${org} pauses its apps.`);
      if (request.method !== "GET" && request.method !== "POST")
        return apiError(405, "SF7001", "GET, or POST {paused, message} or {mails}.");
      const asked = request.method === "POST" ? pauseRequest(body()) : undefined;
      if (asked === null)
        return apiError(
          400,
          "SF7001",
          "POST {paused: true or false, message}, or {mails: send or drop}.",
        );
      const found =
        asked === undefined
          ? await host.appPause(app)
          : "mails" in asked
            ? await host.settleHeldMails(app, asked.mails)
            : await host.setAppPause(app, asked, signed.account);
      if (found === null) return apiError(404, "SF7001", `There is no app ${app} in ${label}.`);
      return "refused" in found ? apiError(409, "SF6005", found.refused) : ok(found);
    }
    // How long its tables keep their rows: the Organization answers for it, not the developer.
    if (parts.length === 5 && parts[4] === "retention") {
      if (organization.owner !== signed.account)
        return apiError(
          403,
          "SF7002",
          `Only the owner of ${org} sets how long its apps keep data.`,
        );
      if (request.method !== "GET" && request.method !== "POST")
        return apiError(405, "SF7001", "GET, or POST {table, days, sure}.");
      const asked = request.method === "POST" ? retentionRequest(body()) : undefined;
      if (asked === null)
        return apiError(
          400,
          "SF7001",
          "POST {table, days: 1 to 36500, null for no end or declared, sure: true or false}.",
        );
      const found = await host.retention(
        app,
        asked === undefined ? undefined : { ...asked, by: signed.account },
      );
      if (found === null) return apiError(404, "SF7001", `There is no app ${app} in ${label}.`);
      return "refused" in found ? apiError(409, "SF7001", found.refused) : ok(found);
    }
    // Removing an app too.
    if (parts.length === 5 && parts[4] === "removal") {
      if (organization.owner !== signed.account)
        return apiError(403, "SF7002", `Only the owner of ${org} removes its apps.`);
      if (!["GET", "POST", "DELETE"].includes(request.method))
        return apiError(405, "SF7001", "GET, POST {days, force}, or DELETE to put it back.");
      const asked = removalRequest(body());
      if (asked === null)
        return apiError(
          400,
          "SF7001",
          `POST {days: 0 to ${REMOVED_DAYS.max}, force: true or false}.`,
        );
      const found =
        request.method === "GET"
          ? await host.removalPlan(app)
          : request.method === "POST"
            ? await host.removeApp(app, asked, signed.account)
            : await host.putBackApp(app, signed.account);
      if (found === null)
        return apiError(
          404,
          "SF7001",
          request.method === "DELETE"
            ? `${app} is not among the apps removed from ${label}.`
            : `There is no app ${app} in ${label}.`,
        );
      return "refused" in found ? apiError(409, "SF7009", found.refused) : ok(found);
    }
    const [owner] = app.split(".");
    if (owner !== org && owner !== signed.handle)
      return apiError(
        403,
        "SF7002",
        `${app} belongs to ${owner}, neither to ${org} nor to you (@${signed.handle}).`,
      );
    if (parts.length === 5 && parts[4] === "deploys" && request.method === "POST") {
      const parsed = DeployRequestSchema.safeParse(body());
      if (!parsed.success)
        return apiError(400, "SF7001", `The deploy request is malformed: ${parsed.error.message}`);
      const deployRequest = parsed.data;
      if (deployRequest.organization !== org || deployRequest.app !== app)
        return apiError(400, "SF7001", "The request names another Organization or app.");
      const problems = deployRequestProblems(deployRequest);
      if (problems.includes("source_too_large"))
        return apiError(413, "SF7011", "The source is larger than a deploy allows (200 MB).");
      if (problems.length > 0)
        return apiError(400, "SF7001", `The deploy request is malformed: ${problems.join(", ")}.`);
      const { from } = deployRequest;
      if (from.kind === "bundle") {
        if (from.distribution !== "development")
          return apiError(
            400,
            "SF7001",
            "A bundle built on a workstation goes up as a development version: send the source.",
          );
        if (from.bundle.size > BLOB_BYTES)
          return apiError(413, "SF7011", "The bundle is larger than Forgeron Cloud takes.");
        if (!(await host.developerMode()).enabled)
          return apiError(
            409,
            "SF7009",
            `${label} takes no development version: its owner turns developer mode on first.`,
          );
      }
      const store = door.blobs();
      if (store === null) return apiError(503, "SF7009", "Forgeron Cloud keeps no files.");
      const digests =
        from.kind === "source"
          ? [...new Set(from.files.map((f) => f.digest))]
          : [from.bundle.digest];
      const missing: string[] = [];
      for (const digest of digests) if (!(await store.has(blobKey(digest)))) missing.push(digest);
      const id = newId();
      const deploy = await door.deploy(id).create({
        id,
        account: signed.account,
        identity,
        request: deployRequest,
        place,
        domain,
        url: `${url.origin}/v1/deploys/${id}`,
        missing,
      });
      await host.recordDeploy(id, app);
      return ok(deploy, 201);
    }
    if (parts.length === 5 && parts[4] === "rollbacks" && request.method === "POST") {
      const parsed = RollbackRequestSchema.safeParse(body());
      if (!parsed.success)
        return apiError(
          400,
          "SF7001",
          `The rollback request is malformed: ${parsed.error.message}`,
        );
      const result = await host.rollbackInstall(
        app,
        parsed.data.to,
        parsed.data.restore === "before-migration" ? "before-migration" : "code-only",
      );
      const id = newId();
      const deploy = await door.deploy(id).rolledBack({
        id,
        account: signed.account,
        identity,
        place,
        app,
        to: parsed.data.to,
        url: `${url.origin}/v1/deploys/${id}`,
        domain,
        result,
      });
      await host.recordDeploy(id, app);
      return ok(deploy, result.ok ? 201 : 409);
    }
    // The version live in another instance of the Organization, as it is sealed there.
    if (parts.length === 5 && parts[4] === "promotions" && request.method === "POST") {
      const { from } = (body() ?? {}) as { from?: unknown };
      const source = typeof from === "string" ? await control.place(from) : null;
      if (source === null || source.organization !== org || source.address === place.address)
        return apiError(400, "SF7001", `POST {from: the address of another instance of ${org}}.`);
      const live = (await door.orgHost(source.storage).installState(app))?.current;
      const found = await sealedFiles(door, source, app, live?.digest);
      if (found === null)
        return apiError(
          404,
          "SF7001",
          live
            ? `${app} ${live.version} was not deployed to ${source.address}: install it from where it came.`
            : `${app} is not live in ${source.address}.`,
        );
      await control.prepareTrust(place.address);
      const id = newId();
      const deploy = await door.deploy(id).promoted({
        id,
        account: signed.account,
        identity,
        place,
        app,
        source: found.id,
        url: `${url.origin}/v1/deploys/${id}`,
        domain,
      });
      await host.recordDeploy(id, app);
      return ok(deploy, 201);
    }
    if (parts.length === 7 && parts[4] === "versions" && parts[6] === "bundle") {
      if (request.method !== "GET") return apiError(405, "SF7001", "GET a bundle.");
      const version = decodeURIComponent(parts[5] ?? "");
      const state = await host.installState(app);
      const kept = [state?.current, state?.pending?.release, ...(state?.kept ?? [])];
      const digest = kept.find((r) => r?.version === version)?.digest;
      const found = await sealedFiles(door, place, app, digest);
      if (found === null)
        return apiError(
          404,
          "SF7001",
          `${label} keeps no ${app} ${version} that was deployed to it.`,
        );
      const archive = await writeZip(
        Object.entries(found.files)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([path, bytes]) => ({ path, bytes })),
      );
      return new Response(archive, {
        headers: { ...NO_STORE, "content-type": "application/octet-stream" },
      });
    }
    if (parts.length === 4 && request.method === "GET") {
      const state = await host.installState(app);
      const history = await host.installHistory(app);
      const slug = app.slice(app.indexOf(".") + 1);
      const release = (r: { version: string; digest: string; receivedAt: string } | null) =>
        r === null ? null : { version: r.version, digest: r.digest, receivedAt: r.receivedAt };
      return ok({
        organization: org,
        app,
        address: `${appOrigin(slug, place.address, domain)}/`,
        live: release(state?.current ?? null),
        waiting: state?.pending ? release(state.pending.release) : null,
        kept: (state?.kept ?? []).map((r) => release(r)),
        history: history.slice(-20),
      });
    }
    return apiError(404, "SF7001", "Nothing here.");
  }

  // /v1/deploys/{id}[/start|/events|/seal|/confirm|/cancel]
  if (parts[0] === "deploys" && parts.length >= 2) {
    const id = parts[1] ?? "";
    if (!DEPLOY_ID.test(id)) return apiError(404, "SF7001", "There is no such deploy.");
    const deploy = door.deploy(id);
    if ((await deploy.owner()) !== signed.account)
      return apiError(404, "SF7001", "There is no such deploy.");
    const action = parts[2];
    if (action === undefined && request.method === "GET") return ok(await deploy.advance());
    if (action === "events" && request.method === "GET") {
      const after = Number(url.searchParams.get("after") ?? "0");
      await deploy.advance();
      const events = await deploy.events(Number.isFinite(after) ? after : 0);
      return new Response(events.map((e) => `${JSON.stringify(e)}\n`).join(""), {
        headers: { ...NO_STORE, "content-type": "application/x-ndjson" },
      });
    }
    if (request.method !== "POST") return apiError(405, "SF7001", "Not a call of a deploy.");
    if (action === "start") {
      const started = await deploy.start();
      if (!started.ok)
        return apiError(409, started.code, started.message, {
          retryable: started.code === "SF7003",
          ...(started.missing ? { missing: started.missing } : {}),
        });
      return ok(started.deploy);
    }
    if (action === "seal") {
      const { organization } = await deploy.view();
      const target = await memberOf(organization);
      if (target === null)
        return apiError(
          403,
          "SF7002",
          `${organization} no longer counts you among its developers.`,
        );
      const entry = await publisherEntry(body(), device, accounts, [target]);
      if (entry instanceof Response) return entry;
      await control.prepareTrust((await deploy.place()).address);
      const sealed = await deploy.seal(entry);
      if (!sealed.ok) return apiError(409, sealed.code, sealed.message);
      return ok(sealed.deploy);
    }
    if (action === "confirm") {
      const parsed = DeployConfirmSchema.safeParse(body());
      if (!parsed.success) return apiError(400, "SF7001", "Name the migrations you confirm.");
      const confirmed = await deploy.confirm(parsed.data.migrations);
      if (!confirmed.ok) return apiError(409, confirmed.code, confirmed.message);
      return ok(confirmed.deploy);
    }
    if (action === "cancel") return ok(await deploy.cancel());
    return apiError(404, "SF7001", "Nothing here.");
  }
  return apiError(404, "SF7001", "Nothing here.");
}
