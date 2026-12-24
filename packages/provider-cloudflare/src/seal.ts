/**
 * Forgeron Cloud's build seal (C9, D-046): the release statement of a bundle Forgeron built,
 * signed by the build authority's key. Only the Seal Worker calls it, and only for a bundle the
 * Builds service built: the digest it seals is the one the build produced, never one it is told.
 */
import { isExceptional, needsForgeronBuild } from "@stackforge/contracts/manifest";
import {
  BUNDLE_SIGNATURE,
  IN_TOTO_PAYLOAD_TYPE,
  ReleaseStatementSchema,
  SIGNATURE_FORMAT,
  SIGSTORE_BUNDLE_MEDIA_TYPE,
  type ReleaseStatement,
  type SignatureEntry,
  type SignatureEnvelope,
} from "@stackforge/contracts/bundle";
import { isReservedAppId, preAuthEncoding } from "@stackforge/contracts/trust";

import { inspectBundle } from "./build.ts";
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

/** The files of a bundle Forgeron sealed, its developer's seal added to signature.json. */
export function addSeal(
  files: Record<string, Uint8Array<ArrayBuffer>>,
  publisher: SignatureEntry,
): Record<string, Uint8Array<ArrayBuffer>> {
  const { subject, signatures } = JSON.parse(
    new TextDecoder().decode(files[BUNDLE_SIGNATURE]),
  ) as SignatureEnvelope;
  const envelope = { format: SIGNATURE_FORMAT, subject, signatures: [publisher, ...signatures] };
  return { ...files, [BUNDLE_SIGNATURE]: new TextEncoder().encode(JSON.stringify(envelope)) };
}

export type SealRefusal =
  | "invalid_statement"
  | "other_bundle"
  | "not_built_here"
  | "not_countersigned";

/**
 * Seals `statement` for the bundle `digest` (`sha256:…`, of bundle.json) that a build made. The
 * statement must name that bundle and say a build worker made it.
 */
export async function sealBuild(
  digest: string,
  statement: unknown,
  signer: Signer,
  /**
   * `built`: a bundle Forgeron's build worker made. `countersigned`: a bundle built elsewhere
   * (the developer's workstation, their CI or a service key), which Forgeron only vouches for:
   * the seal is the same, the statement's `signer.via` tells which one it is.
   */
  provenance: "built" | "countersigned" = "built",
): Promise<{ ok: true; seal: BuildSeal } | { ok: false; reason: SealRefusal }> {
  const parsed = ReleaseStatementSchema.safeParse(statement);
  if (!parsed.success) return { ok: false, reason: "invalid_statement" };
  const release: ReleaseStatement = parsed.data;
  if (`sha256:${release.subject[0]?.digest.sha256}` !== digest)
    return { ok: false, reason: "other_bundle" };
  const built = release.predicate.signer.via === "build-worker";
  if (provenance === "built" && !built) return { ok: false, reason: "not_built_here" };
  if (provenance === "countersigned" && built) return { ok: false, reason: "not_countersigned" };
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

/** What a developer's CLI says of the Static Analyser's run before the bundle was packed. */
export interface AnalysisClaim {
  /** The CLI that ran it (its version). */
  analyzer: string;
  errors: number;
  warnings: number;
  /** The digest of bundle.json the run ended in: the claim names this bundle and no other. */
  bundle: string;
}

export type CountersignRefusal =
  | "bad_bundle"
  | "analysis_errors"
  | "analysis_other_bundle"
  | "needs_clearance"
  | "not_logged"
  | SealRefusal;

/**
 * Forgeron's production seal on a bundle built elsewhere (the developer's workstation, CI
 * or a service key): the Seal Worker reads the archive itself (never a digest or a statement it
 * is given), checks it is a whole app bundle of `app`, that the Static Analyser's run the CLI
 * reports was clean and ended in this very bundle, and that it asks for no `system.*` or
 * `feature.*` permission, but the `feature.*` Forgeron granted in advance (`cleared`; the server
 * that installs it checks the Clearance itself). It never builds, and sees no source: the seal says "a recognized developer sent this, its analysis was clean".
 */
export async function countersignBundle(
  input: {
    archive: Uint8Array<ArrayBuffer>;
    app: string;
    owner: { kind: "person" | "organization"; handle: string };
    signer: { identity: string; via: "workstation" | "ci" | "service-key" };
    analysis: AnalysisClaim;
    cleared?: readonly string[];
    at: string;
  },
  signer: Signer,
  log?: SealLog,
): Promise<
  | {
      ok: true;
      seal: BuildSeal;
      digest: string;
      version: string;
      permissions: string[];
      logIndex: number | null;
    }
  | { ok: false; reason: CountersignRefusal; detail?: string }
> {
  const checked = await inspectBundle(
    input.archive,
    {
      app: input.app,
      owner: input.owner,
      distribution: "internal",
      requestedBy: input.signer.identity,
    },
    { id: "countersign", at: input.at },
    input.signer,
  );
  if (!checked.ok)
    return {
      ok: false,
      reason: "bad_bundle",
      detail:
        checked.detail === undefined ? checked.reason : `${checked.reason}: ${checked.detail}`,
    };
  const { analysis } = input;
  if (analysis.errors !== 0)
    return { ok: false, reason: "analysis_errors", detail: `${analysis.errors} error(s)` };
  if (analysis.bundle !== checked.digest) return { ok: false, reason: "analysis_other_bundle" };
  let permissions: string[] = [];
  let version = "";
  try {
    const manifest = JSON.parse(new TextDecoder().decode(checked.files.get("manifest.json"))) as {
      app?: { version?: string };
      permissions?: Record<string, unknown>;
    };
    permissions = Object.keys(manifest.permissions ?? {});
    version = String(manifest.app?.version ?? "");
  } catch {
    return { ok: false, reason: "bad_bundle", detail: "manifest.json" };
  }
  const exceptional = permissions.find(
    (p) => isExceptional(p) && (needsForgeronBuild(p) || !input.cleared?.includes(p)),
  );
  if (exceptional !== undefined)
    return { ok: false, reason: "needs_clearance", detail: exceptional };
  const sealed = await sealBuild(checked.digest, checked.statement, signer, "countersigned");
  if (!sealed.ok) return sealed;
  let logIndex: number | null = null;
  if (log !== undefined) {
    const logged = await log.append(new TextEncoder().encode(JSON.stringify(sealed.seal)));
    if (!logged.ok) return { ok: false, reason: "not_logged" };
    logIndex = logged.index;
  }
  return { ok: true, seal: sealed.seal, digest: checked.digest, version, permissions, logIndex };
}
