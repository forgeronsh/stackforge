/**
 * Who an Organization counts among its developers (C9, Countersign): its owner says so from their
 * own signed-in device, Forgeron checks that call and signs the Countersign with its identity-ca.
 * The developer's sealing certificate then lists the Organization, which is what an Organization's
 * server looks for before it takes a version they sealed. The owner is one of their own
 * developers without asking.
 *
 * A Countersign is the word of the owner who gave it: once the Organization is another account's
 * (deleted, then made again under the same handle), it counts no more.
 */
import {
  COUNTERSIGN_FORMAT,
  CountersignSchema,
  TRUST_PAYLOAD_TYPES,
  preAuthEncoding,
  type CertificateIssuer,
  type Countersign,
  type TrustEnvelope,
} from "@stackforge/contracts/trust";
import { toBase64 } from "@stackforge/host-core";

/** One developer of an Organization, as its owner reads it. */
export interface Attestation {
  countersign: string;
  account: string;
  handle: string;
  since: string;
  /** They also publish in its name, once it is in the Developer Program. */
  publishes: boolean;
}

/** An Organization and the account that owns it now. */
export interface Owned {
  handle: string;
  owner: string;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS countersign (id TEXT PRIMARY KEY,
  organization TEXT NOT NULL, owner TEXT NOT NULL, account TEXT NOT NULL, handle TEXT NOT NULL,
  envelope TEXT NOT NULL, proof TEXT, issued TEXT NOT NULL, ended TEXT)`;

export class Attestations {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(SCHEMA);
    sql.exec(`CREATE UNIQUE INDEX IF NOT EXISTS countersign_active
      ON countersign (organization, owner, account) WHERE ended IS NULL`);
    const columns = sql.exec("PRAGMA table_info(countersign)").toArray();
    if (!columns.some((c) => c.name === "publishes"))
      sql.exec("ALTER TABLE countersign ADD COLUMN publishes INTEGER NOT NULL DEFAULT 0");
  }

  /** The Organizations that let `account` publish in their name, and who said so. */
  publishesFor(account: string): Owned[] {
    return this.sql
      .exec(
        `SELECT organization, owner FROM countersign
         WHERE account = ? AND publishes = 1 AND ended IS NULL ORDER BY organization`,
        account,
      )
      .toArray()
      .map((r) => ({ handle: String(r.organization), owner: String(r.owner) }));
  }

  /** The id of the Countersign `owner` gave `account` for `organization`, while it lasts. */
  find(organization: Owned, account: string): string | null {
    const row = this.sql
      .exec(
        `SELECT id FROM countersign
         WHERE organization = ? AND owner = ? AND account = ? AND ended IS NULL`,
        organization.handle,
        organization.owner,
        account,
      )
      .toArray()[0];
    return row === undefined ? null : String(row.id);
  }

  /** The developers of an Organization, its owner left out. */
  list({ handle, owner }: Owned): Attestation[] {
    return this.sql
      .exec(
        `SELECT id, account, handle, issued, publishes FROM countersign
         WHERE organization = ? AND owner = ? AND account <> owner AND ended IS NULL ORDER BY handle`,
        handle,
        owner,
      )
      .toArray()
      .map((r) => ({
        countersign: String(r.id),
        account: String(r.account),
        handle: String(r.handle),
        since: String(r.issued),
        publishes: Number(r.publishes) === 1,
      }));
  }

  /** Signs and keeps a Countersign, unless there is one already. Gives its id. */
  async give(input: {
    id: string;
    organization: Owned;
    member: { account: string; handle: string };
    /** What the owner proved themselves with: a passkey, or the device that made the call. */
    credential: string;
    /** The owner's signed call, kept so that it can be checked again. */
    proof: unknown;
    at: string;
    /** Whether they also publish in its name (`submit`). */
    publishes: boolean;
    issuer: CertificateIssuer;
  }): Promise<string> {
    const { organization, member, issuer } = input;
    const held = this.find(organization, member.account);
    if (held !== null) return held;
    const countersign: Countersign = CountersignSchema.parse({
      format: COUNTERSIGN_FORMAT,
      id: input.id,
      organization: organization.handle,
      member,
      scopes: ["seal-for-organization", "deploy", ...(input.publishes ? ["submit"] : [])],
      issuedBy: { account: organization.owner, credential: input.credential },
      issuedAt: input.at,
    });
    const payload = new TextEncoder().encode(JSON.stringify(countersign));
    const payloadType = TRUST_PAYLOAD_TYPES.countersign;
    const sig = await issuer.sign(preAuthEncoding(payloadType, payload));
    const envelope: TrustEnvelope = {
      payloadType,
      payload: toBase64(payload),
      signatures: [{ keyid: issuer.id, sig: toBase64(sig) }],
    };
    this.sql.exec(
      `INSERT OR IGNORE INTO countersign (id, organization, owner, account, handle, envelope, proof, issued, publishes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      organization.handle,
      organization.owner,
      member.account,
      member.handle,
      JSON.stringify(envelope),
      input.proof === null ? null : JSON.stringify(input.proof),
      input.at,
      input.publishes ? 1 : 0,
    );
    return this.find(organization, member.account) ?? input.id;
  }

  /** The Organization goes: every Countersign it gave another developer, ended, to revoke. */
  endAll(organization: Owned, at: string): string[] {
    const ended = this.list(organization).map((d) => d.countersign);
    this.sql.exec(
      "UPDATE countersign SET ended = ? WHERE organization = ? AND owner = ? AND ended IS NULL",
      at,
      organization.handle,
      organization.owner,
    );
    return ended;
  }

  /** The developer leaves: the id of the Countersign that ended, to revoke; `null` for none. */
  end(organization: Owned, account: string, at: string): string | null {
    const id = this.find(organization, account);
    if (id !== null) this.sql.exec("UPDATE countersign SET ended = ? WHERE id = ?", at, id);
    return id;
  }
}
