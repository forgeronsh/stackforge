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
 * It prints only public keys.
 */
import { spawn } from "node:child_process";

import { TRUST_ROOT_FORMAT, TrustRootSchema } from "@stackforge/contracts/trust";

const WRANGLER = "wrangler@4.176.0";

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const dryRun = args.includes("--dry-run");
const env = option("--env") ?? "";
const releaseCa = option("--release-ca");
const identityId = option("--identity-ca-id") ?? "forgeron-identity-ca";

const base64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64");

const kept = option("--identity-ca-spki");
const identity =
  kept === undefined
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

const root = TrustRootSchema.parse({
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
    ...(releaseCa === undefined
      ? []
      : [
          {
            id: "forgeron-release",
            role: "release-ca",
            key: { alg: "ed25519", spki: releaseCa },
            validFrom: time(now),
          },
        ]),
  ],
  logs: [],
});

const secrets: Record<string, string> =
  identity === null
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

for (const [name, value] of Object.entries(secrets)) {
  const command = ["bunx", WRANGLER, "secret", "put", name, "--env", env];
  if (dryRun) {
    console.log(`would run: ${command.join(" ")}  (${value.length} characters on stdin)`);
    continue;
  }
  if ((await put(command, value)) !== 0) {
    console.error(`${name} was not set: stopping (the secrets set before it stay).`);
    process.exit(1);
  }
}

console.log(`identity-ca ${identityId}, public key (spki): ${identitySpki}`);
if (releaseCa === undefined)
  console.log("No release-ca in the trust root: run again with --release-ca once builds seal.");
