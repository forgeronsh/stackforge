/**
 * What Forgeron grants in advance, signed by its review key (C9): a Clearance opens exceptional
 * permissions to people, Organizations or apps, a Partner approval gives an app of a Partner its
 * badge. Both are checked offline by the server that installs the app.
 *
 * The Seal Worker holds the key and signs (`signClearance`, `signPartnerApproval`); the control
 * plane keeps what was signed (`GrantStore`) and hands it to the installs it concerns.
 */
import {
  CLEARANCE_2_FORMAT,
  ClearanceSchema,
  PARTNER_APPROVAL_FORMAT,
  PartnerApprovalSchema,
  TRUST_PAYLOAD_TYPES,
  preAuthEncoding,
  type Clearance,
  type PartnerApproval,
  type TrustEnvelope,
} from "@stackforge/contracts/trust";
import { isExceptional } from "@stackforge/contracts/manifest";
import { toBase64 } from "@stackforge/host-core/bytes";
import { ulid } from "@stackforge/host-core/ids";

import type { Signer } from "./signer.ts";

export type AdvanceClearance = Extract<Clearance, { format: typeof CLEARANCE_2_FORMAT }>;

/** What a reviewer asks to grant; the id and the time are the Seal Worker's own. */
export type NewClearance = Omit<AdvanceClearance, "format" | "id" | "issuedAt">;
export type NewPartnerApproval = Omit<PartnerApproval, "format" | "id" | "issuedAt" | "expiresAt">;

export type GrantRefusal = "not_configured" | "malformed" | "names_nothing" | "too_long";

export interface Signed<T> {
  document: T;
  envelope: TrustEnvelope;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest a grant lasts (C9): 12 months. */
const LONGEST_MS = 366 * DAY_MS;
const APPROVAL_MS = 365 * DAY_MS;

const rfc3339 = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const newId = (prefix: string, now: number) =>
  `${prefix}_${ulid(now, crypto.getRandomValues(new Uint8Array(10)))}`;

async function sign<T>(
  signer: Signer,
  payloadType: TrustEnvelope["payloadType"],
  document: T,
): Promise<Signed<T>> {
  const payload = new TextEncoder().encode(JSON.stringify(document));
  const sig = await signer.sign(preAuthEncoding(payloadType, payload));
  return {
    document,
    envelope: {
      payloadType,
      payload: toBase64(payload),
      signatures: [{ keyid: signer.authority, sig: toBase64(sig) }],
    },
  };
}

/** Signs a Clearance, unless a server would refuse it whole (`clearanceProblems`). */
export async function signClearance(
  signer: Signer,
  input: NewClearance,
  now: number,
): Promise<({ ok: true } & Signed<AdvanceClearance>) | { ok: false; reason: GrantRefusal }> {
  const parsed = ClearanceSchema.safeParse({
    ...input,
    format: CLEARANCE_2_FORMAT,
    id: newId("clr", now),
    issuedAt: rfc3339(now),
  });
  if (!parsed.success || parsed.data.format !== CLEARANCE_2_FORMAT)
    return { ok: false, reason: "malformed" };
  const clearance = parsed.data;
  if (!clearance.permissions.every(isExceptional)) return { ok: false, reason: "malformed" };
  // One that names only places opens the features of Forgeron there, never `system.*`.
  if (
    clearance.publishers === undefined &&
    clearance.apps === undefined &&
    (clearance.places === undefined || clearance.permissions.some((p) => !p.startsWith("feature.")))
  )
    return { ok: false, reason: "names_nothing" };
  const lasts = Date.parse(clearance.expiresAt) - now;
  if (lasts <= 0 || lasts > LONGEST_MS) return { ok: false, reason: "too_long" };
  return { ok: true, ...(await sign(signer, TRUST_PAYLOAD_TYPES.clearance, clearance)) };
}

/** Signs a Partner approval, for a year. */
export async function signPartnerApproval(
  signer: Signer,
  input: NewPartnerApproval,
  now: number,
): Promise<({ ok: true } & Signed<PartnerApproval>) | { ok: false; reason: GrantRefusal }> {
  const parsed = PartnerApprovalSchema.safeParse({
    ...input,
    format: PARTNER_APPROVAL_FORMAT,
    id: newId("pap", now),
    issuedAt: rfc3339(now),
    expiresAt: rfc3339(now + APPROVAL_MS),
  });
  if (!parsed.success) return { ok: false, reason: "malformed" };
  return {
    ok: true,
    ...(await sign(signer, TRUST_PAYLOAD_TYPES["partner-approval"], parsed.data)),
  };
}

/** A Clearance as the control plane keeps it. */
export interface KeptClearance extends Signed<AdvanceClearance> {
  note: string;
  by: string;
  withdrawn: string | null;
}

/** Where an app is about to be installed, for {@link GrantStore.forInstall}. */
export interface InstallPlace {
  app: string;
  organization: string;
  instance: string;
}

const names = (
  p: NonNullable<AdvanceClearance["publishers"]>[number],
  who: { account: string; organizations: readonly string[] },
) => (p.kind === "person" ? p.account === who.account : who.organizations.includes(p.handle));

export class GrantStore {
  readonly #sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS clearance (id TEXT PRIMARY KEY, document TEXT NOT NULL,
      envelope TEXT NOT NULL, note TEXT NOT NULL, issued_by TEXT NOT NULL, expires TEXT NOT NULL,
      withdrawn TEXT)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS partner_approval (id TEXT PRIMARY KEY, app TEXT NOT NULL,
      publisher TEXT NOT NULL, document TEXT NOT NULL, envelope TEXT NOT NULL,
      expires TEXT NOT NULL, withdrawn TEXT)`);
    sql.exec("CREATE INDEX IF NOT EXISTS partner_approval_app ON partner_approval (app)");
  }

  keepClearance({ document, envelope }: Signed<AdvanceClearance>, note: string, by: string): void {
    this.#sql.exec(
      `INSERT INTO clearance (id, document, envelope, note, issued_by, expires)
       VALUES (?, ?, ?, ?, ?, ?)`,
      document.id,
      JSON.stringify(document),
      JSON.stringify(envelope),
      note,
      by,
      document.expiresAt,
    );
  }

  /** Every Clearance granted, newest first. */
  clearances(): KeptClearance[] {
    return this.#sql
      .exec("SELECT * FROM clearance ORDER BY id DESC")
      .toArray()
      .map((r) => ({
        document: JSON.parse(String(r.document)) as AdvanceClearance,
        envelope: JSON.parse(String(r.envelope)) as TrustEnvelope,
        note: String(r.note),
        by: String(r.issued_by),
        withdrawn: r.withdrawn === null ? null : String(r.withdrawn),
      }));
  }

  /** Those neither withdrawn nor past their end. */
  #standing(now: string): KeptClearance[] {
    return this.clearances().filter((c) => c.withdrawn === null && c.document.expiresAt > now);
  }

  /** Whether there was one to withdraw. */
  withdrawClearance(id: string, now: string): boolean {
    return (
      this.#sql.exec(
        "UPDATE clearance SET withdrawn = ? WHERE id = ? AND withdrawn IS NULL",
        now,
        id,
      ).rowsWritten > 0
    );
  }

  /** The permissions open to `app` when `who` publishes it, somewhere at least. */
  openTo(
    app: string,
    who: { account: string; organizations: readonly string[] },
    now: string,
  ): string[] {
    const open = this.#standing(now).filter(
      ({ document: { publishers, apps } }) =>
        (apps === undefined || apps.includes(app)) &&
        (publishers === undefined || publishers.some((p) => names(p, who))),
    );
    return [...new Set(open.flatMap((c) => c.document.permissions))];
  }

  /** The Clearances a publisher may use: those that name them, or one of their apps. */
  ofPublisher(
    who: { account: string; handles: readonly string[]; organizations: readonly string[] },
    now: string,
  ): KeptClearance[] {
    return this.#standing(now).filter(
      ({ document: { publishers, apps } }) =>
        publishers?.some((p) => names(p, who)) ||
        apps?.some((a) => who.handles.includes(a.split(".")[0] ?? "")),
    );
  }

  /** The one that covers `app` now, `null` when none does. */
  approvalOf(app: string, now: string): Signed<PartnerApproval> | null {
    const row = this.#sql
      .exec(
        `SELECT document, envelope FROM partner_approval
         WHERE app = ? AND withdrawn IS NULL AND expires > ? ORDER BY id DESC LIMIT 1`,
        app,
        now,
      )
      .toArray()[0];
    return row === undefined
      ? null
      : {
          document: JSON.parse(String(row.document)) as PartnerApproval,
          envelope: JSON.parse(String(row.envelope)) as TrustEnvelope,
        };
  }

  keepApproval({ document, envelope }: Signed<PartnerApproval>, publisher: string): void {
    this.#sql.exec(
      `INSERT INTO partner_approval (id, app, publisher, document, envelope, expires)
       VALUES (?, ?, ?, ?, ?, ?)`,
      document.id,
      document.app,
      publisher,
      JSON.stringify(document),
      JSON.stringify(envelope),
      document.expiresAt,
    );
  }

  /** The publisher is no longer a Partner: the ids of the approvals that end, to revoke. */
  endApprovals(publisher: string, now: string): string[] {
    const ended = this.#sql
      .exec(
        "SELECT id FROM partner_approval WHERE publisher = ? AND withdrawn IS NULL AND expires > ?",
        publisher,
        now,
      )
      .toArray()
      .map((r) => String(r.id));
    this.#sql.exec(
      "UPDATE partner_approval SET withdrawn = ? WHERE publisher = ? AND withdrawn IS NULL",
      now,
      publisher,
    );
    return ended;
  }

  /**
   * What may matter to an install, for the server to check: who sealed the version is only
   * known there, so a Clearance that names its publishers comes along whoever they are.
   */
  forInstall({ app, organization, instance }: InstallPlace, now: string): TrustEnvelope[] {
    const clearances = this.#standing(now)
      .filter(
        ({ document: { apps, places } }) =>
          (apps === undefined || apps.includes(app)) &&
          (places === undefined ||
            places.some(
              (p) =>
                p.organization === organization &&
                (p.instance === undefined || p.instance === instance),
            )),
      )
      .map((c) => c.envelope);
    const approval = this.approvalOf(app, now);
    return approval === null ? clearances : [...clearances, approval.envelope];
  }
}
