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

import type { BuildObject } from "./builds.ts";
import type { LogObject } from "./log.ts";
import { localSigner, type Signer } from "./signer.ts";
import { sealRecordedBuild, type RecordedBuild, type SealRefusal } from "./seal.ts";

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
}

/** Why the Seal Worker did not seal. */
export type SealWorkerRefusal = SealRefusal | "not_built" | "not_logged" | "not_configured";

/** The log the seals go to: one per Seal Worker. */
export const SEAL_LOG = "builds";

/** The release key of `env`, or `null` when the Worker lacks it. */
export async function releaseSigner(env: SealBindings): Promise<Signer | null> {
  if (env.SF_RELEASE_KEY === undefined || env.SF_RELEASE_ID === undefined) return null;
  return localSigner(env.SF_RELEASE_ID, env.SF_RELEASE_KEY);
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

  /** The log's public read API (`/checkpoint`, `/tile/…`), for the platform to serve. */
  override async fetch(request: Request): Promise<Response> {
    const logs = this.env.SF_LOG;
    if (logs === undefined) return new Response("Not found.", { status: 404 });
    return logs.get(logs.idFromName(SEAL_LOG)).fetch(request);
  }
}

export { LogObject } from "./log.ts";
