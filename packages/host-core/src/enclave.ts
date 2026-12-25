/**
 * The values of Enclave fields, closed with a key that only the host has: AES-256-GCM, with the app,
 * the table and the field as associated data, so that a value copied to another field does not open.
 * `sfe1.<key>.<base64url of the nonce, the cipher text and the tag>`, where `key` names the key by the
 * start of its hash. `crates/sf-host/src/enclave.rs` writes the same: `fixtures/enclave/sealed.json`.
 */
import { hostError } from "@stackforge/contracts/host-api";

import { fromBase64, fromUtf8, toBase64Url, toHex, utf8 } from "./bytes.ts";
import { canonicalJson } from "./canonical.ts";
import { Failure } from "./failure.ts";

/** What an admin agreed to for an app, in one data domain. */
export interface Agreement {
  mode: "read" | "write";
  /** `employees.iban`: a field that a later version adds waits for another agreement. */
  fields: readonly string[];
  /** When it ends; absent, it does not. */
  until?: string | undefined;
  /** The most rows opened in a day, by everybody; absent, no limit. */
  per_day?: number | undefined;
}

/** What an app asks for in a data domain: an entry of `data` in its manifest. */
export interface EnclaveRequest {
  domain: string;
  mode: "read" | "write";
  fields: string[];
  why: string;
}

/** The bytes of a key of 32 bytes for the fields of one app, from the platform's secret (base64). */
export async function enclaveKey(secret: string, app: string): Promise<Bytes> {
  const base = await crypto.subtle.importKey("raw", fromBase64(secret) as Bytes, "HKDF", false, [
    "deriveBits",
  ]);
  const info = utf8(`stackforge-enclave\n${app}`) as Bytes;
  const how = { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info };
  return new Uint8Array(await crypto.subtle.deriveBits(how, base, 256));
}

/** Who keeps the Enclave fields of an app. */
export interface EnclaveSource {
  /** The key of the app's fields, 32 bytes. */
  key(): Bytes | Promise<Bytes>;
  /** The agreement of the Organization on a data domain. */
  agreement(domain: string): Agreement | null;
}

/** The recorded agreements: on all that the app asks for in the domains signed for. */
export const recordedAgreement =
  (uses: readonly ({ domain: string } & Agreement)[], agreed: readonly string[]) =>
  (domain: string): Agreement | null =>
    (agreed.includes(domain) && uses.find((use) => use.domain === domain)) || null;

type Bytes = Uint8Array<ArrayBuffer>;

const NONCE = 12;
const AES = "AES-GCM";

/** Ops that may take a value out of the Organization. */
const LEAVING: ReadonlySet<string> = new Set([
  "email.send",
  "http.fetch",
  "webhook.send",
  "chat.send",
  "sms.send",
  "ai.generate",
  "connector.fetch",
  "connector.query",
]);

/** Whether a call may take a value out: a notification does once it shows on a device. */
export const leaves = (call: { op: string; args?: unknown }): boolean =>
  LEAVING.has(call.op) ||
  (call.op === "notification.send" && (call.args as { push?: unknown }).push !== undefined);

const labelOf = (name: readonly string[]) => utf8(canonicalJson(name)) as Bytes;

const lost = () =>
  new Failure(hostError("internal", "An Enclave field does not open: its key or value changed."));

/** What a column holds: `{ masked, sealed }`, as the SDK stores it. */
export function sealedIn(cell: unknown): string {
  try {
    const { sealed } = JSON.parse(String(cell)) as { sealed?: unknown };
    if (typeof sealed === "string") return sealed;
  } catch {
    // Said below.
  }
  throw lost();
}

/** The runs that opened a field, by ticket: a ticket lives minutes, so the last ones are enough. */
export class Opened {
  readonly #tickets = new Set<string>();

  add(ticket: string): void {
    this.#tickets.delete(ticket);
    this.#tickets.add(ticket);
    if (this.#tickets.size > 10_000) this.#tickets.delete(this.#tickets.values().next().value!);
  }

  has(ticket: string | undefined): boolean {
    return ticket !== undefined && this.#tickets.has(ticket);
  }
}

export class Enclave {
  private constructor(
    private readonly key: Awaited<ReturnType<typeof crypto.subtle.importKey>>,
    private readonly id: string,
  ) {}

  static async with(raw: Bytes): Promise<Enclave> {
    const key = await crypto.subtle.importKey("raw", raw, AES, false, ["encrypt", "decrypt"]);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
    return new Enclave(key, toHex(hash.subarray(0, 4)));
  }

  /** `iv`: the tests' own. */
  async seal(
    name: readonly string[],
    value: string,
    iv: Bytes = crypto.getRandomValues(new Uint8Array(NONCE)),
  ): Promise<string> {
    const how = { name: AES, iv, additionalData: labelOf(name) };
    const closed = new Uint8Array(await crypto.subtle.encrypt(how, this.key, utf8(value) as Bytes));
    const all = new Uint8Array(NONCE + closed.length);
    all.set(iv);
    all.set(closed, NONCE);
    return `sfe1.${this.id}.${toBase64Url(all)}`;
  }

  async open(name: readonly string[], sealed: string): Promise<string> {
    const [version, id, text = ""] = sealed.split(".");
    if (version !== "sfe1" || id !== this.id) throw lost();
    try {
      const all = fromBase64(text) as Bytes;
      const iv = all.subarray(0, NONCE);
      const how = { name: AES, iv, additionalData: labelOf(name) };
      const value = await crypto.subtle.decrypt(how, this.key, all.subarray(NONCE));
      return fromUtf8(new Uint8Array(value));
    } catch {
      throw lost();
    }
  }
}
