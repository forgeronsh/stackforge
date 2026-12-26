/**
 * Passkeys (WebAuthn Level 3) for the sign-in of an Organization: registering one and signing
 * in with it, checked with WebCrypto alone. A passkey is asked for with `attestation: "none"`:
 * nothing says which authenticator made it, and nothing needs to, since the sign-in trusts the
 * key it registered for a person already signed in, not the maker of the device. So the
 * attestation statement is never read; the authenticator data is, entirely.
 *
 * Kept: user presence and user verification required, the challenge used once, the origin and
 * the relying party id exact, a signature counter that must grow when the authenticator keeps
 * one (synced passkeys send 0). Algorithms: ES256, EdDSA (Ed25519), RS256.
 */
import { toBase64Url } from "@stackforge/host-core";

import { CborError, decodeCbor, type Cbor } from "./cbor.ts";

/** COSE algorithm ids of the keys a passkey may have, in the order the sign-in asks for them. */
export const ALGORITHMS = [-8, -7, -257] as const;
type Algorithm = (typeof ALGORITHMS)[number];

/** What a passkey signed: the hash of `statement` is the challenge in `clientDataJSON`. */
export interface AgreementProof {
  statement: string;
  passkey: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

/** A registered passkey, as the Org Host keeps it. */
export interface StoredPasskey {
  /** The credential id, base64url. */
  id: string;
  alg: Algorithm;
  jwk: JsonWebKey;
  counter: number;
}

/** What the sign-in expects of a ceremony it started. */
export interface Expected {
  /** The challenge it gave, base64url. */
  challenge: string;
  /** `https://<org>.<domain>`. */
  origin: string;
  /** `<org>.<domain>`. */
  rpId: string;
}

/** `navigator.credentials.create()`'s answer, its bytes in base64url (as `toJSON()` gives it). */
export interface RegistrationResponse {
  id: string;
  type: "public-key";
  response: { clientDataJSON: string; attestationObject: string };
}

/** `navigator.credentials.get()`'s answer, its bytes in base64url. */
export interface AssertionResponse {
  id: string;
  type: "public-key";
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle?: string | null;
  };
}

export type PasskeyRefusal =
  | "malformed"
  | "wrong_type"
  | "wrong_challenge"
  | "wrong_origin"
  | "wrong_relying_party"
  | "user_not_present"
  | "user_not_verified"
  | "unsupported_algorithm"
  | "bad_signature"
  | "counter_went_back";

type Checked<T> = { ok: true } & T;
type Refused = { ok: false; reason: PasskeyRefusal };

const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

/** Strict base64url: a stray character is an error, never skipped. */
export function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

const equal = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

const digest = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));

interface AuthenticatorData {
  rpIdHash: Uint8Array;
  flags: number;
  counter: number;
  credential?: { id: Uint8Array; publicKey: Cbor };
}

function parseAuthenticatorData(bytes: Uint8Array): AuthenticatorData | null {
  if (bytes.length < 37) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = bytes[32] ?? 0;
  const data: AuthenticatorData = {
    rpIdHash: bytes.slice(0, 32),
    flags,
    counter: view.getUint32(33),
  };
  if ((flags & AT) === 0) return data;
  if (bytes.length < 55) return null;
  const idLength = view.getUint16(53);
  const keyStart = 55 + idLength;
  if (idLength === 0 || idLength > 1023 || keyStart >= bytes.length) return null;
  try {
    const { value } = decodeCbor(bytes, keyStart);
    return { ...data, credential: { id: bytes.slice(55, keyStart), publicKey: value } };
  } catch (error) {
    if (error instanceof CborError) return null;
    throw error;
  }
}

/** A COSE key (RFC 9053) as a JWK WebCrypto imports; `null` for a kind not accepted. */
function jwkOf(cose: Cbor): { alg: Algorithm; jwk: JsonWebKey } | null {
  if (!(cose instanceof Map)) return null;
  const bytes = (label: number): string | null => {
    const v = cose.get(label);
    return v instanceof Uint8Array ? toBase64Url(v) : null;
  };
  const kty = cose.get(1);
  const alg = cose.get(3);
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    const x = bytes(-2);
    const y = bytes(-3);
    return x && y ? { alg, jwk: { kty: "EC", crv: "P-256", x, y } } : null;
  }
  if (kty === 1 && alg === -8 && cose.get(-1) === 6) {
    const x = bytes(-2);
    return x ? { alg, jwk: { kty: "OKP", crv: "Ed25519", x } } : null;
  }
  if (kty === 3 && alg === -257) {
    const n = bytes(-1);
    const e = bytes(-2);
    return n && e ? { alg, jwk: { kty: "RSA", n, e } } : null;
  }
  return null;
}

/** The client data of a ceremony, checked against what the sign-in expects. */
function checkClientData(
  raw: Uint8Array,
  type: "webauthn.create" | "webauthn.get",
  expected: Expected,
): PasskeyRefusal | null {
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    return "malformed";
  }
  if (typeof data !== "object" || data === null) return "malformed";
  const { type: t, challenge, origin, crossOrigin } = data as Record<string, unknown>;
  if (t !== type) return "wrong_type";
  if (typeof challenge !== "string" || challenge !== expected.challenge) return "wrong_challenge";
  if (origin !== expected.origin || crossOrigin === true) return "wrong_origin";
  return null;
}

async function checkAuthenticator(
  data: AuthenticatorData,
  expected: Expected,
): Promise<PasskeyRefusal | null> {
  if (!equal(data.rpIdHash, await digest(new TextEncoder().encode(expected.rpId))))
    return "wrong_relying_party";
  if ((data.flags & UP) === 0) return "user_not_present";
  if ((data.flags & UV) === 0) return "user_not_verified";
  return null;
}

/** Checks a new passkey; the attestation statement is not read (see the module's note). */
export async function verifyRegistration(
  credential: RegistrationResponse,
  expected: Expected,
): Promise<Checked<{ passkey: StoredPasskey }> | Refused> {
  const clientData = fromBase64Url(credential.response?.clientDataJSON ?? "");
  const attestation = fromBase64Url(credential.response?.attestationObject ?? "");
  if (credential.type !== "public-key" || !clientData || !attestation)
    return { ok: false, reason: "malformed" };
  const client = checkClientData(clientData, "webauthn.create", expected);
  if (client) return { ok: false, reason: client };

  let object: Cbor;
  try {
    object = decodeCbor(attestation).value;
  } catch (error) {
    if (error instanceof CborError) return { ok: false, reason: "malformed" };
    throw error;
  }
  const authData = object instanceof Map ? object.get("authData") : undefined;
  const data = authData instanceof Uint8Array ? parseAuthenticatorData(authData) : null;
  if (!data?.credential) return { ok: false, reason: "malformed" };
  const authenticator = await checkAuthenticator(data, expected);
  if (authenticator) return { ok: false, reason: authenticator };
  const id = toBase64Url(data.credential.id);
  if (id !== credential.id) return { ok: false, reason: "malformed" };
  const key = jwkOf(data.credential.publicKey);
  if (!key) return { ok: false, reason: "unsupported_algorithm" };
  try {
    await importKey(key.alg, key.jwk);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  return { ok: true, passkey: { id, alg: key.alg, jwk: key.jwk, counter: data.counter } };
}

function importKey(alg: Algorithm, jwk: JsonWebKey): Promise<CryptoKey> {
  const params =
    alg === -7
      ? { name: "ECDSA", namedCurve: "P-256" }
      : alg === -8
        ? { name: "Ed25519" }
        : { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  return crypto.subtle.importKey("jwk", jwk, params, false, ["verify"]);
}

/** An ECDSA signature in DER (what WebAuthn sends) as the 64 bytes `r || s` WebCrypto wants. */
export function derToRaw(der: Uint8Array): Uint8Array | null {
  let at = 0;
  const next = (): number | null => {
    const b = der[at];
    at += 1;
    return b ?? null;
  };
  if (next() !== 0x30) return null;
  const total = next();
  if (total === null || total !== der.length - 2) return null;
  const out = new Uint8Array(64);
  for (const offset of [0, 32]) {
    if (next() !== 0x02) return null;
    const length = next();
    if (length === null || length === 0 || length > 33 || at + length > der.length) return null;
    let int = der.slice(at, at + length);
    at += length;
    while (int.length > 1 && int[0] === 0) int = int.slice(1);
    if (int.length > 32) return null;
    out.set(int, offset + 32 - int.length);
  }
  return at === der.length ? out : null;
}

/** Checks a sign-in with a registered passkey; `counter` is the one to keep from now on. */
export async function verifyAssertion(
  credential: AssertionResponse,
  passkey: StoredPasskey,
  expected: Expected,
): Promise<Checked<{ counter: number }> | Refused> {
  const clientData = fromBase64Url(credential.response?.clientDataJSON ?? "");
  const authData = fromBase64Url(credential.response?.authenticatorData ?? "");
  const signature = fromBase64Url(credential.response?.signature ?? "");
  if (credential.type !== "public-key" || credential.id !== passkey.id)
    return { ok: false, reason: "malformed" };
  if (!clientData || !authData || !signature) return { ok: false, reason: "malformed" };
  const client = checkClientData(clientData, "webauthn.get", expected);
  if (client) return { ok: false, reason: client };
  const data = parseAuthenticatorData(authData);
  if (!data) return { ok: false, reason: "malformed" };
  const authenticator = await checkAuthenticator(data, expected);
  if (authenticator) return { ok: false, reason: authenticator };

  const signed = new Uint8Array(authData.length + 32);
  signed.set(authData);
  signed.set(await digest(clientData), authData.length);
  const sig = passkey.alg === -7 ? derToRaw(signature) : signature;
  if (!sig) return { ok: false, reason: "bad_signature" };
  const algorithm =
    passkey.alg === -7
      ? { name: "ECDSA", hash: "SHA-256" }
      : passkey.alg === -8
        ? { name: "Ed25519" }
        : { name: "RSASSA-PKCS1-v1_5" };
  const key = await importKey(passkey.alg, passkey.jwk);
  if (!(await crypto.subtle.verify(algorithm, key, sig as Uint8Array<ArrayBuffer>, signed)))
    return { ok: false, reason: "bad_signature" };
  // A counter that does not grow means a cloned authenticator; 0 and 0 means none is kept.
  if ((data.counter !== 0 || passkey.counter !== 0) && data.counter <= passkey.counter)
    return { ok: false, reason: "counter_went_back" };
  return { ok: true, counter: data.counter };
}
