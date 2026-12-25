/**
 * Forgeron's revocation list, where it is made (C9): one Durable Object of the Seal Worker holds
 * the entries and signs the list with the revocation key, which only that Worker has. The list
 * is append-only and its `sequence` only goes up, so a server that holds one can never be taken
 * back to an older one. The control plane reads it and gives it to every Organization; a
 * self-hosted server fetches the same envelope (`GET /v1/revocations`).
 */
import { DurableObject } from "cloudflare:workers";
import {
  REVOCATIONS_FORMAT,
  RevocationSchema,
  STOP_LIFT_FORMAT,
  STOP_ORDER_FORMAT,
  StopLiftSchema,
  StopOrderSchema,
  RevocationsSchema,
  TRUST_PAYLOAD_TYPES,
  preAuthEncoding,
  type Revocation,
  type StopLift,
  type StopOrder,
  type TrustEnvelope,
} from "@stackforge/contracts/trust";
import { toBase64 } from "@stackforge/host-core/bytes";
import { ulid } from "@stackforge/host-core/ids";

import { localSigner, type Signer } from "./signer.ts";

/** The bindings of the list. */
export interface RevocationBindings {
  /** The revocation authority's id in the trust root (`forgeron-revocation-1`). */
  SF_REVOCATION_ID?: string;
  /** Its private key, Ed25519 PKCS #8 in base64: a secret of the Seal Worker alone. */
  SF_REVOCATION_KEY?: string;
  /** The review authority and its key: the second signature of a stop order. */
  SF_REVIEW_ID?: string;
  SF_REVIEW_KEY?: string;
}

/** The dangerous versions the operator pauses; the id and time are the Seal Worker's own. */
export type NewStop = Omit<StopOrder, "format" | "id" | "issuedAt">;

/** What the operator revokes; the time is the Seal Worker's own. */
export type NewRevocation = Omit<Revocation, "revokedAt">;

export type RevocationRefusal = "not_configured" | "malformed" | "own_key" | "unknown_order";

/** The list as it goes out. */
export interface SignedRevocations {
  sequence: number;
  envelope: TrustEnvelope;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A list is signed again once it is a day old, and is good for a week (`nextUpdate`). */
const SIGN_AGAIN_MS = DAY_MS;
const GOOD_FOR_MS = 7 * DAY_MS;

const rfc3339 = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export class RevocationsObject extends DurableObject<RevocationBindings> {
  constructor(ctx: DurableObjectState, env: RevocationBindings) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS revocation (kind TEXT NOT NULL,
      subject TEXT NOT NULL, reason TEXT NOT NULL, revoked_at TEXT NOT NULL,
      compromised_at TEXT, PRIMARY KEY (kind, subject))`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS stop (id TEXT PRIMARY KEY,
      stop_order TEXT NOT NULL, lift TEXT)`);
    ctx.storage.sql
      .exec(`CREATE TABLE IF NOT EXISTS signed (one INTEGER PRIMARY KEY CHECK (one = 1),
      sequence INTEGER NOT NULL, issued INTEGER NOT NULL, envelope TEXT NOT NULL)`);
  }

  async #signer(): Promise<Signer | null> {
    const { SF_REVOCATION_ID: id, SF_REVOCATION_KEY: key } = this.env;
    return id === undefined || key === undefined ? null : localSigner(id, key);
  }

  /**
   * Revokes `entry` and gives the new list. The same thing again changes one fact only: a key
   * turns out to have been stolen earlier than was thought. The date of a theft never moves
   * later, and a key revoked with no date never gets one: what was refused stays refused.
   */
  async add(
    entry: NewRevocation,
  ): Promise<({ ok: true } & SignedRevocations) | { ok: false; reason: RevocationRefusal }> {
    const signer = await this.#signer();
    if (signer === null) return { ok: false, reason: "not_configured" };
    const parsed = RevocationSchema.safeParse({ ...entry, revokedAt: rfc3339(Date.now()) });
    if (!parsed.success) return { ok: false, reason: "malformed" };
    if (Date.parse(parsed.data.compromisedAt ?? "") > Date.now())
      return { ok: false, reason: "malformed" };
    const { kind, subject, reason, revokedAt, compromisedAt } = parsed.data;
    // The list cannot revoke the key that signs it: a new key and trust root do that.
    if (kind === "authority" && subject === signer.authority)
      return { ok: false, reason: "own_key" };
    return this.ctx.blockConcurrencyWhile(async () => {
      const added = this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO revocation (kind, subject, reason, revoked_at, compromised_at)
          VALUES (?, ?, ?, ?, ?)`,
        kind,
        subject,
        reason,
        revokedAt,
        compromisedAt ?? null,
      ).rowsWritten;
      const earlier =
        added === 0 &&
        compromisedAt !== undefined &&
        this.ctx.storage.sql.exec(
          `UPDATE revocation SET compromised_at = ? WHERE kind = ? AND subject = ?
            AND unixepoch(compromised_at) > unixepoch(?)`,
          compromisedAt,
          kind,
          subject,
          compromisedAt,
        ).rowsWritten > 0;
      return { ok: true as const, ...(await this.#list(signer, added > 0 || earlier)) };
    });
  }

  /** Signs `document` with both keys a stop order needs, or `null` while one is missing. */
  async #signTwice(
    type: "stop-order" | "stop-lift",
    document: StopOrder | StopLift,
  ): Promise<TrustEnvelope | null> {
    const { SF_REVIEW_ID: id, SF_REVIEW_KEY: key } = this.env;
    const revocation = await this.#signer();
    const review = id === undefined || key === undefined ? null : await localSigner(id, key);
    if (revocation === null || review === null) return null;
    const payload = new TextEncoder().encode(JSON.stringify(document));
    const payloadType = TRUST_PAYLOAD_TYPES[type];
    const signatures = [];
    for (const signer of [revocation, review])
      signatures.push({
        keyid: signer.authority,
        sig: toBase64(await signer.sign(preAuthEncoding(payloadType, payload))),
      });
    return { payloadType, payload: toBase64(payload), signatures };
  }

  /** Pauses versions of an app wherever they are in service (C9, stop order). */
  async stop(
    input: NewStop,
  ): Promise<
    ({ ok: true; order: StopOrder } & SignedRevocations) | { ok: false; reason: RevocationRefusal }
  > {
    const now = Date.now();
    const parsed = StopOrderSchema.safeParse({
      ...input,
      format: STOP_ORDER_FORMAT,
      id: `stop_${ulid(now, crypto.getRandomValues(new Uint8Array(10)))}`,
      issuedAt: rfc3339(now),
    });
    if (!parsed.success) return { ok: false, reason: "malformed" };
    const signer = await this.#signer();
    const envelope = await this.#signTwice("stop-order", parsed.data);
    if (signer === null || envelope === null) return { ok: false, reason: "not_configured" };
    return this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(
        "INSERT INTO stop (id, stop_order) VALUES (?, ?)",
        parsed.data.id,
        JSON.stringify(envelope),
      );
      return { ok: true as const, order: parsed.data, ...(await this.#list(signer, true)) };
    });
  }

  /** Ends a stop order: its versions may run again. */
  async lift(
    order: string,
    message?: string,
  ): Promise<({ ok: true } & SignedRevocations) | { ok: false; reason: RevocationRefusal }> {
    const parsed = StopLiftSchema.safeParse({
      format: STOP_LIFT_FORMAT,
      order,
      ...(message === undefined ? {} : { message }),
      issuedAt: rfc3339(Date.now()),
    });
    if (!parsed.success) return { ok: false, reason: "malformed" };
    const signer = await this.#signer();
    const envelope = await this.#signTwice("stop-lift", parsed.data);
    if (signer === null || envelope === null) return { ok: false, reason: "not_configured" };
    return this.ctx.blockConcurrencyWhile(async () => {
      const { sql } = this.ctx.storage;
      if (sql.exec("SELECT id FROM stop WHERE id = ?", order).toArray().length === 0)
        return { ok: false as const, reason: "unknown_order" as const };
      const lifted = sql.exec(
        "UPDATE stop SET lift = ? WHERE id = ? AND lift IS NULL",
        JSON.stringify(envelope),
        order,
      ).rowsWritten;
      return { ok: true as const, ...(await this.#list(signer, lifted > 0)) };
    });
  }

  #stops(): { order: TrustEnvelope; lift?: TrustEnvelope }[] {
    return this.ctx.storage.sql
      .exec("SELECT stop_order, lift FROM stop ORDER BY id")
      .toArray()
      .map((r) => ({
        order: JSON.parse(String(r.stop_order)) as TrustEnvelope,
        ...(r.lift === null ? {} : { lift: JSON.parse(String(r.lift)) as TrustEnvelope }),
      }));
  }

  /** The list now, signed again when it is a day old; `null` without a key. */
  async current(): Promise<SignedRevocations | null> {
    const signer = await this.#signer();
    if (signer === null) return null;
    return this.ctx.blockConcurrencyWhile(() => this.#list(signer, false));
  }

  async #list(signer: Signer, changed: boolean): Promise<SignedRevocations> {
    const held = this.ctx.storage.sql
      .exec("SELECT sequence, issued, envelope FROM signed")
      .toArray()[0];
    const now = Date.now();
    const sequence = Number(held?.sequence ?? 0);
    if (held !== undefined && !changed && now - Number(held.issued) < SIGN_AGAIN_MS)
      return { sequence, envelope: JSON.parse(String(held.envelope)) as TrustEnvelope };
    const stops = this.#stops();
    const list = RevocationsSchema.parse({
      format: REVOCATIONS_FORMAT,
      sequence: sequence + 1,
      issuedAt: rfc3339(now),
      nextUpdate: rfc3339(now + GOOD_FOR_MS),
      entries: this.ctx.storage.sql
        .exec(
          "SELECT kind, subject, reason, revoked_at, compromised_at FROM revocation ORDER BY rowid",
        )
        .toArray()
        .map((r) => ({
          kind: r.kind,
          subject: r.subject,
          reason: r.reason,
          revokedAt: r.revoked_at,
          ...(r.compromised_at === null ? {} : { compromisedAt: r.compromised_at }),
        })),
      ...(stops.length === 0 ? {} : { stops }),
    });
    const payload = new TextEncoder().encode(JSON.stringify(list));
    const payloadType = TRUST_PAYLOAD_TYPES.revocations;
    const sig = await signer.sign(preAuthEncoding(payloadType, payload));
    const envelope: TrustEnvelope = {
      payloadType,
      payload: toBase64(payload),
      signatures: [{ keyid: signer.authority, sig: toBase64(sig) }],
    };
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO signed (one, sequence, issued, envelope) VALUES (1, ?, ?, ?)",
      list.sequence,
      now,
      JSON.stringify(envelope),
    );
    return { sequence: list.sequence, envelope };
  }
}
