/**
 * host-api/1 (C4) in TypeScript: the order of the Trust checks, the audit, and every op, on a
 * SQLite driver. The in-memory host of tests (HostFake) and the App Host of Forgeron Cloud run
 * this same code; the Rust host of the Local Runtime answers the same, which the conformance
 * suite checks.
 */
import {
  HostCall,
  hostError,
  limits,
  operations,
  permissionOps,
  type AuditEvent,
  type HostReply,
  type OpName,
  type RecordingHeader,
} from "@stackforge/contracts/host-api";
import type { z } from "zod";

import { byteLength, fromBase64 } from "./bytes.ts";
import { canonicalJson } from "./canonical.ts";
import { Failure, type AppDatabase } from "./database.ts";
import { sha256 } from "./digest.ts";
import type { HostState } from "./state.ts";

export type Resource = RecordingHeader["resources"][number];
export type Actor = AuditEvent["actor"];
export type Integrity = RecordingHeader["integrity"];
type Call = z.infer<typeof HostCall>;

export interface Mailbox {
  email: string;
  name?: string;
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
  request_id: string | null;
  actor: Actor;
}

/** What the installation says of the app: fixed for the life of a host. */
export interface HostSetup {
  app: { id: string; version: string };
  hostVersion: string;
  resources: Resource[];
  /** Signed agreements of the organization, by data domain. */
  agreements: string[];
  /** Trust permissions granted to the app (`email.send`). */
  grants: string[];
  integrity: Integrity;
}

/** Where the audit goes: the host only appends, chained by hash. */
export interface AuditLog {
  lastHash(): string | null;
  nextSeq(): number;
  append(event: AuditEvent): void;
}

/** A database resource: the in-memory host runs it here, a cloud host in its own object. */
export interface DatabaseAccess {
  query(name: string, args: unknown): unknown;
  batch(name: string, statements: unknown[]): unknown;
}

export interface HostDeps {
  state: HostState;
  databases: DatabaseAccess;
  audit: AuditLog;
  now(): string;
  nextId(prefix: string): string;
  /** Who a ticket stands for, or undefined when the host does not know it (or its MAC fails). */
  actor(ticket: string): Actor | undefined | Promise<Actor | undefined>;
  secret(name: string): string | undefined;
  /** The address of a person of the organization. */
  person(id: string): Mailbox | undefined;
  /** The address the app sends from: the host chooses it, the app only names itself. */
  sender(appId: string, fromName: string | undefined): Mailbox;
  /** Whether this host sends mail on (`queued`) or keeps it (`captured`, development). */
  mailStatus: "queued" | "captured";
  /** Takes a mail the host accepted. */
  mail(message: OutgoingMail): void;
}

/** A database executor on one database of this host, sync on SQLite in memory. */
export function localDatabases(databases: Map<string, AppDatabase>): DatabaseAccess {
  const get = (name: string) => {
    const db = databases.get(name);
    if (!db) throw new Failure(hostError("internal", `No database \`${name}\` in this host.`));
    return db;
  };
  return {
    query: (name, args) => get(name).query(args as never),
    batch: (name, statements) => get(name).batch(statements as never),
  };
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

const writes = new Set(["kv.put", "kv.delete", "blob.put", "blob.delete"]);

export class Host {
  readonly #setup: HostSetup;
  readonly #deps: HostDeps;

  constructor(setup: HostSetup, deps: HostDeps) {
    this.#setup = setup;
    this.#deps = deps;
  }

  get setup(): HostSetup {
    return this.#setup;
  }

  /** Answers one call. Never throws for a refusal: every failure is a HostReply. */
  async call(input: unknown): Promise<HostReply> {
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
      const known = await this.#deps.actor(call.ctx.ticket);
      if (!known) return deny(fail("ticket_invalid", "The ticket is unknown or expired."), actor);
      actor = known;
    }
    if (call.op === "host.hello") return ok(this.#hello());

    // An op without resource is guarded by its Trust permission, and is a sensitive access.
    const permission = (permissionOps as Record<string, string | undefined>)[call.op];
    if (permission !== undefined) {
      if (!this.#setup.grants.includes(permission)) {
        return deny(
          fail(
            "permission_denied",
            `The permission \`${permission}\` is not granted to this app.`,
            { permission },
          ),
          actor,
        );
      }
      if (this.#setup.integrity === "modified") {
        return deny(
          fail("integrity_degraded", "This installation was modified: sending is paused."),
          actor,
        );
      }
      this.#record(call, "allow", null, actor, undefined, permission);
      return this.#guard(() =>
        this.#email(call, actor, operations["email.send"].args.parse(call.args)),
      );
    }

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
    const reply = await this.#guard(() => this.#execute(call.op, resource, args));
    return !reply.ok && reply.error.kind === "permission_denied"
      ? deny(reply, actor, resource)
      : reply;
  }

  async #guard(run: () => unknown): Promise<HostReply> {
    try {
      return ok(await run());
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      return { ok: false, error: error.error };
    }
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

  #execute(op: OpName, resource: Resource, a: Record<string, unknown>): unknown {
    const { state, databases } = this.#deps;
    const name = resource.name;
    switch (op) {
      case "database.query":
        return databases.query(name, a);
      case "database.batch":
        return databases.batch(name, a.statements as unknown[]);
      case "kv.get":
      case "kv.put":
      case "kv.delete":
      case "kv.list":
        return state.kv(op, name, a);
      case "blob.head":
      case "blob.get":
      case "blob.put":
      case "blob.delete":
      case "blob.list":
        return state.blob(op, name, a);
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
      case "secret.get": {
        const value = this.#deps.secret(name);
        if (value === undefined) {
          throw new Failure(
            hostError("unavailable", `The secret \`${name}\` is declared but has no value yet.`),
          );
        }
        return { value };
      }
      case "step.get":
        return state.stepGet(name, a);
      case "step.put":
        return state.stepPut(name, a);
      default:
        throw new Failure(hostError("unknown_op", `The op ${op} is not served by this host.`));
    }
  }

  #email(call: Call, actor: Actor, a: z.output<(typeof operations)["email.send"]["args"]>) {
    const { state } = this.#deps;
    const status = this.#deps.mailStatus;
    const known = a.idempotency_key === undefined ? null : state.mailKey(a.idempotency_key);
    if (known !== null) return { message_id: known, deduplicated: true, status };
    const resolve = (r: (typeof a.to)[number]): Mailbox => {
      if ("email" in r) return r;
      const person = this.#deps.person(r.person);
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
    const id = this.#deps.nextId("eml");
    if (a.idempotency_key !== undefined) state.rememberMailKey(a.idempotency_key, id);
    this.#deps.mail({
      message_id: id,
      at: this.#deps.now(),
      from: this.#deps.sender(this.#setup.app.id, a.from_name),
      to,
      cc,
      bcc,
      reply_to: a.reply_to ?? null,
      subject: a.subject,
      text: a.text ?? null,
      html: a.html ?? null,
      attachments: files,
      tag: a.tag ?? null,
      request_id: call.ctx?.request_id ?? null,
      actor,
    });
    return { message_id: id, deduplicated: false, status };
  }

  #record(
    call: Call,
    decision: "allow" | "deny",
    reason: string | null,
    actor: Actor,
    resource: Resource | undefined,
    permission: string | null,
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
      data_domain: resource?.data_domain ?? null,
      permission,
      prev_hash: audit.lastHash(),
    };
    audit.append({ ...body, hash: sha256(canonicalJson(body)) });
  }
}
