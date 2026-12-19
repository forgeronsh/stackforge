/**
 * Makes Clearances for Forgeron's system apps: their `system.*` permissions need one, signed by
 * a `review` authority of the trust root (C9). Phase 2 has no Submissions yet, so this script
 * plays the review once: it makes a review key, signs one Clearance per `--grant` (every version
 * from 0.1.0, every Organization), and forgets the private key. It prints the review authority
 * to add to SF_AUTHORITIES (public key only) and writes the Clearance envelopes, by app, for
 * `release-system-app.ts <app> --clearances <file>`. A later change of a system app's
 * exceptional permissions needs a new run, so a new review key.
 *
 *   bun scripts/system-clearance.ts <dir> --id forgeron-review-2 \
 *     --grant forgeron.hub=system.address --grant forgeron.admin=system.address
 *
 * writes `<dir>/<app>-clearances.<id>.json` for each app.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  CLEARANCE_FORMAT,
  ClearanceSchema,
  TRUST_PAYLOAD_TYPES,
  TrustAuthoritySchema,
  TrustEnvelopeSchema,
  preAuthEncoding,
} from "@stackforge/contracts/trust";

const args = process.argv.slice(2);
const out = args[0];
if (out === undefined || out.startsWith("--")) {
  console.error("Name the folder to write the Clearances to.");
  process.exit(2);
}
const at = args.indexOf("--id");
const id = at === -1 ? undefined : args[at + 1];
const grants = args.flatMap((arg: string, i: number) =>
  arg === "--grant" ? [args[i + 1] ?? ""] : [],
);
if (id === undefined || grants.length === 0) {
  console.error("Give the review key an --id, and at least one --grant <app>=<permission>,...");
  process.exit(2);
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ulid = (prefix: string) =>
  `${prefix}_${Array.from(crypto.getRandomValues(new Uint8Array(26)), (b) => CROCKFORD[b % 32]).join("")}`;
const time = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
const b64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64");

const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
  "sign",
  "verify",
])) as CryptoKeyPair;
const now = new Date();
const authority = TrustAuthoritySchema.parse({
  id,
  role: "review",
  key: {
    alg: "ed25519",
    spki: b64((await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer),
  },
  validFrom: time(now),
});
for (const grant of grants) {
  const [app = "", list = ""] = grant.split("=");
  const clearance = ClearanceSchema.parse({
    format: CLEARANCE_FORMAT,
    id: ulid("clr"),
    app,
    permissions: list.split(","),
    versions: { from: "0.1.0" },
    submission: ulid("sub"),
    outcome: "T-200",
    issuedAt: time(now),
  });
  const payload = new TextEncoder().encode(JSON.stringify(clearance));
  const sig = await crypto.subtle.sign(
    { name: "Ed25519" },
    pair.privateKey,
    preAuthEncoding(TRUST_PAYLOAD_TYPES.clearance, payload),
  );
  const envelope = TrustEnvelopeSchema.parse({
    payloadType: TRUST_PAYLOAD_TYPES.clearance,
    payload: b64(payload),
    signatures: [{ keyid: id, sig: b64(sig) }],
  });
  const file = join(out, `${app.replace(/^forgeron\./, "")}-clearances.${id}.json`);
  writeFileSync(file, `${JSON.stringify([envelope], null, 2)}\n`);
  console.log(`Clearance ${clearance.id} for ${app} (${list}) written to ${file}.`);
}
console.log(`Add this authority to SF_AUTHORITIES:\n${JSON.stringify(authority)}`);
