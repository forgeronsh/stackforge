import { createHash } from "node:crypto";

import {
  HostCall,
  RecordingHeader,
  hostError,
  limits,
  operations,
  permissionOps,
  type AuditEvent,
  type HostReply,
  type OpName,
} from "@stackforge/contracts/host-api";
import type { z } from "zod";

import { canonicalJson, sha256 } from "./canonical.ts";
import { Failure, FakeDatabase } from "./database.ts";

type Header = z.infer<typeof RecordingHeader>;
type Resource = Header["resources"][number];
type Call = z.infer<typeof HostCall>;
type Actor = AuditEvent["actor"];

interface KvEntry {
  value: Buffer;
  metadata: Record<string, string> | null;
  expires_at: string | null;
}
interface BlobEntry {
  body: Buffer;
  content_type: string | null;
  metadata: Record<string, string>;
  uploaded_at: string;
  etag: string;
}

export interface Mailbox {
  email: string;
  name?: string;
}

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
  request_id: string | null;
  actor: Actor;
}

/** The address a development host sends from; on Forgeron Cloud, the Organization's own. */
export const devSender = (appId: string): string => `${appId}@apps.localhost`;

/**
 * An in-memory host that answers host-api/1 calls exactly as the Rust host must: the same order
 * of checks, the same errors, the same audit. Tests of app code use it instead of a real host,
 * and the recordings of fixtures/host-api/ replay against it.
 */
export class HostFake {
  readonly audit: AuditEvent[] = [];
  /** Every mail sent, oldest first: a fake host never sends, it keeps them. */
  readonly outbox: CapturedMail[] = [];
  readonly #mailKeys = new Map<string, string>();
  readonly #header: Header;
  readonly #databases = new Map<string, FakeDatabase>();
  readonly #kv = new Map<string, Map<string, KvEntry>>();
  readonly #blobs = new Map<string, Map<string, BlobEntry>>();
  readonly #dedup = new Map<string, string>();
  readonly #timers = new Map<string, { id: string; key: string | null }>();
  readonly #steps = new Map<string, unknown>();
  #counter = 0;
  readonly #person: (id: string) => Mailbox | undefined;

  /**
   * `person` answers for the people the header does not list: testApp gives every person an
   * address, so that an app's test needs no directory. The recordings list them all.
   */
  constructor(
    header: z.input<typeof RecordingHeader>,
    options: { person?: (id: string) => Mailbox | undefined } = {},
  ) {
    this.#header = RecordingHeader.parse(header);
    this.#person = options.person ?? (() => undefined);
    for (const resource of this.#header.resources) {
      if (resource.kind === "database")
        this.#databases.set(
          resource.name,
          new FakeDatabase(resource.migrations ?? [], resource.data_mode === "read"),
        );
      if (resource.kind === "kv") this.#kv.set(resource.name, new Map());
      if (resource.kind === "blob") this.#blobs.set(resource.name, new Map());
    }
  }

  /** Answers one call. Never throws: every failure is a HostReply. */
  call(input: unknown): HostReply {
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

    let actor: Actor = { kind: "none", id: null };
    if (call.ctx?.ticket !== undefined) {
      const known = this.#header.tickets[call.ctx.ticket];
      if (!known) return deny(fail("ticket_invalid", "The ticket is unknown or expired."), actor);
      actor = known;
    }
    if (call.op === "host.hello") return ok(this.#hello());

    // An op without resource is guarded by its Trust permission, and is a sensitive access.
    const permission = (permissionOps as Record<string, string | undefined>)[call.op];
    if (permission !== undefined) {
      if (!this.#header.grants.includes(permission)) {
        return deny(
          fail(
            "permission_denied",
            `The permission \`${permission}\` is not granted to this app.`,
            {
              permission,
            },
          ),
          actor,
        );
      }
      if (this.#header.integrity === "modified") {
        return deny(
          fail("integrity_degraded", "This installation was modified: sending is paused."),
          actor,
        );
      }
      this.#record(call, "allow", null, actor, undefined, permission);
      try {
        return ok(this.#email(call, actor, operations["email.send"].args.parse(call.args)));
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        return { ok: false, error: error.error };
      }
    }

    const kind = operations[call.op].kind;
    const resource = this.#header.resources.find(
      (r) => r.kind === kind && r.name === call.resource,
    );
    if (!resource) {
      return deny(
        fail(
          "resource_not_declared",
          `The ${kind} \`${call.resource}\` is not declared in the manifest.`,
          {
            permission: `${kind}:${call.resource}`,
          },
        ),
        actor,
      );
    }
    if (resource.data_domain !== undefined) {
      const domain = resource.data_domain;
      if (!this.#header.agreements.includes(domain)) {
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
    const writes = ["kv.put", "kv.delete", "blob.put", "blob.delete"].includes(call.op);
    if (resource.data_mode === "read" && writes) {
      return deny(
        fail(
          "permission_denied",
          `The data domain \`${resource.data_domain}\` is granted for reading only.`,
          {
            data_domain: resource.data_domain,
          },
        ),
        actor,
        resource,
      );
    }
    const sensitive = resource.data_domain !== undefined || call.op === "secret.get";
    if (sensitive && this.#header.integrity === "modified") {
      return deny(
        fail("integrity_degraded", "This installation was modified: sensitive data is paused."),
        actor,
        resource,
      );
    }

    // A sensitive access is audited once it passes the Trust checks, whatever the op then returns.
    if (sensitive) this.#record(call, "allow", null, actor, resource, null);
    const args = operations[call.op].args.parse(call.args);
    try {
      return ok(this.#execute(call.op, resource, args as never));
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      const reply: HostReply = { ok: false, error: error.error };
      return error.error.kind === "permission_denied" ? deny(reply, actor, resource) : reply;
    }
  }

  #hello() {
    return {
      api: "host-api/1",
      host_version: "0.0.0-fake",
      app: this.#header.app,
      resources: this.#header.resources.map(({ kind, name }) => ({ kind, name })),
      limits: { ...limits },
      integrity: {
        status: this.#header.integrity,
        banner:
          this.#header.integrity === "official"
            ? null
            : this.#header.integrity === "modified"
              ? "This installation was modified."
              : this.#header.integrity === "community"
                ? "Unofficial version of Stackforge, not verified by Forgeron."
                : "Development host.",
      },
    };
  }

  // The op table is wide; each branch is one op of ops.ts.
  #execute(op: OpName, resource: Resource, args: Record<string, never>): unknown {
    const a = args as Record<string, unknown>;
    switch (op) {
      case "database.query":
        return this.#db(resource).query(a as never);
      case "database.batch":
        return this.#db(resource).batch((a as { statements: never[] }).statements);
      case "kv.get":
      case "kv.put":
      case "kv.delete":
      case "kv.list":
        return this.#kvOp(op, this.#kv.get(resource.name)!, a);
      case "blob.head":
      case "blob.get":
      case "blob.put":
      case "blob.delete":
      case "blob.list":
        return this.#blobOp(op, this.#blobs.get(resource.name)!, a);
      case "queue.send":
        return this.#send(resource.name, a);
      case "queue.send_batch": {
        const messages = a.messages as Array<Record<string, unknown>>;
        return { message_ids: messages.map((m) => this.#send(resource.name, m).message_id) };
      }
      case "schedule.at": {
        const key = (a.key as string | undefined) ?? null;
        const slot = `${resource.name}:${key ?? `#${this.#counter + 1}`}`;
        const replaced = key !== null && this.#timers.has(slot);
        const id = this.#nextId("tmr");
        this.#timers.set(slot, { id, key });
        return { id, replaced };
      }
      case "schedule.cancel": {
        for (const [slot, timer] of this.#timers) {
          if (
            slot.startsWith(`${resource.name}:`) &&
            (timer.id === a.id || (a.key !== undefined && timer.key === a.key))
          ) {
            this.#timers.delete(slot);
            return { cancelled: true };
          }
        }
        return { cancelled: false };
      }
      case "secret.get": {
        const value = this.#header.secrets[resource.name];
        if (value === undefined) {
          throw new Failure(
            hostError(
              "unavailable",
              `The secret \`${resource.name}\` is declared but has no value yet.`,
            ),
          );
        }
        return { value };
      }
      case "step.get": {
        const slot = `${resource.name}\u0000${a.run_id as string}\u0000${a.step as string}`;
        return this.#steps.has(slot)
          ? { found: true, value: this.#steps.get(slot) }
          : { found: false, value: null };
      }
      case "step.put": {
        if (JSON.stringify(a.value).length > limits.step_value_bytes) {
          throw new Failure(
            hostError("too_large", `A step value holds at most ${limits.step_value_bytes} bytes.`),
          );
        }
        const slot = `${resource.name}\u0000${a.run_id as string}\u0000${a.step as string}`;
        if (this.#steps.has(slot)) return { stored: false };
        this.#steps.set(slot, a.value);
        return { stored: true };
      }
      default:
        throw new Failure(hostError("unknown_op", `The op ${op} is not served by this host.`));
    }
  }

  #db(resource: Resource): FakeDatabase {
    return this.#databases.get(resource.name)!;
  }

  #kvOp(op: OpName, store: Map<string, KvEntry>, a: Record<string, unknown>) {
    const now = this.#header.now;
    const live = (entry: KvEntry | undefined) =>
      entry && (entry.expires_at === null || entry.expires_at > now) ? entry : undefined;
    if (op === "kv.get") {
      const entry = live(store.get(a.key as string));
      if (!entry) return { value: null, metadata: null, expires_at: null };
      return {
        value: entry.value.toString(a.encoding === "base64" ? "base64" : "utf8"),
        metadata: entry.metadata,
        expires_at: entry.expires_at,
      };
    }
    if (op === "kv.put") {
      const value = Buffer.from(a.value as string, a.encoding === "base64" ? "base64" : "utf8");
      if (value.length > limits.kv_value_bytes)
        throw new Failure(
          hostError("too_large", `A kv value holds at most ${limits.kv_value_bytes} bytes.`),
        );
      const expires =
        a.ttl_seconds !== undefined
          ? new Date(Date.parse(now) + (a.ttl_seconds as number) * 1000)
              .toISOString()
              .replace(".000Z", "Z")
          : ((a.expires_at as string | undefined) ?? null);
      store.set(a.key as string, {
        value,
        metadata: (a.metadata as Record<string, string> | undefined) ?? null,
        expires_at: expires,
      });
      return {};
    }
    if (op === "kv.delete") return { deleted: store.delete(a.key as string) };
    const keys = [...store.keys()]
      .filter((k) => k.startsWith(a.prefix as string) && live(store.get(k)))
      .sort();
    const after =
      a.cursor === null ? null : Buffer.from(a.cursor as string, "base64url").toString("utf8");
    const from = after === null ? keys : keys.filter((k) => k > after);
    const page = from.slice(0, a.limit as number);
    const more = from.length > page.length;
    return {
      keys: page.map((key) => ({
        key,
        metadata: store.get(key)!.metadata,
        expires_at: store.get(key)!.expires_at,
      })),
      cursor: more ? Buffer.from(page.at(-1)!, "utf8").toString("base64url") : null,
    };
  }

  #blobOp(op: OpName, store: Map<string, BlobEntry>, a: Record<string, unknown>) {
    const describe = (key: string, b: BlobEntry) => ({
      key,
      size: b.body.length,
      etag: b.etag,
      content_type: b.content_type,
      uploaded_at: b.uploaded_at,
      metadata: b.metadata,
    });
    const key = a.key as string;
    if (op === "blob.head") {
      const b = store.get(key);
      return { object: b ? describe(key, b) : null };
    }
    if (op === "blob.get") {
      const b = store.get(key);
      if (!b) return { object: null, body: null };
      const range = a.range as { offset: number; length?: number } | undefined;
      const body = range
        ? b.body.subarray(
            range.offset,
            range.length === undefined ? undefined : range.offset + range.length,
          )
        : b.body;
      return { object: describe(key, b), body: body.toString("base64") };
    }
    if (op === "blob.put") {
      const current = store.get(key);
      if (a.if_none_match === "*" && current)
        throw new Failure(hostError("precondition_failed", `The blob \`${key}\` already exists.`));
      if (a.if_match !== undefined && current?.etag !== a.if_match) {
        throw new Failure(
          hostError(
            "precondition_failed",
            `The blob \`${key}\` does not have the etag given in if_match.`,
          ),
        );
      }
      const body = Buffer.from(a.body as string, "base64");
      if (body.length > limits.blob_json_bytes)
        throw new Failure(
          hostError("too_large", "Send blobs this large through the streaming HTTP binding."),
        );
      const entry: BlobEntry = {
        body,
        content_type: (a.content_type as string | undefined) ?? null,
        metadata: (a.metadata as Record<string, string> | undefined) ?? {},
        uploaded_at: this.#header.now,
        etag: createHash("md5").update(body).digest("hex"),
      };
      store.set(key, entry);
      return { object: describe(key, entry) };
    }
    if (op === "blob.delete") {
      let deleted = 0;
      for (const k of a.keys as string[]) if (store.delete(k)) deleted += 1;
      return { deleted };
    }
    const prefix = a.prefix as string;
    const delimiter = a.delimiter as string | undefined;
    const after =
      a.cursor === null ? null : Buffer.from(a.cursor as string, "base64url").toString("utf8");
    const objects: ReturnType<typeof describe>[] = [];
    const prefixes = new Set<string>();
    const keys = [...store.keys()]
      .filter((k) => k.startsWith(prefix) && (after === null || k > after))
      .sort();
    let last: string | null = null;
    let more = false;
    for (const k of keys) {
      if (objects.length + prefixes.size >= (a.limit as number)) {
        more = true;
        break;
      }
      const rest = k.slice(prefix.length);
      const cut = delimiter ? rest.indexOf(delimiter) : -1;
      if (delimiter && cut >= 0) prefixes.add(prefix + rest.slice(0, cut + delimiter.length));
      else objects.push(describe(k, store.get(k)!));
      last = k;
    }
    return {
      objects,
      prefixes: [...prefixes],
      cursor: more && last !== null ? Buffer.from(last, "utf8").toString("base64url") : null,
    };
  }

  #send(queue: string, m: Record<string, unknown>) {
    if (JSON.stringify(m.body).length > limits.queue_message_bytes) {
      throw new Failure(
        hostError(
          "too_large",
          `A queue message holds at most ${limits.queue_message_bytes} bytes.`,
        ),
      );
    }
    const dedup = m.dedup_key as string | undefined;
    if (dedup !== undefined) {
      const known = this.#dedup.get(`${queue}:${dedup}`);
      if (known) return { message_id: known, deduplicated: true };
    }
    const id = this.#nextId("msg");
    if (dedup !== undefined) this.#dedup.set(`${queue}:${dedup}`, id);
    return { message_id: id, deduplicated: false };
  }

  #email(call: Call, actor: Actor, a: z.output<(typeof operations)["email.send"]["args"]>) {
    const known =
      a.idempotency_key === undefined ? undefined : this.#mailKeys.get(a.idempotency_key);
    if (known !== undefined) return { message_id: known, deduplicated: true, status: "captured" };
    const resolve = (r: (typeof a.to)[number]): Mailbox => {
      if ("email" in r) return r;
      const person = this.#header.people[r.person] ?? this.#person(r.person);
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
      ...f,
      bytes: Buffer.from(f.content, "base64"),
    }));
    const size =
      Buffer.byteLength(a.subject) +
      Buffer.byteLength(a.text ?? "") +
      Buffer.byteLength(a.html ?? "") +
      files.reduce((sum, f) => sum + f.bytes.length, 0);
    if (size > limits.email_bytes) {
      throw new Failure(
        hostError("too_large", `A mail holds at most ${limits.email_bytes} bytes.`),
      );
    }
    const id = this.#nextId("eml");
    if (a.idempotency_key !== undefined) this.#mailKeys.set(a.idempotency_key, id);
    this.outbox.push({
      message_id: id,
      at: this.#header.now,
      from: { email: devSender(this.#header.app.id), name: a.from_name ?? this.#header.app.id },
      to,
      cc,
      bcc,
      reply_to: a.reply_to ?? null,
      subject: a.subject,
      text: a.text ?? null,
      html: a.html ?? null,
      attachments: files.map((f) => ({
        filename: f.filename,
        content_type: f.content_type,
        size: f.bytes.length,
        inline_id: f.inline_id ?? null,
      })),
      tag: a.tag ?? null,
      request_id: call.ctx?.request_id ?? null,
      actor,
    });
    return { message_id: id, deduplicated: false, status: "captured" };
  }

  #nextId(prefix: string): string {
    this.#counter += 1;
    return `${prefix}_${String(this.#counter).padStart(4, "0")}`;
  }

  #record(
    call: Call,
    decision: "allow" | "deny",
    reason: string | null,
    actor: Actor,
    resource: Resource | undefined,
    permission: string | null,
  ) {
    const prev = this.audit.at(-1)?.hash ?? null;
    const body = {
      seq: this.audit.length,
      at: this.#header.now,
      app_id: this.#header.app.id,
      app_version: this.#header.app.version,
      op: call.op,
      resource: call.resource,
      decision,
      reason,
      actor,
      request_id: call.ctx?.request_id ?? null,
      data_domain: resource?.data_domain ?? null,
      permission,
      prev_hash: prev,
    };
    this.audit.push({ ...body, hash: sha256(canonicalJson(body)) });
  }
}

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
