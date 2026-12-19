/**
 * Forgeron Cloud's build seal (C9, D-046): the release statement of a bundle Forgeron built,
 * signed by the build authority's key. Only the Seal Worker calls it, and only for a bundle the
 * Builds service built: the digest it seals is the one the build produced, never one it is told.
 */
import {
  IN_TOTO_PAYLOAD_TYPE,
  ReleaseStatementSchema,
  SIGSTORE_BUNDLE_MEDIA_TYPE,
  type ReleaseStatement,
} from "@stackforge/contracts/bundle";
import { isReservedAppId, preAuthEncoding } from "@stackforge/contracts/trust";

import type { Signer } from "./signer.ts";

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};

/** One entry of signature.json, the build's. */
export interface BuildSeal {
  role: "build";
  mediaType: typeof SIGSTORE_BUNDLE_MEDIA_TYPE;
  verificationMaterial: { publicKey: { hint: string }; tlogEntries: never[] };
  dsseEnvelope: {
    payload: string;
    payloadType: typeof IN_TOTO_PAYLOAD_TYPE;
    signatures: [{ sig: string; keyid: string }];
  };
}

export type SealRefusal = "invalid_statement" | "other_bundle" | "not_built_here";

/**
 * Seals `statement` for the bundle `digest` (`sha256:…`, of bundle.json) that a build made. The
 * statement must name that bundle and say a build worker made it.
 */
export async function sealBuild(
  digest: string,
  statement: unknown,
  signer: Signer,
): Promise<{ ok: true; seal: BuildSeal } | { ok: false; reason: SealRefusal }> {
  const parsed = ReleaseStatementSchema.safeParse(statement);
  if (!parsed.success) return { ok: false, reason: "invalid_statement" };
  const release: ReleaseStatement = parsed.data;
  if (`sha256:${release.subject[0]?.digest.sha256}` !== digest)
    return { ok: false, reason: "other_bundle" };
  if (release.predicate.signer.via !== "build-worker")
    return { ok: false, reason: "not_built_here" };
  const payload = new TextEncoder().encode(JSON.stringify(release));
  const signature = await signer.sign(preAuthEncoding(IN_TOTO_PAYLOAD_TYPE, payload));
  return {
    ok: true,
    seal: {
      role: "build",
      mediaType: SIGSTORE_BUNDLE_MEDIA_TYPE,
      verificationMaterial: { publicKey: { hint: signer.authority }, tlogEntries: [] },
      dsseEnvelope: {
        payload: toBase64(payload),
        payloadType: IN_TOTO_PAYLOAD_TYPE,
        signatures: [{ sig: toBase64(signature), keyid: signer.authority }],
      },
    },
  };
}

/** What the Seal Worker reads of a build, and where it puts the seal: the build's own object. */
export interface RecordedBuild {
  /** The build as the Builds service recorded it; `null` when there is no such build. */
  record(): Promise<{ state: string; digest: string | null; statement: unknown } | null>;
  attachSeal(
    seal: BuildSeal,
    logIndex?: number,
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
}

/** The public log, where the Seal Worker writes each seal before giving it out. */
export interface SealLog {
  append(
    entry: Uint8Array<ArrayBuffer>,
  ): Promise<{ ok: true; index: number; size: number } | { ok: false; reason: string }>;
}

/**
 * The Seal Worker's one job: seal a build the Builds service recorded as built, with the digest
 * and statement it recorded, never ones the caller gives. The seal goes into the public log
 * first, then to the build; a build is sealed once.
 */
export async function sealRecordedBuild(
  build: RecordedBuild,
  signer: Signer,
  log?: SealLog,
): Promise<
  | { ok: true; seal: BuildSeal; logIndex: number | null }
  | { ok: false; reason: SealRefusal | "not_built" | "not_logged" }
> {
  const record = await build.record();
  if (record === null || record.state !== "built" || record.digest === null)
    return { ok: false, reason: "not_built" };
  const sealed = await sealBuild(record.digest, record.statement, signer);
  if (!sealed.ok) return sealed;
  let logIndex: number | null = null;
  if (log !== undefined) {
    const logged = await log.append(new TextEncoder().encode(JSON.stringify(sealed.seal)));
    if (!logged.ok) return { ok: false, reason: "not_logged" };
    logIndex = logged.index;
  }
  const attached = await build.attachSeal(sealed.seal, logIndex ?? undefined);
  return attached.ok ? { ...sealed, logIndex } : { ok: false, reason: "not_built" };
}

/**
 * The official seal (C9, « Niveaux »): the same seal as a build's, made with the `official`
 * authority's key, and only for a Forgeron app (`forgeron.` identifier) that the Builds service
 * built. The caller is the platform's operator path (system apps); a user's build never gets it.
 */
export async function sealOfficialBuild(
  build: RecordedBuild,
  signer: Signer,
  log?: SealLog,
): Promise<
  | { ok: true; seal: BuildSeal; logIndex: number | null }
  | { ok: false; reason: SealRefusal | "not_built" | "not_logged" | "not_official" }
> {
  const record = await build.record();
  const app = (record?.statement as { predicate?: { app?: { id?: unknown } } } | null | undefined)
    ?.predicate?.app?.id;
  if (typeof app !== "string" || !isReservedAppId(app))
    return { ok: false, reason: "not_official" };
  return sealRecordedBuild(build, signer, log);
}
