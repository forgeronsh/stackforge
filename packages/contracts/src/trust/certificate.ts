// The Identity certificate (C9): an X.509 v3 certificate, Ed25519 (RFC 8410), issued by the
// `identity-ca` authority to a device, CI or service key. Its profile follows Sigstore's Fulcio:
// a short life, digitalSignature and codeSigning only, never a CA, a random serial; and what
// Stackforge asserts goes in one extension of its own, the canonical JSON of the Identity.
import { canonicalJson } from "../canonical.ts";
import {
  DerError,
  TAG,
  bitString,
  bool,
  children,
  explicit,
  implicit,
  octetString,
  oid,
  readBits,
  readOid,
  readOne,
  readTime,
  sequence,
  set,
  time,
  unsigned,
  utf8,
  type Element,
} from "./der.ts";
import { IdentitySchema, type Identity, type TrustRoot } from "./schema.ts";

/**
 * The Stackforge extension: under the UUID arc 2.25 (ITU-T X.667), which needs no registration.
 * UUID 5175eb04-8898-44ae-aedd-b71064bb2b29. Not critical, like Fulcio's: a verifier that does
 * not know it still checks the chain, and Stackforge refuses a certificate without it.
 */
export const IDENTITY_EXTENSION_OID = "2.25.108279733116470311140892503487406615337";

const ED25519 = "1.3.101.112";
const COMMON_NAME = "2.5.4.3";
const ORGANIZATION = "2.5.4.10";
const SUBJECT_KEY_ID = "2.5.29.14";
const KEY_USAGE = "2.5.29.15";
const BASIC_CONSTRAINTS = "2.5.29.19";
const EXT_KEY_USAGE = "2.5.29.37";
const AUTHORITY_KEY_ID = "2.5.29.35";
const CODE_SIGNING = "1.3.6.1.5.5.7.3.3";

/** The authority that signs: in production a key held by a KMS, here only what it can do. */
export interface CertificateIssuer {
  /** Its id in the Trust root, which is also the issuer's common name. */
  id: string;
  /** Its public key, raw (32 bytes of Ed25519). */
  publicKey: Uint8Array;
  sign(tbs: Uint8Array<ArrayBuffer>): Promise<Uint8Array>;
}

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** RFC 7093 method 1: the leftmost 160 bits of the SHA-256 of the public key. */
export async function keyIdentifier(publicKey: Uint8Array): Promise<Uint8Array> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(publicKey)));
  return digest.subarray(0, 20);
}

const algorithm = () => sequence(oid(ED25519));
const name = (cn: string, o?: string) =>
  sequence(
    set(sequence(oid(COMMON_NAME), utf8(cn))),
    ...(o === undefined ? [] : [set(sequence(oid(ORGANIZATION), utf8(o)))]),
  );
const extension = (id: string, critical: boolean, value: Uint8Array) =>
  sequence(oid(id), ...(critical ? [bool(true)] : []), octetString(value));

/** What the certificate's subject common name says: the handle, or the kind and its id. */
function commonName(identity: Identity): string {
  const s = identity.subject;
  switch (s.kind) {
    case "person":
      return s.handle;
    case "ci":
      return `ci:${s.provider}:${s.repository}`;
    case "service-key":
      return s.id;
    case "build-worker":
      return s.build;
    case "instance":
      return s.id;
  }
}

/** Ed25519 public key, raw, as a SubjectPublicKeyInfo (DER). */
export const ed25519Spki = (publicKey: Uint8Array) => sequence(algorithm(), bitString(publicKey));

/**
 * Issues the certificate of `identity` for `publicKey` (raw Ed25519). Its validity is the
 * Identity's own `issuedAt` to `expiresAt`. Gives back the DER.
 */
export async function issueIdentityCertificate(input: {
  identity: Identity;
  publicKey: Uint8Array;
  issuer: CertificateIssuer;
  /** 16 random bytes unless given (tests). */
  serial?: Uint8Array;
}): Promise<Uint8Array<ArrayBuffer>> {
  const identity = IdentitySchema.parse(input.identity);
  if (input.publicKey.length !== 32) throw new Error("An Ed25519 public key is 32 bytes.");
  const serial = input.serial ?? crypto.getRandomValues(new Uint8Array(16));
  const tbs = sequence(
    explicit(0, unsigned(Uint8Array.of(2))),
    unsigned(serial),
    algorithm(),
    name(input.issuer.id, "Forgeron"),
    sequence(time(identity.issuedAt), time(identity.expiresAt)),
    name(commonName(identity)),
    ed25519Spki(input.publicKey),
    explicit(
      3,
      sequence(
        extension(BASIC_CONSTRAINTS, true, sequence()),
        // digitalSignature only: bit 0, seven unused bits.
        extension(KEY_USAGE, true, Uint8Array.of(TAG.bitString, 2, 7, 0x80)),
        extension(EXT_KEY_USAGE, false, sequence(oid(CODE_SIGNING))),
        extension(SUBJECT_KEY_ID, false, octetString(await keyIdentifier(input.publicKey))),
        extension(
          AUTHORITY_KEY_ID,
          false,
          sequence(implicit(0, await keyIdentifier(input.issuer.publicKey))),
        ),
        extension(IDENTITY_EXTENSION_OID, false, utf8(canonicalJson(identity))),
      ),
    ),
  );
  const signature = await input.issuer.sign(tbs);
  return sequence(tbs, algorithm(), bitString(signature));
}

/** An Identity certificate, read: nothing is trusted yet. */
export interface IdentityCertificate {
  identity: Identity;
  /** Hex, as a revocation names it. */
  serial: string;
  issuer: string;
  /** Hex of the issuer's key identifier. */
  authorityKeyId: string;
  notBefore: string;
  notAfter: string;
  /** The subject's raw Ed25519 public key. */
  publicKey: Uint8Array;
  tbs: Uint8Array;
  signature: Uint8Array;
}

export type CertificateProblem =
  | "malformed"
  | "not_ed25519"
  | "not_an_identity"
  | "unknown_issuer"
  | "bad_signature"
  | "not_valid_now";

function commonNameOf(nameElement: Element): string {
  for (const rdn of children(nameElement))
    for (const attribute of children(rdn)) {
      const [type, value] = children(attribute);
      if (type && value && readOid(type) === COMMON_NAME)
        return new TextDecoder().decode(value.content);
    }
  return "";
}

/** Reads a certificate of this profile; `null` when it is not one. */
export function readIdentityCertificate(der: Uint8Array): IdentityCertificate | null {
  try {
    const [tbs, sigAlg, sig] = children(readOne(der, TAG.sequence));
    if (!tbs || !sigAlg || !sig) return null;
    const [version, serial, alg, issuer, validity, , spki, extensions] = children(tbs);
    if (!version || !serial || !alg || !issuer || !validity || !spki || !extensions) return null;
    if (version.tag !== 0xa0 || extensions.tag !== 0xa3) return null;
    const algOf = (e: Element) => readOid(children(e)[0] ?? e);
    if (algOf(alg) !== ED25519 || algOf(sigAlg) !== ED25519) return null;
    const [keyAlg, keyBits] = children(spki);
    if (!keyAlg || !keyBits || algOf(keyAlg) !== ED25519) return null;
    const [from, until] = children(validity);
    if (!from || !until) return null;
    let identity: unknown;
    let authorityKeyId = "";
    const list = children(extensions)[0];
    for (const ext of list ? children(list) : []) {
      const parts = children(ext);
      const id = parts[0] ? readOid(parts[0]) : "";
      const value = parts.at(-1);
      if (!value || value.tag !== TAG.octetString) return null;
      if (id === IDENTITY_EXTENSION_OID)
        identity = JSON.parse(
          new TextDecoder().decode(readOne(value.content, TAG.utf8String).content),
        );
      if (id === AUTHORITY_KEY_ID) {
        const keyId = children(readOne(value.content, TAG.sequence)).find((e) => e.tag === 0x80);
        authorityKeyId = keyId ? toHex(keyId.content) : "";
      }
    }
    const parsed = IdentitySchema.safeParse(identity);
    if (!parsed.success) return null;
    // The Identity says the same validity as the certificate, to the second.
    const second = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
    if (
      second(parsed.data.issuedAt) !== second(readTime(from)) ||
      second(parsed.data.expiresAt) !== second(readTime(until))
    )
      return null;
    const publicKey = readBits(keyBits);
    if (publicKey.length !== 32) return null;
    return {
      identity: parsed.data,
      serial: toHex(serial.content),
      issuer: commonNameOf(issuer),
      authorityKeyId,
      notBefore: readTime(from),
      notAfter: readTime(until),
      publicKey,
      tbs: tbs.raw,
      signature: readBits(sig),
    };
  } catch (error) {
    if (error instanceof DerError || error instanceof SyntaxError) return null;
    throw error;
  }
}

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/**
 * Checks an Identity certificate against the `identity-ca` authorities of a Trust root, at `now`
 * (RFC 3339): read, signed by one of them (valid at its `notBefore`), and valid now.
 */
export async function verifyIdentityCertificate(
  der: Uint8Array,
  root: TrustRoot,
  now: string,
): Promise<
  { ok: true; certificate: IdentityCertificate } | { ok: false; problem: CertificateProblem }
> {
  const certificate = readIdentityCertificate(der);
  if (certificate === null) return { ok: false, problem: "malformed" };
  const authority = root.authorities.find(
    (a) =>
      a.role === "identity-ca" &&
      a.id === certificate.issuer &&
      Date.parse(a.validFrom) <= Date.parse(certificate.notBefore) &&
      (a.validUntil === undefined || Date.parse(certificate.notBefore) < Date.parse(a.validUntil)),
  );
  if (!authority) return { ok: false, problem: "unknown_issuer" };
  if (authority.key.alg !== "ed25519") return { ok: false, problem: "not_ed25519" };
  const key = await crypto.subtle.importKey(
    "spki",
    fromBase64(authority.key.spki),
    { name: "Ed25519" },
    false,
    ["verify"],
  );
  const good = await crypto.subtle.verify(
    { name: "Ed25519" },
    key,
    Uint8Array.from(certificate.signature),
    Uint8Array.from(certificate.tbs),
  );
  if (!good) return { ok: false, problem: "bad_signature" };
  const at = new Date(now).getTime();
  if (
    at < new Date(certificate.notBefore).getTime() ||
    at >= new Date(certificate.notAfter).getTime()
  )
    return { ok: false, problem: "not_valid_now" };
  return { ok: true, certificate };
}
