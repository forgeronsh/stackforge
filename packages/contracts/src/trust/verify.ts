import type { TrustEnvelope, TrustRoot } from "./schema.ts";

// Checks a TrustEnvelope against the authorities of a TrustRoot, with Web Crypto (Ed25519). A
// signature by a certified key (`certificate`) or a passkey (`webauthn`) is kept for audit and
// checked by the code that knows its chain; here only an authority listed in the root counts.

/** DSSE pre-authentication encoding: what every signature of an envelope covers. */
export function preAuthEncoding(payloadType: string, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const type = new TextEncoder().encode(payloadType);
  const head = new TextEncoder().encode(`DSSEv1 ${type.length} ${payloadType} ${payload.length} `);
  const out = new Uint8Array(head.length + payload.length);
  out.set(head);
  out.set(payload, head.length);
  return out;
}

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export type EnvelopeProblem = "no_trusted_signature" | "authority_not_valid_now";

/**
 * Whether an authority with one of `roles` signed the envelope, valid at `now` (RFC 3339). Gives
 * back the decoded payload, which the caller then parses with the schema of its payloadType.
 */
export async function verifyTrustEnvelope(
  envelope: TrustEnvelope,
  root: TrustRoot,
  expected: { roles: readonly TrustRoot["authorities"][number]["role"][]; now: string },
): Promise<{ ok: true; payload: unknown; by: string } | { ok: false; problem: EnvelopeProblem }> {
  const payload = fromBase64(envelope.payload);
  const message = preAuthEncoding(envelope.payloadType, payload);
  let outOfWindow = false;
  for (const signature of envelope.signatures) {
    const authority = root.authorities.find((a) => a.id === signature.keyid);
    if (authority === undefined || !expected.roles.includes(authority.role)) continue;
    if (authority.key.alg !== "ed25519") continue;
    const key = await crypto.subtle.importKey(
      "spki",
      fromBase64(authority.key.spki),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const good = await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      fromBase64(signature.sig),
      message,
    );
    if (!good) continue;
    if (
      authority.validFrom > expected.now ||
      (authority.validUntil !== undefined && authority.validUntil <= expected.now)
    ) {
      outOfWindow = true;
      continue;
    }
    return {
      ok: true,
      payload: JSON.parse(new TextDecoder().decode(payload)),
      by: authority.id,
    };
  }
  return { ok: false, problem: outOfWindow ? "authority_not_valid_now" : "no_trusted_signature" };
}
