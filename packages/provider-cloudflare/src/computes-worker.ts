/**
 * The Worker of Forgeron Cloud's boxes for `compute()`, `forgeron-computes`
 * (`wrangler.computes.jsonc`): one Durable Object class per size, each with its container, and
 * nothing else. No route and no `workers.dev` address: the App Hosts reach the boxes through their Durable
 * Object bindings (`script_name`).
 */
import { ComputeObject } from "./computes.ts";

export class SmallCompute extends ComputeObject {}
export class MediumCompute extends ComputeObject {}
export class LargeCompute extends ComputeObject {}

export default {
  fetch: () => new Response("Not found.", { status: 404 }),
} satisfies ExportedHandler;
