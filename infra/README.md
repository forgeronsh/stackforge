# infra

The Cloudflare account of Forgeron Cloud, described with [Pulumi](https://www.pulumi.com/) in TypeScript (run by Bun): the R2 buckets of the platform and the DNS record that sends every first-level name to it. One stack per environment; only `production` today.

| Resource | Name | Where it is used |
| --- | --- | --- |
| R2 bucket, jurisdiction `eu` | `forgeron-code` | code of the installed versions (`SF_CODE_BUCKET`) |
| R2 bucket, jurisdiction `eu` | `forgeron-backups` | encrypted backups (`SF_BACKUP_BUCKET`) |
| R2 bucket, jurisdiction `eu` | `forgeron-blobs` | sources sent by `stackforge deploy` (`SF_BLOB_BUCKET`) |
| DNS record `*` | `AAAA 100::`, proxied | every `<org>.` and `<app>-<org>.` name reaches the route `*.forgeron.sh/*` |

What is not here, on purpose:

- **The Workers.** wrangler deploys them: `packages/provider-cloudflare/wrangler.jsonc` for the platform, the ui repository for `ui.`, `font.` and `icons.` (their custom domains make their own DNS records).
- **Secret values.** They never enter the program nor its state: `packages/provider-cloudflare/scripts/production-secrets.ts` hands them to `wrangler secret put`.
- **Email Sending onboarding**, for now: a step of the deploy guide.

`src/plan.ts` lists the resources as plain data; `src/plan.test.ts` checks them against `wrangler.jsonc` (same bucket names and jurisdictions, same domain), so the two cannot drift apart. The buckets are `protect` and `retainOnDelete`: they hold data, Pulumi never deletes nor replaces them.

## State

The state is not in Pulumi Cloud but in a private R2 bucket, `forgeron-infra-state` (jurisdiction `eu`), reached through R2's S3 API. Without it Pulumi no longer knows what it manages: keep it private, and never delete it. The stack's secrets are encrypted with a passphrase.

Once, by one person:

1. Make the bucket: `bunx wrangler@4.176.0 r2 bucket create forgeron-infra-state --jurisdiction eu`.
2. In the dashboard, make an R2 API token limited to this bucket (read and write): it gives an S3 access key id and secret.
3. Choose a long passphrase and keep it in a password manager.
4. Make the stack (below) and commit the `encryptionsalt` line that `pulumi stack init` adds to `Pulumi.production.yaml`.

## Running it

Pulumi's CLI, at the version of `@pulumi/pulumi` in `package.json`, and these variables (an `.env` file here is ignored by git):

```sh
export CLOUDFLARE_API_TOKEN=…          # R2 edit, DNS edit and zone read on the account
export CLOUDFLARE_ACCOUNT_ID=…
export AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=…   # the state bucket's S3 keys
export PULUMI_CONFIG_PASSPHRASE=…
export PULUMI_BACKEND_URL="s3://forgeron-infra-state?endpoint=$CLOUDFLARE_ACCOUNT_ID.eu.r2.cloudflarestorage.com&region=auto&s3ForcePathStyle=true"

cd infra
pulumi stack init production --secrets-provider passphrase   # once; `pulumi stack select production` after
pulumi preview      # what would change
pulumi up           # apply
```

## First run: adopt what exists

The deploy guide makes the buckets and the `*` record by hand. To import them instead of making them again, add to `Pulumi.production.yaml`:

```yaml
config:
  forgeron-infra:domain: forgeron.sh
  forgeron-infra:adoptBuckets: "true"
  forgeron-infra:wildcardRecord: <zone id>/<record id>
```

Then `pulumi preview` must show `create` for `pulumi:pulumi:Stack` and `import` for the Cloudflare resources, nothing else. An `update`, a `replace` or a `create` of a Cloudflare resource is a difference to understand with `pulumi preview --diff`, not to accept. After the first successful `pulumi up`, remove `adoptBuckets` and `wildcardRecord`.
