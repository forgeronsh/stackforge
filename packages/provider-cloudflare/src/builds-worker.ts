/**
 * The Worker of Forgeron Cloud's Builds service (P2-19), `forgeron-builds`
 * (`wrangler.builds.jsonc`): it holds the builds, one Durable Object each with its container,
 * and nothing else. No route and no `workers.dev` address: the platform and the Seal Worker reach
 * the builds through their Durable Object bindings (`script_name`).
 *
 * Its `Registry` entrypoint is what a builder's container may fetch while it installs (see
 * registry.ts); the builds reach it through a service binding to this same Worker (SF_REGISTRY).
 */
import { WorkerEntrypoint } from "cloudflare:workers";

import { registryFetch } from "./registry.ts";

export { BuildObject } from "./builds.ts";

/** The reads a builder's container may make, nothing more. */
export class Registry extends WorkerEntrypoint {
  override fetch(request: Request): Promise<Response> {
    return registryFetch(request);
  }
}

export default {
  fetch: () => new Response("Not found.", { status: 404 }),
} satisfies ExportedHandler;
