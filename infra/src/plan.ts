// What the Cloudflare account of Forgeron Cloud holds, as plain data: index.ts turns it into
// Pulumi resources, plan.test.ts checks it against the platform's wrangler.jsonc. No Pulumi here.

/** An R2 bucket. Every bucket of the platform holds data: none is ever deleted by Pulumi. */
interface Bucket {
  /** The Pulumi name, stable across renames of the bucket. */
  readonly key: string;
  readonly name: string;
  /** "eu" keeps the data in the European Union (and changes the bucket's S3 address). */
  readonly jurisdiction: "eu";
}

/** A DNS record of the platform's zone. */
interface DnsRecord {
  readonly key: string;
  /** Relative to the zone: "*" is every first-level name. */
  readonly name: string;
  readonly type: "AAAA";
  readonly content: string;
  readonly proxied: boolean;
}

export interface Plan {
  readonly domain: string;
  readonly buckets: readonly Bucket[];
  readonly records: readonly DnsRecord[];
}

/**
 * The account for one domain. The bucket names are those of
 * packages/provider-cloudflare/wrangler.jsonc. Not here: the records of ui., font. and icons.
 * (the Workers of forgeronsh/ui make them as custom domains), the apex (the landing's), and the
 * records that Email Sending adds when the domain is onboarded.
 */
export function planFor(domain: string): Plan {
  return {
    domain,
    buckets: [
      { key: "code", name: "forgeron-code", jurisdiction: "eu" },
      { key: "backups", name: "forgeron-backups", jurisdiction: "eu" },
      { key: "blobs", name: "forgeron-blobs", jurisdiction: "eu" },
    ],
    records: [
      {
        key: "wildcard",
        name: "*",
        type: "AAAA",
        // The discard prefix: the record only exists so that the route `*.<domain>/*` of the
        // platform Worker catches every first-level name; no request reaches this address.
        content: "100::",
        proxied: true,
      },
    ],
  };
}
