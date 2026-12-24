/**
 * What the deploy tests share: the notes bundle of the fixtures at any version (what a build of
 * the tests makes), and a workerd that runs the whole of Forgeron Cloud's deploy path.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { root } from "./bundle.ts";
import { trustRoot } from "./sealed.ts";
import { writeZip, type ZipEntry } from "../src/zip.ts";
import { startWorkerd, type Workerd } from "../src/testing.ts";

const sha256 = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

function filesOf(dir: string, prefix = ""): ZipEntry[] {
  return readdirSync(dir)
    .flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory()
        ? filesOf(path, `${prefix}${name}/`)
        : [{ path: `${prefix}${name}`, bytes: new Uint8Array(readFileSync(path)) }];
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

/**
 * The notes bundle of the fixtures (`lea.notes`) at `version`, unsealed, zipped; under another
 * app id when `app` is given, asking for `permissions` more.
 */
export async function notesBundle(
  version: string,
  app?: string,
  permissions: Record<string, unknown> = {},
): Promise<Uint8Array> {
  const files = filesOf(join(root, "fixtures/bundle/valid/notes"));
  const manifest = files.find((f) => f.path === "manifest.json")!;
  const parsed = JSON.parse(new TextDecoder().decode(manifest.bytes));
  parsed.app.version = version;
  if (app !== undefined) parsed.app.id = app;
  Object.assign(parsed.permissions, permissions);
  manifest.bytes = new TextEncoder().encode(JSON.stringify(parsed));
  const index = files.find((f) => f.path === "bundle.json")!;
  const bundle = JSON.parse(new TextDecoder().decode(index.bytes));
  bundle.version = version;
  if (app !== undefined) bundle.id = app;
  for (const file of bundle.files)
    if (file.path === "manifest.json") {
      file.size = manifest.bytes.length;
      file.digest = sha256(manifest.bytes);
    }
  index.bytes = new TextEncoder().encode(JSON.stringify(bundle));
  return writeZip(files);
}

/** A key of test/sealed.ts by its seed, PKCS #8, base64. */
const keyOf = (seed: number) =>
  Buffer.from([
    ...[0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22],
    ...[0x04, 0x20],
    ...new Array<number>(32).fill(seed),
  ]).toString("base64");

/** The build, revocation and review keys of test/sealed.ts. */
export const BUILD_KEY = keyOf(9);
const REVOCATION_KEY = keyOf(17);
const REVIEW_KEY = keyOf(19);

/** The device's own signature on the release statement Forgeron Cloud asks it to seal. */
export async function publisherSeal(
  dev: { device: string; signBytes(message: Uint8Array<ArrayBuffer>): Promise<Uint8Array> },
  statement: string,
) {
  const payload = Buffer.from(statement, "base64");
  const payloadType = "application/vnd.in-toto+json";
  const head = Buffer.from(`DSSEv1 ${payloadType.length} ${payloadType} ${payload.length} `);
  const sig = await dev.signBytes(new Uint8Array(Buffer.concat([head, payload])));
  return {
    entry: {
      role: "publisher",
      mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
      verificationMaterial: { publicKey: { hint: dev.device }, tlogEntries: [] },
      dsseEnvelope: {
        payload: statement,
        payloadType,
        signatures: [{ sig: Buffer.from(sig).toString("base64"), keyid: dev.device }],
      },
    },
  };
}

/**
 * Forgeron Cloud with accounts, Organizations, builds and deploys, the Organizations trusting
 * the build key of the tests. Its account address is `console.forgeron.test`; a call to
 * `/v1/...` on the worker's own address reaches it too, as the CLI sends them.
 */
export async function deployCloud(
  org: string,
  more: Record<string, string> = {},
  /** The address of a real builder (`builder.ts`); the stand-in of app-worker.ts without one. */
  builder?: string,
): Promise<Workerd> {
  const ca = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(
    (await crypto.subtle.exportKey("pkcs8", ca.privateKey)) as ArrayBuffer,
  );
  return startWorkerd({
    entry: fileURLToPath(new URL("./app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
      SF_ACCOUNTS: "AccountsObject",
      SF_CONTROL: "ControlObject",
      SF_BACKUP_BUCKET: "BackupBucket",
      SF_BUILD: "BuildObject",
      SF_DEPLOY: "DeployObject",
      SF_LOG: "LogObject",
      SF_REVOCATIONS: "RevocationsObject",
    },
    text: {
      APP: "{}",
      SF_IDENTITY_CA_ID: "forgeron-identity-ca-test",
      SF_IDENTITY_CA_KEY: Buffer.from(pkcs8).toString("base64"),
      SF_TRUST_ROOT: JSON.stringify(trustRoot(org)),
      SF_RELEASE_ID: "forgeron-release-test",
      SF_RELEASE_KEY: BUILD_KEY,
      SF_LOG_KEY: BUILD_KEY,
      SF_REVOCATION_ID: "forgeron-revocation-test",
      SF_REVOCATION_KEY: REVOCATION_KEY,
      SF_REVIEW_ID: "forgeron-review-test",
      SF_REVIEW_KEY: REVIEW_KEY,
      SF_BACKUP_KEY: Buffer.alloc(32, 7).toString("base64"),
      ...more,
    },
    loaders: ["LOADER"],
    entrypoints: { SF_SEAL: "SealService" },
    ...(builder === undefined ? {} : { servers: { SF_TEST_BUILDER: builder } }),
  });
}
