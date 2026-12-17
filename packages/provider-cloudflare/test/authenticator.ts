/**
 * A software authenticator for the tests: it makes passkeys and signs with them as a phone or a
 * laptop would, so the sign-in is tested on real WebAuthn bytes.
 */
import { createHash, webcrypto } from "node:crypto";

const subtle = webcrypto.subtle;

const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const sha256 = (bytes: Uint8Array | string): Uint8Array =>
  new Uint8Array(createHash("sha256").update(bytes).digest());

type Item = number | string | Uint8Array | Item[] | Map<number | string, Item>;

/** Encodes the CBOR the authenticator sends: definite lengths, as CTAP2 does. */
export function encodeCbor(value: Item): Uint8Array {
  const out: number[] = [];
  const head = (major: number, n: number) => {
    if (n < 24) out.push((major << 5) | n);
    else if (n < 256) out.push((major << 5) | 24, n);
    else if (n < 65536) out.push((major << 5) | 25, n >> 8, n & 255);
    else out.push((major << 5) | 26, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255);
  };
  const write = (v: Item) => {
    if (typeof v === "number") head(v < 0 ? 1 : 0, v < 0 ? -1 - v : v);
    else if (typeof v === "string") {
      const bytes = new TextEncoder().encode(v);
      head(3, bytes.length);
      out.push(...bytes);
    } else if (v instanceof Uint8Array) {
      head(2, v.length);
      out.push(...v);
    } else if (Array.isArray(v)) {
      head(4, v.length);
      v.forEach(write);
    } else {
      head(5, v.size);
      for (const [k, x] of v) {
        write(k);
        write(x);
      }
    }
  };
  write(value);
  return Uint8Array.from(out);
}

export type Kind = "ES256" | "EdDSA" | "RS256";

export interface SoftPasskey {
  id: Uint8Array;
  kind: Kind;
  keys: webcrypto.CryptoKeyPair;
  counter: number;
}

const FLAGS = { UP: 0x01, UV: 0x04, AT: 0x40 };

async function coseOf(kind: Kind, key: webcrypto.CryptoKey): Promise<Map<number, Item>> {
  const jwk = await subtle.exportKey("jwk", key);
  const raw = (s?: string) => new Uint8Array(Buffer.from(s ?? "", "base64url"));
  if (kind === "ES256")
    return new Map<number, Item>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, raw(jwk.x)],
      [-3, raw(jwk.y)],
    ]);
  if (kind === "EdDSA")
    return new Map<number, Item>([
      [1, 1],
      [3, -8],
      [-1, 6],
      [-2, raw(jwk.x)],
    ]);
  return new Map<number, Item>([
    [1, 3],
    [3, -257],
    [-1, raw(jwk.n)],
    [-2, raw(jwk.e)],
  ]);
}

const params = (kind: Kind) =>
  kind === "ES256"
    ? { name: "ECDSA", namedCurve: "P-256" }
    : kind === "EdDSA"
      ? { name: "Ed25519" }
      : {
          name: "RSASSA-PKCS1-v1_5",
          hash: "SHA-256",
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
        };

function authData(rpId: string, flags: number, counter: number, attested?: Uint8Array) {
  const head = new Uint8Array(37);
  head.set(sha256(rpId));
  head[32] = flags;
  new DataView(head.buffer).setUint32(33, counter);
  if (!attested) return head;
  const out = new Uint8Array(head.length + attested.length);
  out.set(head);
  out.set(attested, head.length);
  return out;
}

export interface Ceremony {
  challenge: string;
  origin: string;
  rpId: string;
  /** Flags to leave out, to test refusals. */
  without?: number;
  /** Another counter than the next one. */
  counter?: number;
}

/** `navigator.credentials.create()`: a new passkey, and the answer the page sends. */
export async function create(kind: Kind, c: Ceremony) {
  const keys = (await subtle.generateKey(params(kind) as webcrypto.EcKeyGenParams, true, [
    "sign",
    "verify",
  ])) as webcrypto.CryptoKeyPair;
  const id = webcrypto.getRandomValues(new Uint8Array(16));
  const passkey: SoftPasskey = { id, kind, keys, counter: 0 };
  const cose = encodeCbor(await coseOf(kind, keys.publicKey));
  const attested = new Uint8Array(16 + 2 + id.length + cose.length);
  new DataView(attested.buffer).setUint16(16, id.length);
  attested.set(id, 18);
  attested.set(cose, 18 + id.length);
  const flags = (FLAGS.UP | FLAGS.UV | FLAGS.AT) & ~(c.without ?? 0);
  const clientData = JSON.stringify({
    type: "webauthn.create",
    challenge: c.challenge,
    origin: c.origin,
    crossOrigin: false,
  });
  const attestationObject = encodeCbor(
    new Map<string, Item>([
      ["fmt", "none"],
      ["attStmt", new Map()],
      ["authData", authData(c.rpId, flags, c.counter ?? 0, attested)],
    ]),
  );
  return {
    passkey,
    response: {
      id: b64url(id),
      type: "public-key" as const,
      response: {
        clientDataJSON: b64url(new TextEncoder().encode(clientData)),
        attestationObject: b64url(attestationObject),
      },
    },
  };
}

/** `navigator.credentials.get()`: the passkey signs the sign-in's challenge. */
export async function get(passkey: SoftPasskey, c: Ceremony) {
  passkey.counter = c.counter ?? passkey.counter;
  const data = authData(c.rpId, (FLAGS.UP | FLAGS.UV) & ~(c.without ?? 0), passkey.counter);
  const clientData = new TextEncoder().encode(
    JSON.stringify({ type: "webauthn.get", challenge: c.challenge, origin: c.origin }),
  );
  const signed = new Uint8Array(data.length + 32);
  signed.set(data);
  signed.set(sha256(clientData), data.length);
  const algorithm =
    passkey.kind === "ES256"
      ? { name: "ECDSA", hash: "SHA-256" }
      : passkey.kind === "EdDSA"
        ? { name: "Ed25519" }
        : { name: "RSASSA-PKCS1-v1_5" };
  let signature: Uint8Array = new Uint8Array(
    await subtle.sign(algorithm, passkey.keys.privateKey, signed),
  );
  if (passkey.kind === "ES256") signature = rawToDer(signature);
  return {
    id: b64url(passkey.id),
    type: "public-key" as const,
    response: {
      clientDataJSON: b64url(clientData),
      authenticatorData: b64url(data),
      signature: b64url(signature),
      userHandle: null,
    },
  };
}

function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (bytes: Uint8Array) => {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i += 1;
    const trimmed = bytes.slice(i);
    const body = (trimmed[0] ?? 0) & 0x80 ? Uint8Array.from([0, ...trimmed]) : trimmed;
    return [0x02, body.length, ...body];
  };
  const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
  return Uint8Array.from([0x30, body.length, ...body]);
}
