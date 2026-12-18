import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planFor } from "./plan.ts";

interface R2Binding {
  bucket_name: string;
  jurisdiction?: string;
}
interface WranglerSection {
  vars?: { SF_DOMAIN?: string };
  routes?: { pattern: string; zone_name?: string }[];
  r2_buckets?: R2Binding[];
}
interface Wrangler extends WranglerSection {
  env?: Record<string, WranglerSection>;
}

// The platform's wrangler.jsonc, read as JSON once its comments and trailing commas are gone.
function readWrangler(): Wrangler {
  const text = readFileSync(
    new URL("../../packages/provider-cloudflare/wrangler.jsonc", import.meta.url),
    "utf8",
  );
  const json = text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n")
    .replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(json) as Wrangler;
}

const wrangler = readWrangler();
const sections: WranglerSection[] = [wrangler, ...Object.values(wrangler.env ?? {})];

describe("planFor", () => {
  const plan = planFor("forgeron.sh");

  it("has every bucket the platform binds, in its jurisdiction", () => {
    const bound = new Map<string, string | undefined>();
    for (const section of sections) {
      for (const binding of section.r2_buckets ?? []) {
        bound.set(binding.bucket_name, binding.jurisdiction);
      }
    }
    const planned = new Map(plan.buckets.map((bucket) => [bucket.name, bucket.jurisdiction]));
    expect(planned).toEqual(bound);
  });

  it("is for the domain and zone the platform routes", () => {
    for (const section of sections) {
      expect(section.vars?.SF_DOMAIN).toBe(plan.domain);
      for (const route of section.routes ?? []) {
        expect(route.zone_name).toBe(plan.domain);
        expect(route.pattern).toBe(`*.${plan.domain}/*`);
      }
    }
  });

  it("sends every first-level name to the platform through a proxied record", () => {
    expect(plan.records).toContainEqual(
      expect.objectContaining({ name: "*", type: "AAAA", content: "100::", proxied: true }),
    );
  });

  it("names each resource once", () => {
    const keys = [...plan.buckets, ...plan.records].map((resource) => resource.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
