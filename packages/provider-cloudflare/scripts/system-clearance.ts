/**
 * Makes the Clearance of Administration (forgeron.admin), Forgeron's system app: its `system.*`
 * permissions need one, signed by a `review` authority of the trust root (C9). Phase 2 has no
 * Submissions yet, so this script plays the review once: it makes a review key, signs the
 * Clearance (every version from 0.1.0, every Organization), and forgets the private key. It
 * prints the review authority to add to SF_AUTHORITIES (public key only) and writes the
 * Clearance envelope for `release-system-app.ts admin --clearances <file>`. A later change of
 * Administration's exceptional permissions needs a new run, so a new review key.
 *
 *   bun scripts/system-clearance.ts clearances.json [--id forgeron-review-1]
 */
import { writeFileSync } from "node:fs";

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
  console.error("Name the file to write the Clearance to.");
  process.exit(2);
}
const at = args.indexOf("--id");
const id = at === -1 ? "forgeron-review-1" : (args[at + 1] ?? "forgeron-review-1");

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
const clearance = ClearanceSchema.parse({
  format: CLEARANCE_FORMAT,
  id: ulid("clr"),
  app: "forgeron.admin",
  permissions: [
    "system.members.manage",
    "system.roles.manage",
    "system.apps.manage",
    "system.audit.read",
  ],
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
writeFileSync(out, `${JSON.stringify([envelope], null, 2)}\n`);
console.log(`Clearance ${clearance.id} for forgeron.admin written to ${out}.`);
console.log(`Add this authority to SF_AUTHORITIES:\n${JSON.stringify(authority)}`);
