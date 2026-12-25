/**
 * The developer accounts of Forgeron Cloud (P2-17), on one Durable Object: an account is made and
 * opened with a passkey only, on `console.<domain>`; a workstation joins it by the device flow
 * (RFC 8628) of `stackforge login`, and gets an Identity certificate (C9) for the key it made: 7
 * days, renewed by the device itself while it is in use, revoked at `stackforge logout`.
 *
 * The device proves it holds its key at each step by an Ed25519 signature over a fixed message,
 * so a stolen device code or a copied certificate is of no use without the key.
 */
import { DurableObject } from "cloudflare:workers";
import {
  ed25519Spki,
  issueIdentityCertificate,
  type CertificateIssuer,
  type Identity,
  type TrustRoot,
} from "@stackforge/contracts/trust";
import { canonicalJson, sha256, toBase64Url, ulid } from "@stackforge/host-core";

import { Attestations, type Attestation, type Owned } from "./attestations.ts";

import {
  ALGORITHMS,
  fromBase64Url,
  verifyAssertion,
  verifyRegistration,
  type AssertionResponse,
  type PasskeyRefusal,
  type RegistrationResponse,
  type StoredPasskey,
} from "./passkey.ts";
import type { PasskeyOptions, RelyingParty } from "./org.ts";

/** The identity-ca key: a secret of the platform worker (D-056 keeps it there for now). */
export interface AccountBindings {
  /** The authority's id in the Trust root. */
  SF_IDENTITY_CA_ID: string;
  /** Its Ed25519 private key, PKCS #8, base64. A secret of the platform worker. */
  SF_IDENTITY_CA_KEY: string;
}

export const DEVICE_FLOW = {
  /** How long a device code waits for its approval (RFC 8628 `expires_in`). */
  seconds: 10 * 60,
  /** How often the CLI may ask (`interval`); faster gets `slow_down`. */
  interval: 5,
  /** Wrong user codes one browser session may type. */
  attempts: 20,
} as const;

/** An Identity certificate lives 7 days (C9, identity-ca). */
export const CERTIFICATE_SECONDS = 7 * 24 * 60 * 60;
/** A device unused this long renews no more: `stackforge login` again. */
const IDLE_SECONDS = 30 * 24 * 60 * 60;
/** How far a signed renewal or revocation may be from the service's clock. */
const SKEW_SECONDS = 5 * 60;
/** The browser session of `console.<domain>`. */
const SESSION_SECONDS = 12 * 60 * 60;
const CHALLENGE_SECONDS = 5 * 60;
/** What a passkey is asked to sign, or what waits for one. */
type Purpose = "create" | "sign-in" | "agreement-asked" | "agreement";

/** What the owner of an Organization is asked to agree to. */
export interface AskedAgreement {
  /** The address of the instance. */
  org: string;
  app: string;
  domain: string;
  mode: "read" | "write";
  fields: string[];
  why: string;
  days: number | null;
  perDay: number | null;
}

/** What a passkey signed: the hash of `statement` is the challenge in `clientDataJSON`. */
export interface AgreementProof {
  statement: string;
  passkey: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

/** How long an agreement asked for by the CLI waits for its signature. */
const AGREEMENT_SECONDS = 10 * 60;

/**
 * The code that proves an account's mail address: 6 digits, 10 minutes, burned after 5 wrong
 * tries; at most 5 sent in an hour, so nobody floods a mailbox from here.
 */
export const EMAIL_CODE = { seconds: 10 * 60, attempts: 5, perHour: 5 } as const;

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{1,63}$/;
const normalizeEmail = (text: string) => text.trim().toLowerCase();

/** RFC 8628 §6.1: no vowels, no letters that read as others. */
const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS account (id TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS email_code (account TEXT PRIMARY KEY REFERENCES account(id)
    ON DELETE CASCADE, code_sha256 TEXT NOT NULL, expires INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, window_start INTEGER NOT NULL, sent INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS account_passkey (id TEXT PRIMARY KEY,
    account TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE, alg INTEGER NOT NULL,
    jwk TEXT NOT NULL, counter INTEGER NOT NULL, created INTEGER NOT NULL, used INTEGER)`,
  `CREATE TABLE IF NOT EXISTS account_session (token_sha256 TEXT PRIMARY KEY,
    account TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE, expires INTEGER NOT NULL,
    wrong_codes INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS challenge (challenge TEXT PRIMARY KEY, purpose TEXT NOT NULL,
    data TEXT, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS device (id TEXT PRIMARY KEY,
    account TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE, name TEXT NOT NULL,
    public_key TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, used INTEGER NOT NULL,
    revoked INTEGER)`,
  `CREATE TABLE IF NOT EXISTS device_code (code_sha256 TEXT PRIMARY KEY,
    user_code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, public_key TEXT NOT NULL,
    expires INTEGER NOT NULL, polled INTEGER NOT NULL DEFAULT 0, account TEXT,
    denied INTEGER NOT NULL DEFAULT 0)`,
  // Sign in with Forgeron: the Organizations an account agreed to sign in to, and the one-time
  // codes it hands them (bound to the Organization and to its PKCE challenge).
  `CREATE TABLE IF NOT EXISTS org_consent (
    account TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE, org TEXT NOT NULL,
    created INTEGER NOT NULL, PRIMARY KEY (account, org))`,
  `CREATE TABLE IF NOT EXISTS org_code (code_sha256 TEXT PRIMARY KEY,
    account TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE, org TEXT NOT NULL,
    challenge TEXT NOT NULL, authenticated INTEGER NOT NULL, expires INTEGER NOT NULL)`,
];

/**
 * A code of Sign in with Forgeron lives one minute and is used once, by the Organization it was
 * made for, with the verifier of its PKCE challenge (RFC 7636, S256).
 */
const ORG_CODE_SECONDS = 60;

/** Who a Forgeron account is, as an Organization receives it: never more than this. */
export interface ForgeronPerson {
  account: string;
  handle: string;
  name: string;
  /** Always proven: an account without a proven address signs in to no Organization. */
  email: string;
  /** When the account last proved itself with its passkey (seconds since the epoch). */
  authenticated: number;
}

export interface Account {
  id: string;
  handle: string;
  name: string;
}

/** An account as its console shows it: its mail address, proven or not, and its devices. */
export interface AccountView extends Account {
  email: string | null;
  emailVerified: boolean;
  devices: { id: string; name: string; used: number }[];
}

/** What the CLI receives: the certificate (DER, base64) and what it says. */
export interface Issued {
  ok: true;
  certificate: string;
  identity: Identity;
}

/** RFC 8628 §3.5, and why a device is refused. */
export type DeviceRefusal =
  | "authorization_pending"
  | "slow_down"
  | "access_denied"
  | "expired_token"
  | "invalid_grant"
  | "bad_proof"
  | "revoked"
  | "idle";

const nowSeconds = () => Math.floor(Date.now() / 1000);
const iso = (seconds: number) => new Date(seconds * 1000).toISOString().replace(".000Z", "Z");
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** The messages a device signs: a fixed prefix per purpose, so none stands for another. */
export const deviceMessage = {
  token: (deviceCode: string) => `stackforge-device-token\n${deviceCode}`,
  renew: (device: string, at: string) => `stackforge-identity-renew\n${device}\n${at}`,
  revoke: (device: string, at: string) => `stackforge-device-revoke\n${device}\n${at}`,
  /** Any other call of the CLI: its method, path and body (SHA-256, hex) bound to the device. */
  call: (method: string, path: string, bodySha256: string, device: string, at: string) =>
    `stackforge-call\n${method} ${path}\n${bodySha256}\n${device}\n${at}`,
};

async function verifyDevice(publicKey: string, message: string, signature: string) {
  const raw = fromBase64Url(publicKey);
  const sig = fromBase64Url(signature);
  if (!raw || raw.length !== 32 || !sig) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      Uint8Array.from(raw),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      Uint8Array.from(sig),
      new TextEncoder().encode(message),
    );
  } catch {
    return false;
  }
}

/** The identity-ca of the bindings, as a certificate issuer. */
async function issuerFrom(env: AccountBindings): Promise<CertificateIssuer> {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    fromBase64(env.SF_IDENTITY_CA_KEY),
    { name: "Ed25519" },
    true,
    ["sign"],
  );
  // The public half of an Ed25519 PKCS #8 key: its JWK `x`.
  const jwk = (await crypto.subtle.exportKey("jwk", key)) as JsonWebKey;
  const publicKey = fromBase64Url(jwk.x ?? "");
  if (!publicKey) throw new Error("SF_IDENTITY_CA_KEY is not an Ed25519 key.");
  return {
    id: env.SF_IDENTITY_CA_ID,
    publicKey,
    sign: async (tbs) => new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, tbs)),
  };
}

/**
 * The identity-ca as the trust root lists it. Its public half is read from the key the accounts
 * sign with, so a root can never disagree with the certificates issued here.
 */
export async function identityAuthority(
  env: AccountBindings,
): Promise<TrustRoot["authorities"][number]> {
  const { id, publicKey } = await issuerFrom(env);
  return {
    id,
    role: "identity-ca",
    key: { alg: "ed25519", spki: toBase64(ed25519Spki(publicKey)) },
    // The day the first accounts opened: no certificate is older.
    validFrom: "2026-12-17T00:00:00Z",
  };
}

function userCode(): string {
  let out = "";
  while (out.length < 8)
    for (const byte of crypto.getRandomValues(new Uint8Array(8)))
      // 240 = 12 × 20: every letter as likely as the others.
      if (byte < 240 && out.length < 8) out += USER_CODE_ALPHABET[byte % 20];
  return out;
}

/** A code of 6 digits, every one as likely as the others. */
function sixDigits(): string {
  let out = "";
  while (out.length < 6)
    for (const byte of crypto.getRandomValues(new Uint8Array(8)))
      // 250 = 25 × 10.
      if (byte < 250 && out.length < 6) out += String(byte % 10);
  return out;
}

/** What a person types, as it is kept: the letters only, upper case. */
const normalizeUserCode = (text: string) => text.toUpperCase().replace(/[^A-Z]/g, "");

export class AccountsObject extends DurableObject<AccountBindings> {
  #issuer: Promise<CertificateIssuer> | null = null;
  readonly #attestations: Attestations;

  constructor(ctx: DurableObjectState, env: AccountBindings) {
    super(ctx, env);
    for (const statement of SCHEMA) ctx.storage.sql.exec(statement);
    this.#attestations = new Attestations(ctx.storage.sql);
    // Accounts made before the console asked for a mail address have none yet.
    const columns = new Set(
      Array.from(ctx.storage.sql.exec("PRAGMA table_info(account)").raw(), (r) => String(r[1])),
    );
    if (!columns.has("email")) ctx.storage.sql.exec("ALTER TABLE account ADD COLUMN email TEXT");
    if (!columns.has("email_verified"))
      ctx.storage.sql.exec(
        "ALTER TABLE account ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0",
      );
    // When the session's passkey was used: sessions made before have none (see #authenticated).
    const sessionColumns = new Set(
      Array.from(ctx.storage.sql.exec("PRAGMA table_info(account_session)").raw(), (r) =>
        String(r[1]),
      ),
    );
    if (!sessionColumns.has("authenticated"))
      ctx.storage.sql.exec("ALTER TABLE account_session ADD COLUMN authenticated INTEGER");
  }

  #rows(query: string, ...params: unknown[]): unknown[][] {
    return Array.from(this.ctx.storage.sql.exec(query, ...params).raw());
  }

  #id(prefix: "acct_" | "dev_" | "cs_"): string {
    return `${prefix}${ulid(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`;
  }

  // --- passkey ceremonies ---

  #challenge(
    purpose: Purpose,
    data: unknown,
    challenge = toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    seconds = CHALLENGE_SECONDS,
  ): string {
    const now = nowSeconds();
    this.ctx.storage.sql.exec("DELETE FROM challenge WHERE expires <= ?", now);
    this.ctx.storage.sql.exec(
      "INSERT INTO challenge (challenge, purpose, data, expires) VALUES (?, ?, ?, ?)",
      sha256(challenge),
      purpose,
      JSON.stringify(data ?? null),
      now + seconds,
    );
    return challenge;
  }

  #redeem(clientDataJSON: string, purpose: Purpose): { challenge: string; data: unknown } | null {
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
      "SELECT purpose, data, expires FROM challenge WHERE challenge = ?",
      hash,
    )[0];
    this.ctx.storage.sql.exec("DELETE FROM challenge WHERE challenge = ?", hash);
    if (!row || row[0] !== purpose || Number(row[2]) <= nowSeconds()) return null;
    return { challenge, data: JSON.parse(String(row[1])) };
  }

  #session(account: string): { token: string; expires: number } {
    const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const now = nowSeconds();
    const expires = now + SESSION_SECONDS;
    // Every console session is opened by a passkey: at sign-up, or at sign-in.
    this.ctx.storage.sql.exec(
      `INSERT INTO account_session (token_sha256, account, expires, authenticated)
       VALUES (?, ?, ?, ?)`,
      sha256(token),
      account,
      expires,
      now,
    );
    return { token, expires };
  }

  /** Whether a handle can be taken: its form, nobody holds it, and it is not `local`, which
   *  stands for an app's owner before its person signs in. */
  handleFree(handle: string): boolean {
    return (
      /^[a-z][a-z0-9-]{0,38}$/.test(handle) &&
      handle !== "local" &&
      this.#rows("SELECT 1 FROM account WHERE handle = ?", handle).length === 0
    );
  }

  /** Whether a mail address is proven by an account already. */
  #emailTaken(email: string): boolean {
    return (
      this.#rows("SELECT 1 FROM account WHERE email = ? AND email_verified = 1", email).length > 0
    );
  }

  /**
   * Options to create an account: the username is held for the ceremony, checked again at the
   * end. The mail address is kept unproven until its code comes back.
   */
  createOptions(
    handle: string,
    name: string,
    email = "",
  ):
    | PasskeyOptions
    | {
        ok: false;
        reason: "handle_taken" | "bad_handle" | "bad_name" | "bad_email" | "email_taken";
      } {
    const cleanName = name.trim();
    const address = normalizeEmail(email);
    if (!/^[a-z][a-z0-9-]{0,38}$/.test(handle)) return { ok: false, reason: "bad_handle" };
    if (cleanName === "" || cleanName.length > 120) return { ok: false, reason: "bad_name" };
    if (address !== "" && !EMAIL.test(address)) return { ok: false, reason: "bad_email" };
    if (!this.handleFree(handle)) return { ok: false, reason: "handle_taken" };
    if (address !== "" && this.#emailTaken(address)) return { ok: false, reason: "email_taken" };
    const account = this.#id("acct_");
    return {
      challenge: this.#challenge("create", { account, handle, name: cleanName, email: address }),
      user: {
        id: toBase64Url(new TextEncoder().encode(account)),
        name: handle,
        displayName: cleanName,
      },
      exclude: [],
      algorithms: ALGORITHMS,
    };
  }

  /** Creates the account with its first passkey, and opens a browser session. */
  async createAccount(
    credential: RegistrationResponse,
    at: RelyingParty,
  ): Promise<
    | { ok: true; account: Account; token: string; expires: number }
    | { ok: false; reason: PasskeyRefusal | "handle_taken" }
  > {
    const taken = this.#redeem(credential?.response?.clientDataJSON ?? "", "create");
    if (!taken) return { ok: false, reason: "wrong_challenge" };
    const checked = await verifyRegistration(credential, { ...at, challenge: taken.challenge });
    if (!checked.ok) return checked;
    const { account, handle, name, email } = taken.data as Account & {
      account: string;
      email?: string;
    };
    if (!this.handleFree(handle)) return { ok: false, reason: "handle_taken" };
    const { id, alg, jwk, counter } = checked.passkey;
    if (this.#rows("SELECT 1 FROM account_passkey WHERE id = ?", id).length > 0)
      return { ok: false, reason: "malformed" };
    const now = nowSeconds();
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "INSERT INTO account (id, handle, name, created, email) VALUES (?, ?, ?, ?, ?)",
        account,
        handle,
        name,
        now,
        email === undefined || email === "" ? null : email,
      );
      this.ctx.storage.sql.exec(
        "INSERT INTO account_passkey (id, account, alg, jwk, counter, created) VALUES (?, ?, ?, ?, ?, ?)",
        id,
        account,
        alg,
        JSON.stringify(jwk),
        counter,
        now,
      );
    });
    return { ok: true, account: { id: account, handle, name }, ...this.#session(account) };
  }

  signInOptions(): PasskeyOptions {
    return { challenge: this.#challenge("sign-in", null), algorithms: ALGORITHMS };
  }

  async signIn(
    credential: AssertionResponse,
    at: RelyingParty,
  ): Promise<
    | { ok: true; token: string; expires: number }
    | { ok: false; reason: PasskeyRefusal | "unknown_passkey" }
  > {
    const taken = this.#redeem(credential?.response?.clientDataJSON ?? "", "sign-in");
    if (!taken) return { ok: false, reason: "wrong_challenge" };
    const used = await this.#assert(credential, at, taken.challenge);
    return used.ok ? { ok: true, ...this.#session(used.account) } : used;
  }

  /** Checks what a passkey signed over `challenge`, and says whose it is. */
  async #assert(
    credential: AssertionResponse,
    at: RelyingParty,
    challenge: string,
  ): Promise<
    { ok: true; account: string } | { ok: false; reason: PasskeyRefusal | "unknown_passkey" }
  > {
    const row = this.#rows(
      "SELECT account, alg, jwk, counter FROM account_passkey WHERE id = ?",
      String(credential?.id ?? ""),
    )[0];
    if (!row) return { ok: false, reason: "unknown_passkey" };
    const stored: StoredPasskey = {
      id: String(credential.id),
      alg: Number(row[1]) as StoredPasskey["alg"],
      jwk: JSON.parse(String(row[2])) as JsonWebKey,
      counter: Number(row[3]),
    };
    const checked = await verifyAssertion(credential, stored, { ...at, challenge });
    if (!checked.ok) return checked;
    this.ctx.storage.sql.exec(
      "UPDATE account_passkey SET counter = ?, used = ? WHERE id = ?",
      checked.counter,
      nowSeconds(),
      stored.id,
    );
    return { ok: true, account: String(row[0]) };
  }

  // --- the agreement to an app's Enclave fields, signed by its owner's passkey ---

  /** The CLI asks: what it wants signed waits for the passkey of `account`, once. */
  askAgreement(account: string, asked: AskedAgreement): { id: string; expiresIn: number } {
    const id = this.#challenge("agreement-asked", { account, asked }, undefined, AGREEMENT_SECONDS);
    return { id, expiresIn: AGREEMENT_SECONDS };
  }

  /** What waits under `id` for the person of this session; `null` for anyone else. */
  askedAgreement(token: string, id: string): AskedAgreement | null {
    const row = this.#rows(
      "SELECT data FROM challenge WHERE challenge = ? AND purpose = 'agreement-asked' AND expires > ?",
      sha256(id),
      nowSeconds(),
    )[0];
    const found = row && (JSON.parse(String(row[0])) as { account: string; asked: AskedAgreement });
    return found && found.account === this.whoIs(token)?.id ? found.asked : null;
  }

  /** The challenge is the hash of what is agreed to: the passkey signs these terms and no others. */
  async agreementOptions(token: string, id: string): Promise<PasskeyOptions | null> {
    const asked = this.askedAgreement(token, id);
    const account = this.whoIs(token)?.id;
    if (asked === null || account === undefined) return null;
    const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    const statement = canonicalJson({
      format: "stackforge.agreement/1",
      ...{ ...asked, account, nonce, at: iso(nowSeconds()) },
    });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(statement));
    const passkeys = this.#rows("SELECT id FROM account_passkey WHERE account = ?", account);
    return {
      challenge: this.#challenge(
        "agreement",
        { id, statement },
        toBase64Url(new Uint8Array(digest)),
      ),
      allow: passkeys.map(([passkey]) => String(passkey)),
      algorithms: ALGORITHMS,
    };
  }

  /** The agreement, signed. It serves once. */
  async signAgreement(
    token: string,
    credential: AssertionResponse,
    at: RelyingParty,
  ): Promise<
    | { ok: true; account: string; asked: AskedAgreement; proof: AgreementProof }
    | { ok: false; reason: PasskeyRefusal | "unknown_passkey" }
  > {
    const taken = this.#redeem(credential?.response?.clientDataJSON ?? "", "agreement");
    const { id, statement } = (taken?.data ?? {}) as { id?: string; statement?: string };
    const asked = id === undefined ? null : this.askedAgreement(token, id);
    if (!taken || !asked || id === undefined || statement === undefined)
      return { ok: false, reason: "wrong_challenge" };
    const used = await this.#assert(credential, at, taken.challenge);
    if (!used.ok) return used;
    if (used.account !== this.whoIs(token)?.id) return { ok: false, reason: "unknown_passkey" };
    // Two signatures of the same request: the second one finds nothing.
    if (this.askedAgreement(token, id) === null) return { ok: false, reason: "wrong_challenge" };
    this.ctx.storage.sql.exec("DELETE FROM challenge WHERE challenge = ?", sha256(id));
    const { clientDataJSON, authenticatorData, signature } = credential.response;
    const signed = { passkey: credential.id, clientDataJSON, authenticatorData, signature };
    return { ok: true, account: used.account, asked, proof: { statement, ...signed } };
  }

  /** The mail address of an account, `null` when it gave none. */
  emailOf(account: string): string | null {
    const row = this.#rows("SELECT email FROM account WHERE id = ?", account)[0];
    return row === undefined || row[0] === null ? null : String(row[0]);
  }

  /** The account of a browser session; `null` when it does not hold. */
  whoIs(token: string): AccountView | null {
    const row = this.#rows(
      `SELECT a.id, a.handle, a.name, a.email, a.email_verified FROM account_session s
       JOIN account a ON a.id = s.account WHERE s.token_sha256 = ? AND s.expires > ?`,
      sha256(token),
      nowSeconds(),
    )[0];
    if (!row) return null;
    const devices = this.#rows(
      "SELECT id, name, used FROM device WHERE account = ? AND revoked IS NULL ORDER BY created",
      row[0],
    ).map((d) => ({ id: String(d[0]), name: String(d[1]), used: Number(d[2]) }));
    return {
      id: String(row[0]),
      handle: String(row[1]),
      name: String(row[2]),
      email: row[3] === null ? null : String(row[3]),
      emailVerified: Number(row[4]) === 1,
      devices,
    };
  }

  // --- the account's mail address, proven by a code ---

  /**
   * A code to prove the account's mail address, to send there. `email`, when given, replaces an
   * address not proven yet. `null` code: too many sent this hour.
   */
  emailCode(
    token: string,
    email?: string,
  ):
    | { ok: true; to: string; name: string; code: string }
    | {
        ok: false;
        reason: "unknown_session" | "bad_email" | "email_taken" | "verified" | "too_many";
      } {
    const who = this.whoIs(token);
    if (!who) return { ok: false, reason: "unknown_session" };
    if (who.emailVerified) return { ok: false, reason: "verified" };
    const address = normalizeEmail(email ?? who.email ?? "");
    if (!EMAIL.test(address)) return { ok: false, reason: "bad_email" };
    if (this.#emailTaken(address)) return { ok: false, reason: "email_taken" };
    const now = nowSeconds();
    const kept = this.#rows(
      "SELECT window_start, sent FROM email_code WHERE account = ?",
      who.id,
    )[0];
    const fresh = !kept || now - Number(kept[0]) >= 3600;
    const sent = fresh ? 0 : Number(kept[1]);
    if (sent >= EMAIL_CODE.perHour) return { ok: false, reason: "too_many" };
    const code = sixDigits();
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("UPDATE account SET email = ? WHERE id = ?", address, who.id);
      this.ctx.storage.sql.exec(
        `INSERT INTO email_code (account, code_sha256, expires, attempts, window_start, sent)
         VALUES (?, ?, ?, 0, ?, ?) ON CONFLICT (account) DO UPDATE SET
         code_sha256 = excluded.code_sha256, expires = excluded.expires, attempts = 0,
         window_start = excluded.window_start, sent = excluded.sent`,
        who.id,
        sha256(code),
        now + EMAIL_CODE.seconds,
        fresh ? now : Number(kept?.[0] ?? now),
        sent + 1,
      );
    });
    return { ok: true, to: address, name: who.name, code };
  }

  /** The code comes back: the address is proven, once. */
  verifyEmail(
    token: string,
    typed: string,
  ): { ok: true } | { ok: false; reason: "unknown_session" | "wrong_code" | "email_taken" } {
    const who = this.whoIs(token);
    if (!who) return { ok: false, reason: "unknown_session" };
    if (who.emailVerified) return { ok: true };
    const row = this.#rows(
      "SELECT code_sha256, expires, attempts FROM email_code WHERE account = ?",
      who.id,
    )[0];
    const code = typed.replace(/\s/g, "");
    if (!row || Number(row[1]) <= nowSeconds() || Number(row[2]) >= EMAIL_CODE.attempts)
      return { ok: false, reason: "wrong_code" };
    if (row[0] !== sha256(code)) {
      this.ctx.storage.sql.exec(
        "UPDATE email_code SET attempts = attempts + 1 WHERE account = ?",
        who.id,
      );
      return { ok: false, reason: "wrong_code" };
    }
    if (who.email === null || this.#emailTaken(who.email))
      return { ok: false, reason: "email_taken" };
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("UPDATE account SET email_verified = 1 WHERE id = ?", who.id);
      // The code stays as a spent row, so the hourly count holds.
      this.ctx.storage.sql.exec("UPDATE email_code SET expires = 0 WHERE account = ?", who.id);
    });
    return { ok: true };
  }

  // --- Sign in with Forgeron: the account as the identity provider of its Organizations ---

  /** Whether the account of this session agreed to sign in to `org` before. */
  consented(token: string, org: string): boolean {
    const who = this.whoIs(token);
    return (
      who !== null &&
      this.#rows("SELECT 1 FROM org_consent WHERE account = ? AND org = ?", who.id, org).length > 0
    );
  }

  /**
   * The account agrees that `org` may know who it is (name, proven address). Given once per
   * Organization; its creator gives it when creating it.
   */
  consent(account: string, org: string): void {
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO org_consent (account, org, created) VALUES (?, ?, ?)",
      account,
      org,
      nowSeconds(),
    );
  }

  /**
   * A one-time code for `org`, from the console session `token`: only for an account with a
   * proven address that agreed to sign in there. `challenge` is the PKCE S256 challenge of the
   * Organization's sign-in, which alone holds its verifier.
   */
  orgCode(
    token: string,
    org: string,
    challenge: string,
  ):
    | { ok: true; code: string }
    | { ok: false; reason: "unknown_session" | "unverified" | "no_consent" | "bad_challenge" } {
    const who = this.whoIs(token);
    if (who === null) return { ok: false, reason: "unknown_session" };
    if (!who.emailVerified || who.email === null) return { ok: false, reason: "unverified" };
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) return { ok: false, reason: "bad_challenge" };
    if (!this.consented(token, org)) return { ok: false, reason: "no_consent" };
    const row = this.#rows(
      "SELECT authenticated, expires FROM account_session WHERE token_sha256 = ?",
      sha256(token),
    )[0];
    const now = nowSeconds();
    // A session made before the column was added: it was opened at most 12 hours before its end.
    const authenticated =
      row?.[0] === null || row?.[0] === undefined
        ? Number(row?.[1] ?? now) - SESSION_SECONDS
        : Number(row[0]);
    const code = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    this.ctx.storage.sql.exec("DELETE FROM org_code WHERE expires <= ?", now);
    this.ctx.storage.sql.exec(
      `INSERT INTO org_code (code_sha256, account, org, challenge, authenticated, expires)
       VALUES (?, ?, ?, ?, ?, ?)`,
      sha256(code),
      who.id,
      org,
      challenge,
      Math.min(authenticated, now),
      now + ORG_CODE_SECONDS,
    );
    return { ok: true, code };
  }

  /**
   * The Organization `org` trades a code for the person it stands for: once, in time, for this
   * Organization only, and with the verifier whose S256 is the code's challenge.
   */
  async redeemOrgCode(code: string, org: string, verifier: string): Promise<ForgeronPerson | null> {
    const hash = sha256(String(code ?? ""));
    const row = this.#rows(
      "SELECT account, org, challenge, authenticated, expires FROM org_code WHERE code_sha256 = ?",
      hash,
    )[0];
    if (!row) return null;
    // Used once, whatever happens next.
    this.ctx.storage.sql.exec("DELETE FROM org_code WHERE code_sha256 = ?", hash);
    if (String(row[1]) !== org || Number(row[4]) <= nowSeconds()) return null;
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(String(verifier ?? "")),
    );
    if (toBase64Url(new Uint8Array(digest)) !== String(row[2])) return null;
    const account = this.#rows(
      "SELECT id, handle, name, email, email_verified FROM account WHERE id = ?",
      row[0],
    )[0];
    if (!account || Number(account[4]) !== 1 || account[3] === null) return null;
    return {
      account: String(account[0]),
      handle: String(account[1]),
      name: String(account[2]),
      email: String(account[3]),
      authenticated: Number(row[3]),
    };
  }

  signOut(token: string): void {
    this.ctx.storage.sql.exec("DELETE FROM account_session WHERE token_sha256 = ?", sha256(token));
  }

  // --- the device flow (RFC 8628) ---

  /**
   * `stackforge login` asks for a code, with the public key it made and the device's name. The
   * user code is what the person types in the browser; the device code stays in the CLI.
   */
  startDevice(input: {
    name: string;
    publicKey: string;
  }):
    | { ok: true; deviceCode: string; userCode: string; expiresIn: number; interval: number }
    | { ok: false; reason: "bad_request" } {
    const name = String(input?.name ?? "").trim();
    const key = fromBase64Url(String(input?.publicKey ?? ""));
    if (name === "" || name.length > 120 || !key || key.length !== 32)
      return { ok: false, reason: "bad_request" };
    const now = nowSeconds();
    this.ctx.storage.sql.exec("DELETE FROM device_code WHERE expires <= ?", now);
    const deviceCode = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    let code = userCode();
    while (this.#rows("SELECT 1 FROM device_code WHERE user_code = ?", code).length > 0)
      code = userCode();
    this.ctx.storage.sql.exec(
      `INSERT INTO device_code (code_sha256, user_code, name, public_key, expires)
       VALUES (?, ?, ?, ?, ?)`,
      sha256(deviceCode),
      code,
      name,
      toBase64Url(key),
      now + DEVICE_FLOW.seconds,
    );
    return {
      ok: true,
      deviceCode,
      userCode: code,
      expiresIn: DEVICE_FLOW.seconds,
      interval: DEVICE_FLOW.interval,
    };
  }

  /** What the browser shows before the person approves: the device's name. */
  deviceRequest(
    token: string,
    typed: string,
  ):
    | { ok: true; name: string; userCode: string }
    | { ok: false; reason: "unknown_session" | "unknown_code" | "too_many" } {
    const session = this.#rows(
      "SELECT wrong_codes FROM account_session WHERE token_sha256 = ? AND expires > ?",
      sha256(token),
      nowSeconds(),
    )[0];
    if (!session) return { ok: false, reason: "unknown_session" };
    if (Number(session[0]) >= DEVICE_FLOW.attempts) return { ok: false, reason: "too_many" };
    const code = normalizeUserCode(typed);
    const row = this.#rows(
      "SELECT name FROM device_code WHERE user_code = ? AND expires > ? AND account IS NULL AND denied = 0",
      code,
      nowSeconds(),
    )[0];
    if (!row) {
      this.ctx.storage.sql.exec(
        "UPDATE account_session SET wrong_codes = wrong_codes + 1 WHERE token_sha256 = ?",
        sha256(token),
      );
      return { ok: false, reason: "unknown_code" };
    }
    return { ok: true, name: String(row[0]), userCode: code };
  }

  /** The person approves (or denies) the device in their browser. */
  answerDevice(token: string, typed: string, approve: boolean): { ok: boolean } {
    const who = this.whoIs(token);
    const found = this.deviceRequest(token, typed);
    if (!who || !found.ok) return { ok: false };
    this.ctx.storage.sql.exec(
      "UPDATE device_code SET account = ?, denied = ? WHERE user_code = ?",
      approve ? who.id : null,
      approve ? 0 : 1,
      found.userCode,
    );
    return { ok: true };
  }

  /**
   * The CLI asks, every `interval` seconds, with its device code and a signature by its key.
   * Once approved, the device is made and its first certificate issued, once.
   */
  async pollDevice(
    deviceCode: string,
    signature: string,
  ): Promise<Issued | { ok: false; reason: DeviceRefusal }> {
    const hash = sha256(String(deviceCode ?? ""));
    const row = this.#rows(
      "SELECT name, public_key, expires, polled, account, denied FROM device_code WHERE code_sha256 = ?",
      hash,
    )[0];
    if (!row) return { ok: false, reason: "invalid_grant" };
    const [name, publicKey, expires, polled, account, denied] = row;
    const now = nowSeconds();
    if (Number(expires) <= now) return { ok: false, reason: "expired_token" };
    if (!(await verifyDevice(String(publicKey), deviceMessage.token(deviceCode), signature)))
      return { ok: false, reason: "bad_proof" };
    if (Number(denied) === 1) {
      this.ctx.storage.sql.exec("DELETE FROM device_code WHERE code_sha256 = ?", hash);
      return { ok: false, reason: "access_denied" };
    }
    if (account === null) {
      const early = now - Number(polled) < DEVICE_FLOW.interval;
      this.ctx.storage.sql.exec(
        "UPDATE device_code SET polled = ? WHERE code_sha256 = ?",
        now,
        hash,
      );
      return { ok: false, reason: early ? "slow_down" : "authorization_pending" };
    }
    // Approved: the code is spent, the device is made.
    this.ctx.storage.sql.exec("DELETE FROM device_code WHERE code_sha256 = ?", hash);
    const device = this.#id("dev_");
    this.ctx.storage.sql.exec(
      "INSERT INTO device (id, account, name, public_key, created, used) VALUES (?, ?, ?, ?, ?, ?)",
      device,
      account,
      name,
      publicKey,
      now,
      now,
    );
    return this.#issue(device);
  }

  #identityCa(): Promise<CertificateIssuer> {
    return (this.#issuer ??= issuerFrom(this.env));
  }

  async #issue(device: string, organizations: Identity["organizations"] = []): Promise<Issued> {
    const row = this.#rows(
      `SELECT d.name, d.public_key, a.id, a.handle, a.name FROM device d
       JOIN account a ON a.id = d.account WHERE d.id = ?`,
      device,
    )[0];
    if (!row) throw new Error(`no device ${device}`);
    const [deviceName, publicKey, account, handle, name] = row.map(String) as [
      string,
      string,
      string,
      string,
      string,
    ];
    const now = nowSeconds();
    const identity: Identity = {
      format: "stackforge.identity/1",
      subject: { kind: "person", account, handle, name, device: { id: device, name: deviceName } },
      organizations,
      issuedAt: iso(now),
      expiresAt: iso(now + CERTIFICATE_SECONDS),
    };
    const der = await issueIdentityCertificate({
      identity,
      publicKey: fromBase64Url(publicKey) ?? new Uint8Array(),
      issuer: await this.#identityCa(),
    });
    return { ok: true, certificate: toBase64(der), identity };
  }

  /** A device still in use asks for its next certificate, signed by its key at `at` (RFC 3339). */
  async renew(
    device: string,
    at: string,
    signature: string,
  ): Promise<Issued | { ok: false; reason: DeviceRefusal }> {
    const checked = await this.#signedByDevice(
      device,
      at,
      signature,
      deviceMessage.renew(device, at),
    );
    if (!checked.ok) return checked;
    this.ctx.storage.sql.exec("UPDATE device SET used = ? WHERE id = ?", nowSeconds(), device);
    return this.#issue(device);
  }

  /** `stackforge logout`: the device revokes itself. */
  async revokeDevice(
    device: string,
    at: string,
    signature: string,
  ): Promise<{ ok: true } | { ok: false; reason: DeviceRefusal }> {
    const checked = await this.#signedByDevice(
      device,
      at,
      signature,
      deviceMessage.revoke(device, at),
    );
    if (!checked.ok && checked.reason !== "idle") return checked;
    this.ctx.storage.sql.exec("UPDATE device SET revoked = ? WHERE id = ?", nowSeconds(), device);
    return { ok: true };
  }

  /**
   * The account a CLI call comes from: the device signed the call's method, path and body at
   * `at`, and is neither revoked nor idle.
   */
  async authorizeCall(call: {
    device: string;
    at: string;
    signature: string;
    method: string;
    path: string;
    bodySha256: string;
  }): Promise<
    { ok: true; account: string; handle: string } | { ok: false; reason: DeviceRefusal }
  > {
    const { device, at, signature } = call;
    const message = deviceMessage.call(call.method, call.path, call.bodySha256, device, at);
    const checked = await this.#signedByDevice(device, at, signature, message);
    if (!checked.ok) return checked;
    this.ctx.storage.sql.exec("UPDATE device SET used = ? WHERE id = ?", nowSeconds(), device);
    const row = this.#rows(
      "SELECT a.id, a.handle FROM device d JOIN account a ON a.id = d.account WHERE d.id = ?",
      device,
    )[0];
    if (!row) return { ok: false, reason: "invalid_grant" };
    return { ok: true, account: String(row[0]), handle: String(row[1]) };
  }

  // --- who acts for an Organization (C9, Countersign) ---

  /**
   * The certificate `device` seals a bundle with: issued now, listing those of `organizations`
   * that vouch for its account. `null` for a revoked or unknown device.
   */
  async sealingCertificate(device: string, organizations: Owned[]): Promise<string | null> {
    const row = this.#rows(
      `SELECT a.id, a.handle FROM device d JOIN account a ON a.id = d.account
       WHERE d.id = ? AND d.revoked IS NULL`,
      device,
    )[0];
    if (!row) return null;
    const [account, handle] = row.map(String) as [string, string];
    const listed: Identity["organizations"] = [];
    for (const organization of organizations) {
      const countersign =
        organization.owner === account
          ? await this.#ownersOwn(organization, handle)
          : this.#attestations.find(organization, account);
      if (countersign !== null) listed.push({ handle: organization.handle, countersign });
    }
    return (await this.#issue(device, listed)).certificate;
  }

  /** The owner of an Organization is one of its developers: their passkey made it. */
  async #ownersOwn(organization: Owned, handle: string): Promise<string> {
    const { owner } = organization;
    const passkey = this.#rows("SELECT id FROM account_passkey WHERE account = ?", owner)[0];
    return this.#attestations.give({
      id: this.#id("cs_"),
      organization,
      member: { account: owner, handle },
      credential: String(passkey?.[0] ?? owner).slice(0, 200),
      proof: null,
      publishes: true,
      at: iso(nowSeconds()),
      issuer: await this.#identityCa(),
    });
  }

  /** Whether `organization` counts `account` among its developers (its owner always is one). */
  vouchedFor(organization: Owned, account: string): boolean {
    return (
      organization.owner === account || this.#attestations.find(organization, account) !== null
    );
  }

  /** The developers an Organization's owner vouched for. */
  developersOf(organization: Owned): Attestation[] {
    return this.#attestations.list(organization);
  }

  /** The Organizations that let `account` publish in their name, and the owner who said so. */
  publishesFor(account: string): Owned[] {
    return this.#attestations.publishesFor(account);
  }

  /** The account behind `handle`, `null` for none. */
  accountOf(handle: string): string | null {
    const row = this.#rows("SELECT id FROM account WHERE handle = ?", handle)[0];
    return row ? String(row[0]) : null;
  }

  /**
   * The owner of an Organization vouches for the developer `handle`, by a call their device
   * signed (`proof`, already checked). With `publishes`, they also publish in its name. When that
   * changes, a new Countersign replaces the one held: `replaced`, for the revocation list.
   */
  async vouch(
    organization: Owned,
    handle: string,
    proof: { device: string },
    publishes = false,
  ): Promise<
    | { ok: true; developer: Attestation; replaced: string | null }
    | { ok: false; reason: "unknown_handle" }
  > {
    const account = this.accountOf(handle);
    if (account === null) return { ok: false, reason: "unknown_handle" };
    const issuer = await this.#identityCa();
    const held = this.developersOf(organization).find((d) => d.account === account);
    const replaced =
      held !== undefined && held.publishes !== publishes
        ? this.#attestations.end(organization, account, iso(nowSeconds()))
        : null;
    const countersign = await this.#attestations.give({
      id: this.#id("cs_"),
      organization,
      member: { account, handle },
      credential: proof.device,
      proof,
      publishes,
      at: iso(nowSeconds()),
      issuer,
    });
    const developer = this.developersOf(organization).find((d) => d.countersign === countersign);
    return {
      ok: true,
      developer: developer ?? {
        countersign,
        account,
        handle,
        since: iso(nowSeconds()),
        publishes,
      },
      replaced,
    };
  }

  /** The developer `handle` leaves: the Countersign that ended, for the revocation list. */
  unvouch(organization: Owned, handle: string): string | null {
    const found = this.developersOf(organization).find((d) => d.handle === handle);
    if (found === undefined) return null;
    return this.#attestations.end(organization, found.account, iso(nowSeconds()));
  }

  /** An Organization was deleted: the Countersigns of its developers, for the revocation list. */
  dissolve(organization: Owned): string[] {
    return this.#attestations.endAll(organization, iso(nowSeconds()));
  }

  /** The public key of a device that is neither revoked nor unknown (raw, base64url). */
  devicePublicKey(device: string): string | null {
    const row = this.#rows(
      "SELECT public_key FROM device WHERE id = ? AND revoked IS NULL",
      device,
    )[0];
    return row ? String(row[0]) : null;
  }

  /** An account revokes one of its devices from the browser. */
  revokeFromAccount(token: string, device: string): { ok: boolean } {
    const who = this.whoIs(token);
    if (!who) return { ok: false };
    this.ctx.storage.sql.exec(
      "UPDATE device SET revoked = ? WHERE id = ? AND account = ? AND revoked IS NULL",
      nowSeconds(),
      device,
      who.id,
    );
    return { ok: true };
  }

  async #signedByDevice(
    device: string,
    at: string,
    signature: string,
    message: string,
  ): Promise<{ ok: true } | { ok: false; reason: DeviceRefusal }> {
    const row = this.#rows(
      "SELECT public_key, used, revoked FROM device WHERE id = ?",
      String(device ?? ""),
    )[0];
    if (!row) return { ok: false, reason: "invalid_grant" };
    const now = nowSeconds();
    const when = Date.parse(String(at ?? "")) / 1000;
    if (!Number.isFinite(when) || Math.abs(now - when) > SKEW_SECONDS)
      return { ok: false, reason: "bad_proof" };
    if (!(await verifyDevice(String(row[0]), message, signature)))
      return { ok: false, reason: "bad_proof" };
    if (row[2] !== null) return { ok: false, reason: "revoked" };
    if (now - Number(row[1]) > IDLE_SECONDS) return { ok: false, reason: "idle" };
    return { ok: true };
  }
}
