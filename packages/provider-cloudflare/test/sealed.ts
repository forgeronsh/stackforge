/**
 * Sealed bundles for the tests, built here: an organization key and a Forgeron build key, both in
 * the trust root the Organization Host is given. Fixed seeds: the same bundle each run.
 */
import { createHash, webcrypto } from "node:crypto";

const subtle = webcrypto.subtle;
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const text = (s: string) => new TextEncoder().encode(s);
const digestOf = (bytes: Uint8Array | string) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** RFC 8785 for the plain JSON of bundle.json: sorted keys, no spaces. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null)
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

const pae = (type: string, payload: Uint8Array) => {
  const head = text(`DSSEv1 ${text(type).length} ${type} ${payload.length} `);
  const out = new Uint8Array(head.length + payload.length);
  out.set(head);
  out.set(payload, head.length);
  return out;
};

async function keyPair(seed: number) {
  const pkcs8 = Uint8Array.from([
    0x30,
    0x2e,
    0x02,
    0x01,
    0x00,
    0x30,
    0x05,
    0x06,
    0x03,
    0x2b,
    0x65,
    0x70,
    0x04,
    0x22,
    0x04,
    0x20,
    ...new Array<number>(32).fill(seed),
  ]);
  const privateKey = await subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  const jwk = await subtle.exportKey("jwk", privateKey);
  const publicKey = await subtle.importKey(
    "jwk",
    { kty: "OKP", crv: "Ed25519", x: jwk.x },
    { name: "Ed25519" },
    true,
    ["verify"],
  );
  return { privateKey, spki: b64(new Uint8Array(await subtle.exportKey("spki", publicKey))) };
}

const orgKey = await keyPair(7);
const buildKey = await keyPair(9);
const revocationKey = await keyPair(17);
const reviewKey = await keyPair(19);

/** The trust root of the Organization `org`: its own key and a Forgeron build key. */
export const trustRoot = (org: string, buildRole: "release-ca" | "official" = "release-ca") => ({
  format: "stackforge.trust-root/1",
  version: 1,
  issuedAt: "2026-12-17T09:00:00Z",
  expiresAt: "2027-12-17T09:00:00Z",
  authorities: [
    {
      id: `${org}-root`,
      role: "organization",
      owner: org,
      key: { alg: "ed25519", spki: orgKey.spki },
      validFrom: "2026-12-17T09:00:00Z",
    },
    {
      id: "forgeron-release-test",
      role: buildRole,
      key: { alg: "ed25519", spki: buildKey.spki },
      validFrom: "2026-12-01T00:00:00Z",
    },
    {
      id: "forgeron-revocation-test",
      role: "revocation",
      key: { alg: "ed25519", spki: revocationKey.spki },
      validFrom: "2026-12-01T00:00:00Z",
    },
    {
      id: "forgeron-review-test",
      role: "review",
      key: { alg: "ed25519", spki: reviewKey.spki },
      validFrom: "2026-12-01T00:00:00Z",
    },
  ],
  logs: [],
});

export interface Version {
  org: string;
  app: string;
  version: string;
  /** `[file name, SQL]`, in order. */
  migrations: [string, string][];
  permissions?: Record<string, unknown>;
  /** The code of `worker/index.js`; an empty default export otherwise. */
  worker?: string;
  /** Pages and public files: path under `assets/` to its text. */
  assets?: Record<string, string>;
  /** The manifest's `resources`; a database only otherwise. */
  resources?: Record<string, unknown>;
  connectors?: Record<string, unknown>;
  /** The manifest's `bridges` (provides and consumes). */
  bridges?: unknown;
  /** The manifest's `actions`: their access, which a bridge reads. */
  actions?: Record<string, unknown>;
  /** The organization whose app it is, by handle; `org` otherwise. */
  owner?: string;
  /** The owner is a person no certificate proves, as in a bundle a service key sent. */
  unproven?: boolean;
  /** The manifest's `mail`: the triggers of its mails. */
  mail?: unknown;
  /** The manifest's `data`: the Enclave fields it asks for. */
  data?: unknown[];
}

/** A bundle sealed by the organization and the build, its files in base64 by path. */
export async function sealedBundle(
  v: Version,
): Promise<{ digest: string; files: Record<string, string> }> {
  const files = new Map<string, Uint8Array>();
  files.set(
    "manifest.json",
    text(
      JSON.stringify({
        app: { id: v.app, version: v.version },
        resources: v.resources ?? { database: {} },
        connectors: v.connectors ?? {},
        permissions: v.permissions ?? {},
        ...(v.bridges === undefined ? {} : { bridges: v.bridges }),
        ...(v.actions === undefined ? {} : { actions: v.actions }),
        ...(v.mail === undefined ? {} : { mail: v.mail }),
        ...(v.data === undefined ? {} : { data: v.data }),
      }),
    ),
  );
  files.set("worker/index.js", text(v.worker ?? `export default {} // ${v.version}`));
  for (const [name, sql] of v.migrations) files.set(`migrations/${name}`, text(sql));
  for (const [path, body] of Object.entries(v.assets ?? {}))
    files.set(`assets/${path}`, text(body));
  const index = {
    format: "stackforge.bundle/1",
    kind: "app",
    id: v.app,
    version: v.version,
    build: {
      sdk: "0.1.0",
      builder: "0.1.0",
      sourceDateEpoch: 1797465600,
      lockfile: `sha256:${"1".repeat(64)}`,
    },
    requires: { manifest: 4, "host-api": 1 },
    entry: { worker: "worker/index.js" },
    files: [...files.keys()].sort().map((path) => ({
      path,
      size: files.get(path)!.byteLength,
      digest: digestOf(files.get(path)!),
    })),
  };
  files.set("bundle.json", text(JSON.stringify(index)));
  const digest = digestOf(canonical(index));
  const payload = text(
    JSON.stringify({
      _type: "https://in-toto.io/Statement/v1",
      subject: [{ name: "bundle.json", digest: { sha256: digest.slice(7) } }],
      predicateType: "https://github.com/forgeronsh/stackforge/attestation/release/v1",
      predicate: {
        app: { id: v.app, version: v.version },
        distribution: "internal",
        owner: {
          kind: v.unproven === true ? "person" : "organization",
          handle: v.owner ?? v.org,
        },
        signedFor: v.org,
        signer: { identity: `${v.org}-root`, via: "build-worker" },
        manifest: { digest: digestOf(files.get("manifest.json")!), permissions: digestOf("{}") },
        grants: [],
      },
    }),
  );
  const entry = async (role: string, hint: string, key: webcrypto.CryptoKey) => ({
    role,
    mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
    verificationMaterial: { publicKey: { hint }, tlogEntries: [] },
    dsseEnvelope: {
      payload: b64(payload),
      payloadType: "application/vnd.in-toto+json",
      signatures: [
        {
          sig: b64(
            new Uint8Array(
              await subtle.sign(
                { name: "Ed25519" },
                key,
                pae("application/vnd.in-toto+json", payload),
              ),
            ),
          ),
          keyid: hint,
        },
      ],
    },
  });
  files.set(
    "signature.json",
    text(
      JSON.stringify({
        format: "stackforge.signature/1",
        subject: digest,
        signatures: [
          await entry("publisher", `${v.org}-root`, orgKey.privateKey),
          await entry("build", "forgeron-release-test", buildKey.privateKey),
        ],
      }),
    ),
  );
  return {
    digest,
    files: Object.fromEntries([...files].map(([path, bytes]) => [path, b64(bytes)])),
  };
}
