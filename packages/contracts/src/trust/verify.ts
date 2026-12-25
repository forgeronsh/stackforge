import {
  StopLiftSchema,
  StopOrderSchema,
  TRUST_PAYLOAD_TYPES,
  type StopLift,
  type StopOrder,
  type TrustEnvelope,
  type TrustRoot,
} from "./schema.ts";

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

const STOPS = { "stop-order": StopOrderSchema, "stop-lift": StopLiftSchema } as const;

/**
 * A stop order or its lift, when two different keys of the root signed it, one with the
 * `revocation` role and one with `review`, both valid when it was issued and neither in
 * `revoked` (`authority:<id>`); `null` otherwise. One stolen key alone stops nothing.
 */
export async function verifyStop(
  kind: "stop-order",
  envelope: TrustEnvelope,
  root: TrustRoot,
  revoked: ReadonlySet<string>,
): Promise<StopOrder | null>;
export async function verifyStop(
  kind: "stop-lift",
  envelope: TrustEnvelope,
  root: TrustRoot,
  revoked: ReadonlySet<string>,
): Promise<StopLift | null>;
export async function verifyStop(
  kind: keyof typeof STOPS,
  envelope: TrustEnvelope,
  root: TrustRoot,
  revoked: ReadonlySet<string>,
): Promise<StopOrder | StopLift | null> {
  if (envelope.payloadType !== TRUST_PAYLOAD_TYPES[kind]) return null;
  const good = {
    ...root,
    authorities: root.authorities.filter((a) => !revoked.has(`authority:${a.id}`)),
  };
  try {
    const parsed = STOPS[kind].safeParse(
      JSON.parse(new TextDecoder().decode(fromBase64(envelope.payload))),
    );
    if (!parsed.success) return null;
    const keys: string[] = [];
    for (const role of ["revocation", "review"] as const) {
      const signed = await verifyTrustEnvelope(envelope, good, {
        roles: [role],
        now: parsed.data.issuedAt,
      });
      if (!signed.ok) return null;
      keys.push(good.authorities.find((a) => a.id === signed.by)?.key.spki ?? "");
    }
    return keys[0] === keys[1] ? null : parsed.data;
  } catch {
    return null;
  }
}
