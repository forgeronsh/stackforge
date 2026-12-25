/**
 * The Seal Worker of Forgeron Cloud (D-056): a Worker of its own, `forgeron-seal`, the only one
 * holding the build seal's key and the public log's key, as secrets. It has no route and no
 * `workers.dev` address: the platform reaches it through a service binding (`SF_SEAL`, to its default
 * entrypoint), and its one method is `seal(build)`. It reads the build the Builds service recorded, never a digest or
 * a statement it is given, writes the seal to the public log, then hands the seal to the build.
 *
 * Its configuration is `wrangler.seal.jsonc`. Who may deploy it is who may read its keys: the
 * platform's deploy token is scoped to the platform's Worker alone.
 */
import { WorkerEntrypoint } from "cloudflare:workers";

import type { PartnerApproval, StopOrder } from "@stackforge/contracts/trust";

import type { BuildObject } from "./builds.ts";
import {
  signClearance,
  signPartnerApproval,
  type AdvanceClearance,
  type GrantRefusal,
  type NewClearance,
  type NewPartnerApproval,
  type Signed,
} from "./grants.ts";
import type { LogObject } from "./log.ts";
import type {
  NewRevocation,
  NewStop,
  RevocationRefusal,
  RevocationsObject,
  SignedRevocations,
} from "./revocations.ts";
import { localSigner, type Signer } from "./signer.ts";
import {
  countersignBundle,
  type AnalysisClaim,
  type BuildSeal,
  type CountersignRefusal,
  sealOfficialBuild,
  sealRecordedBuild,
  type RecordedBuild,
  type SealRefusal,
} from "./seal.ts";

/** The bindings of the Seal Worker. */
export interface SealBindings {
  /** The builds, in the Worker of the Builds service (`script_name`). */
  SF_BUILD?: DurableObjectNamespace<BuildObject>;
  /** The public log of seals, which this Worker holds (with `SF_LOG_KEY`, `SF_LOG_ORIGIN`). */
  SF_LOG?: DurableObjectNamespace<LogObject>;
  /** The release-ca's authority id in the trust root (`forgeron-release-1`): a new one per key. */
  SF_RELEASE_ID?: string;
  /** The release-ca's private key, Ed25519 PKCS #8 in base64: a secret. */
  SF_RELEASE_KEY?: string;
  /** The official authority's id in the trust root (`forgeron-official-1`). */
  SF_OFFICIAL_ID?: string;
  /** The official authority's private key, Ed25519 PKCS #8 in base64: a secret. */
  SF_OFFICIAL_KEY?: string;
  /** The review authority's id in the trust root (`forgeron-review-3`). */
  SF_REVIEW_ID?: string;
  /** Its private key, Ed25519 PKCS #8 in base64: a secret. It signs what Forgeron grants. */
  SF_REVIEW_KEY?: string;
  /** Forgeron's revocation list, which this Worker signs (`SF_REVOCATION_KEY`, `_ID`). */
  SF_REVOCATIONS?: DurableObjectNamespace<RevocationsObject>;
}

/** Why the Seal Worker did not seal. */
export type SealWorkerRefusal =
  | SealRefusal
  | "not_built"
  | "not_logged"
  | "not_configured"
  | "not_official";

/** The log the seals go to: one per Seal Worker. */
export const SEAL_LOG = "builds";

/** The release key of `env`, or `null` when the Worker lacks it. */
export async function releaseSigner(env: SealBindings): Promise<Signer | null> {
  if (env.SF_RELEASE_KEY === undefined || env.SF_RELEASE_ID === undefined) return null;
  return localSigner(env.SF_RELEASE_ID, env.SF_RELEASE_KEY);
}

/** The official key of `env`, or `null` when the Worker does not hold it yet. */
export async function officialSigner(env: SealBindings): Promise<Signer | null> {
  if (env.SF_OFFICIAL_KEY === undefined || env.SF_OFFICIAL_ID === undefined) return null;
  return localSigner(env.SF_OFFICIAL_ID, env.SF_OFFICIAL_KEY);
}

/** The review key of `env`, or `null` when the Worker does not hold it yet. */
async function grantSigner(env: SealBindings): Promise<Signer | null> {
  if (env.SF_REVIEW_KEY === undefined || env.SF_REVIEW_ID === undefined) return null;
  return localSigner(env.SF_REVIEW_ID, env.SF_REVIEW_KEY);
}

export default class SealService extends WorkerEntrypoint<SealBindings> {
  /**
   * Seals the build `name` (the name the deploy gave it in `SF_BUILD`): it must be built, and
   * is sealed once. The seal is in the log before the build has it.
   */
  async seal(
    name: string,
  ): Promise<{ ok: true; logIndex: number } | { ok: false; reason: SealWorkerRefusal }> {
    const builds = this.env.SF_BUILD;
    const logs = this.env.SF_LOG;
    const signer = await releaseSigner(this.env);
    if (builds === undefined || logs === undefined || signer === null)
      return { ok: false, reason: "not_configured" };
    const build = builds.get(builds.idFromName(name)) as unknown as RecordedBuild;
    const log = logs.get(logs.idFromName(SEAL_LOG));
    const sealed = await sealRecordedBuild(build, signer, log);
    if (!sealed.ok) return sealed;
    return { ok: true, logIndex: sealed.logIndex ?? 0 };
  }

  /**
   * Seals the build `name` of a Forgeron app (`forgeron.` identifier) with the official key. Only
   * the platform's operator path calls it, for the system apps. `not_configured` while the
   * Worker holds no official key: the caller then seals as before.
   */
  async sealOfficial(
    name: string,
  ): Promise<{ ok: true; logIndex: number } | { ok: false; reason: SealWorkerRefusal }> {
    const builds = this.env.SF_BUILD;
    const logs = this.env.SF_LOG;
    const signer = await officialSigner(this.env);
    if (builds === undefined || logs === undefined || signer === null)
      return { ok: false, reason: "not_configured" };
    const build = builds.get(builds.idFromName(name)) as unknown as RecordedBuild;
    const log = logs.get(logs.idFromName(SEAL_LOG));
    const sealed = await sealOfficialBuild(build, signer, log);
    if (!sealed.ok) return sealed;
    return { ok: true, logIndex: sealed.logIndex ?? 0 };
  }

  /**
   * Counter-signs a bundle built elsewhere (see `countersignBundle`): the seal that goes in its
   * signature.json, the bundle's digest and version. `not_configured` while the Worker has no
   * release key or log.
   */
  async countersign(input: {
    archive: Uint8Array<ArrayBuffer>;
    app: string;
    owner: { kind: "person" | "organization"; handle: string };
    signer: { identity: string; via: "workstation" | "ci" | "service-key" };
    analysis: AnalysisClaim;
    /** The exceptional permissions Forgeron granted its publisher in advance. */
    cleared?: string[];
  }): Promise<
    | { ok: true; seal: BuildSeal; digest: string; version: string; logIndex: number | null }
    | { ok: false; reason: CountersignRefusal | "not_configured"; detail?: string }
  > {
    const logs = this.env.SF_LOG;
    const signer = await releaseSigner(this.env);
    if (logs === undefined || signer === null) return { ok: false, reason: "not_configured" };
    const done = await countersignBundle(
      { ...input, at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z") },
      signer,
      logs.get(logs.idFromName(SEAL_LOG)),
    );
    if (!done.ok) return done;
    const { permissions: _kept, ...reply } = done;
    return reply;
  }

  /** Signs exceptional permissions granted in advance (C9, Clearance). */
  async clear(
    input: NewClearance,
  ): Promise<({ ok: true } & Signed<AdvanceClearance>) | { ok: false; reason: GrantRefusal }> {
    const signer = await grantSigner(this.env);
    if (signer === null) return { ok: false, reason: "not_configured" };
    return signClearance(signer, input, Date.now());
  }

  /** Signs the approval of one app of a Partner (C9). */
  async approvePartner(
    input: NewPartnerApproval,
  ): Promise<({ ok: true } & Signed<PartnerApproval>) | { ok: false; reason: GrantRefusal }> {
    const signer = await grantSigner(this.env);
    if (signer === null) return { ok: false, reason: "not_configured" };
    return signPartnerApproval(signer, input, Date.now());
  }

  /** Revokes something for every server (C9): the new list, signed by the revocation key. */
  async revoke(
    entry: NewRevocation,
  ): Promise<({ ok: true } & SignedRevocations) | { ok: false; reason: RevocationRefusal }> {
    return (await this.#revocations()?.add(entry)) ?? { ok: false, reason: "not_configured" };
  }

  /**
   * Pauses versions of an app everywhere (C9, stop order): signed by the revocation and the
   * review keys, both held here, so the order is as safe as this Worker.
   */
  async stop(
    input: NewStop,
  ): Promise<
    ({ ok: true; order: StopOrder } & SignedRevocations) | { ok: false; reason: RevocationRefusal }
  > {
    return (await this.#revocations()?.stop(input)) ?? { ok: false, reason: "not_configured" };
  }

  /** Ends a stop order. */
  async lift(
    order: string,
    message?: string,
  ): Promise<({ ok: true } & SignedRevocations) | { ok: false; reason: RevocationRefusal }> {
    return (
      (await this.#revocations()?.lift(order, message)) ?? { ok: false, reason: "not_configured" }
    );
  }

  /** The revocation list now; `null` while this Worker has no revocation key. */
  async revocations(): Promise<SignedRevocations | null> {
    return (await this.#revocations()?.current()) ?? null;
  }

  #revocations(): DurableObjectStub<RevocationsObject> | undefined {
    const ns = this.env.SF_REVOCATIONS;
    return ns?.get(ns.idFromName("revocations"));
  }

  /** The log's public read API (`/checkpoint`, `/tile/…`), for the platform to serve. */
  override async fetch(request: Request): Promise<Response> {
    const logs = this.env.SF_LOG;
    if (logs === undefined) return new Response("Not found.", { status: 404 });
    return logs.get(logs.idFromName(SEAL_LOG)).fetch(request);
  }
}

export { LogObject } from "./log.ts";
export { RevocationsObject } from "./revocations.ts";
