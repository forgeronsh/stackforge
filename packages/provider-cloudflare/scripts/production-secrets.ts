/**
 * Makes the secrets of a Forgeron Cloud deployment and hands each one straight to
 * `wrangler secret put`: no secret is printed, written to a file or kept here. Run it once, from
 * this package's folder, signed in to Cloudflare (`bunx wrangler@4.176.0 login`):
 *
 *   bun scripts/production-secrets.ts                    the loader deployment (top level)
 *   bun scripts/production-secrets.ts --env platforms    the Workers for Platforms one
 *   bun scripts/production-secrets.ts --dry-run          says what it would do, sends nothing
 *
 * It makes SF_BACKUP_KEY (32 random bytes), SF_IDENTITY_CA_KEY (an Ed25519 key, PKCS #8) and
 * SF_TRUST_ROOT, the trust root new Organizations start from: the identity-ca of that key, and
 * the release-ca of the build seal once its public key is given (`--release-ca <spki base64>`).
 * Running it again replaces the keys: every developer's Identity is then to renew, and backups
 * sealed under the old backup key no longer open. To add the release-ca later without that, give
 * the identity-ca's public key it printed: only SF_TRUST_ROOT is set again,
 *
 *   bun scripts/production-secrets.ts --identity-ca-spki <spki> --release-ca <spki>
 *
 * The build seal's keys live in another Worker, forgeron-seal (wrangler.seal.jsonc, D-056), the
 * only one holding them. `--seal` makes its release key (SF_RELEASE_KEY) and its log key
 * (SF_LOG_KEY) and puts them there; given the identity-ca's public key, it also sets the
 * platform's SF_TRUST_ROOT with that release key as its release-ca:
 *
 *   bun scripts/production-secrets.ts --seal --identity-ca-spki <spki>
 *
 * To change the release key, give the next id (and set SF_RELEASE_ID to it in wrangler.seal.jsonc)
 * and keep the old key in the trust root, which still checks the seals it made; `--keep-log`
 * leaves the log key as it is:
 *
 *   bun scripts/production-secrets.ts --seal --keep-log --release-id forgeron-release-2 \
 *     --keep-release forgeron-release-1=<spki> --identity-ca-spki <spki>
 *
 * The official key (C9, Niveaux) is what makes an app Official: `--official` makes SF_OFFICIAL_KEY
 * and puts it on the Seal Worker only, then prints the authority to append to SF_AUTHORITIES (the
 * platform's wrangler var) and the SF_OFFICIAL_ID to set. Until the key is set, system apps keep
 * their build seal. Once the root lists it, the `forgeron.` identifiers install only when
 * sealed by it (SF6019), so release the system apps again right after (scripts/release-system-app.ts):
 *
 *   bun scripts/production-secrets.ts --official
 *
 * The revocation key (C9) signs the list of what Forgeron takes back: a bundle, a key, a device.
 * `--revocation` makes SF_REVOCATION_KEY and puts it on the Seal Worker only, then prints the
 * authority to append to SF_AUTHORITIES. It replaces no other key:
 *
 *   bun scripts/production-secrets.ts --revocation
 *
 * The review key (C9) signs what Forgeron grants in advance: exceptional permissions (Clearances)
 * and the approvals of Partners. `--review` makes SF_REVIEW_KEY and puts it on the Seal Worker
 * only, then prints the authority to append to SF_AUTHORITIES. It replaces no other key:
 *
 *   bun scripts/production-secrets.ts --review
 *
 * It prints only public keys.
 */
import { spawn } from "node:child_process";

import { TRUST_ROOT_FORMAT, TrustRootSchema } from "@stackforge/contracts/trust";

const WRANGLER = "wrangler@4.176.0";

const args: string[] = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const dryRun = args.includes("--dry-run");
const env = option("--env") ?? "";
const seal = args.includes("--seal");
const official = args.includes("--official");
const officialId = option("--official-id") ?? "forgeron-official-1";
const revocation = args.includes("--revocation");
const revocationId = option("--revocation-id") ?? "forgeron-revocation-1";
const review = args.includes("--review");
const reviewId = option("--review-id") ?? "forgeron-review-3";
const keepLog = args.includes("--keep-log");
const releaseId = option("--release-id") ?? "forgeron-release-1";
const identityId = option("--identity-ca-id") ?? "forgeron-identity-ca";
/**
 * Release keys of before (`<id>=<spki>`): no longer used to seal, still trusted, since a bundle is
 * checked at each install against the root as it is then. A key that leaked is revoked instead.
 */
const keptReleases: [string, string][] = args.flatMap((arg, i) =>
  args[i - 1] === "--keep-release" ? [arg.split("=", 2) as [string, string]] : [],
);

const base64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64");

const newKey = async () =>
  (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const spkiOf = async (pair: CryptoKeyPair) =>
  base64((await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer);
const pkcs8Of = async (pair: CryptoKeyPair) =>
  base64((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);

// The seal's keys, made here only with --seal: the release-ca of the trust root is then theirs.
const release = seal ? await newKey() : null;
const log = seal && !keepLog ? await newKey() : null;
const officialKey = official ? await newKey() : null;
const revocationKey = revocation ? await newKey() : null;
const reviewKey = review ? await newKey() : null;
const releaseCa = release === null ? option("--release-ca") : await spkiOf(release);

const kept = option("--identity-ca-spki");
const identity =
  kept === undefined && !seal && !official && !revocation && !review
    ? ((await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
        "sign",
        "verify",
      ])) as CryptoKeyPair)
    : null;
const now = new Date();
const inAYear = new Date(now.getTime() + 365 * 24 * 3600 * 1000);
const time = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
const identitySpki =
  identity === null
    ? (kept ?? "")
    : base64((await crypto.subtle.exportKey("spki", identity.publicKey)) as ArrayBuffer);

// No trust root when --seal is not given the identity-ca's key: only the Seal Worker changes.
const root =
  identitySpki === ""
    ? null
    : TrustRootSchema.parse({
        format: TRUST_ROOT_FORMAT,
        version: 1,
        issuedAt: time(now),
        expiresAt: time(inAYear),
        authorities: [
          {
            id: identityId,
            role: "identity-ca",
            key: { alg: "ed25519", spki: identitySpki },
            validFrom: time(now),
          },
          ...keptReleases.map(([id, spki]) => ({
            id,
            role: "release-ca" as const,
            key: { alg: "ed25519" as const, spki },
            validFrom: time(now),
          })),
          ...(releaseCa === undefined
            ? []
            : [
                {
                  id: releaseId,
                  role: "release-ca",
                  key: { alg: "ed25519", spki: releaseCa },
                  validFrom: time(now),
                },
              ]),
        ],
        logs: [],
      });

// Each secret with the Worker it goes to: the platform's (by --env), or the Seal Worker's.
const SEAL_CONFIG = ["--config", "wrangler.seal.jsonc"];
const sealSecrets: Record<string, string> = {
  ...(release === null ? {} : { SF_RELEASE_KEY: await pkcs8Of(release) }),
  ...(log === null ? {} : { SF_LOG_KEY: await pkcs8Of(log) }),
  ...(officialKey === null ? {} : { SF_OFFICIAL_KEY: await pkcs8Of(officialKey) }),
  ...(revocationKey === null ? {} : { SF_REVOCATION_KEY: await pkcs8Of(revocationKey) }),
  ...(reviewKey === null ? {} : { SF_REVIEW_KEY: await pkcs8Of(reviewKey) }),
};
const secrets: Record<string, string> =
  (seal || official || revocation || review) && kept === undefined
    ? {}
    : identity === null
      ? { SF_TRUST_ROOT: JSON.stringify(root) }
      : {
          SF_BACKUP_KEY: base64(crypto.getRandomValues(new Uint8Array(32))),
          SF_IDENTITY_CA_KEY: base64(
            (await crypto.subtle.exportKey("pkcs8", identity.privateKey)) as ArrayBuffer,
          ),
          SF_TRUST_ROOT: JSON.stringify(root),
        };

/** `wrangler secret put`, the value on its standard input only. */
const put = (command: string[], value: string) =>
  new Promise<number>((resolve) => {
    const child = spawn(command[0] ?? "", command.slice(1), {
      stdio: ["pipe", "inherit", "inherit"],
    });
    child.on("exit", (code) => resolve(code ?? 1));
    child.stdin.end(value);
  });

const puts = [
  ...Object.entries(sealSecrets).map(([name, value]) => ({ name, value, where: SEAL_CONFIG })),
  ...Object.entries(secrets).map(([name, value]) => ({ name, value, where: ["--env", env] })),
];
for (const { name, value, where } of puts) {
  const command = ["bunx", WRANGLER, "secret", "put", name, ...where];
  if (dryRun) {
    console.log(`would run: ${command.join(" ")}  (${value.length} characters on stdin)`);
    continue;
  }
  if ((await put(command, value)) !== 0) {
    console.error(`${name} was not set: stopping (the secrets set before it stay).`);
    process.exit(1);
  }
}

if (officialKey !== null) {
  console.log(
    `Add to SF_AUTHORITIES: ${JSON.stringify({
      id: officialId,
      role: "official",
      key: { alg: "ed25519", spki: await spkiOf(officialKey) },
      validFrom: time(now),
    })}`,
  );
  if (officialId !== "forgeron-official-1")
    console.log(`Set SF_OFFICIAL_ID to ${officialId} in wrangler.seal.jsonc, then deploy it.`);
}
if (revocationKey !== null) {
  console.log(
    `Add to SF_AUTHORITIES: ${JSON.stringify({
      id: revocationId,
      role: "revocation",
      key: { alg: "ed25519", spki: await spkiOf(revocationKey) },
      validFrom: time(now),
    })}`,
  );
  if (revocationId !== "forgeron-revocation-1")
    console.log(`Set SF_REVOCATION_ID to ${revocationId} in wrangler.seal.jsonc, then deploy it.`);
}
if (reviewKey !== null) {
  console.log(
    `Add to SF_AUTHORITIES: ${JSON.stringify({
      id: reviewId,
      role: "review",
      key: { alg: "ed25519", spki: await spkiOf(reviewKey) },
      validFrom: time(now),
    })}`,
  );
  if (reviewId !== "forgeron-review-3")
    console.log(`Set SF_REVIEW_ID to ${reviewId} in wrangler.seal.jsonc, then deploy it.`);
}
if (release !== null) {
  console.log(`release-ca ${releaseId}, public key (spki): ${releaseCa}`);
  if (releaseId !== "forgeron-release-1")
    console.log(`Set SF_RELEASE_ID to ${releaseId} in wrangler.seal.jsonc, then deploy it.`);
}
if (log !== null) console.log(`log key, public key (spki): ${await spkiOf(log)}`);
if ((official || revocation || review) && !seal) {
  // Only that key was made: nothing else is printed.
} else if (seal && kept === undefined)
  console.log("SF_TRUST_ROOT unchanged: run with --identity-ca-spki to add this release-ca.");
else {
  console.log(`identity-ca ${identityId}, public key (spki): ${identitySpki}`);
  if (releaseCa === undefined)
    console.log("No release-ca in the trust root: run again with --seal once builds seal.");
}
