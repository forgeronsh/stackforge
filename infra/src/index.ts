// The Pulumi program of Forgeron Cloud's Cloudflare account: the resources of plan.ts, one stack
// per environment (only production today). See README.md for the state, the first run and the
// adoption of what was made by hand.
//
// The Workers are not here: wrangler deploys them with packages/provider-cloudflare/wrangler.jsonc
// (and the ui repository's own). Secret values never enter this program or its state: they go
// straight to `wrangler secret put` (packages/provider-cloudflare/scripts/production-secrets.ts).
import * as cloudflare from "@pulumi/cloudflare";
import * as pulumi from "@pulumi/pulumi";
import { planFor } from "./plan.ts";

const STACKS = ["production"] as const;

const stack = pulumi.getStack();
if (!(STACKS as readonly string[]).includes(stack)) {
  throw new Error(`Unknown stack: ${stack} (expected: ${STACKS.join(", ")}).`);
}

const config = new pulumi.Config();
const accountId = config.get("accountId") ?? process.env["CLOUDFLARE_ACCOUNT_ID"];
if (accountId === undefined || accountId === "") {
  throw new Error("CLOUDFLARE_ACCOUNT_ID is missing (or the stack's accountId setting).");
}
const plan = planFor(config.require("domain"));

// Resources made by hand before this stack existed are imported, not made again, while these
// settings are in Pulumi.<stack>.yaml (README.md, "First run"). An import only succeeds when the
// inputs below match the resource as it is: hence no comment on the DNS record, which the guide
// makes without one.
const adoptBuckets = config.getBoolean("adoptBuckets") ?? false;
// A record's import id is "<zone id>/<record id>".
const adoptedRecords: Record<string, string | undefined> = {
  wildcard: config.get("wildcardRecord"),
};

// A resource that holds data is never deleted nor replaced without lifting `protect` by hand,
// and stays in the account if the stack is destroyed.
const kept = (importId: string | undefined): pulumi.CustomResourceOptions => ({
  protect: true,
  retainOnDelete: true,
  ...(importId === undefined ? {} : { import: importId }),
});

const buckets = plan.buckets.map(
  (bucket) =>
    new cloudflare.R2Bucket(
      bucket.key,
      { accountId, name: bucket.name, jurisdiction: bucket.jurisdiction },
      kept(adoptBuckets ? `${accountId}/${bucket.name}/${bucket.jurisdiction}` : undefined),
    ),
);

const zone = cloudflare.getZoneOutput({ filter: { name: plan.domain } });

const records = plan.records.map((record) => {
  const imported = adoptedRecords[record.key];
  return new cloudflare.DnsRecord(
    record.key,
    {
      zoneId: zone.zoneId,
      name: record.name === "@" ? plan.domain : `${record.name}.${plan.domain}`,
      type: record.type,
      content: record.content,
      proxied: record.proxied,
      // 1 is "automatic", the only value a proxied record takes.
      ttl: 1,
    },
    imported === undefined ? {} : { import: imported },
  );
});

export const zoneId = zone.zoneId;
export const bucketNames = buckets.map((bucket) => bucket.name);
export const recordNames = records.map((record) => record.name);
