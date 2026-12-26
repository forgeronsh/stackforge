import { TICKET_PATTERN, TicketClaimsSchema, type TicketClaims } from "./schema.ts";

// The host ticket, `sft1.<claims>.<mac>`: base64url of the claims' JSON, then base64url of an
// HMAC-SHA256 over `sft1.<claims>` under a key the host draws at start and keeps in memory. The
// issuer and the checker are the same host, so a shared key is enough and nothing else can mint
// one; the app copies it without reading it. Web Crypto only: the same code runs in Bun, Node and
// the fake host of the tests. The Rust host implements the same bytes (C9, "Le ticket").

const PREFIX = "sft1";
/** A request ticket lives 15 minutes; a job's lives as long as its run, at most a day. */
export const TICKET_MAX_SECONDS = {
  user: 15 * 60,
  job: 24 * 60 * 60,
  app: 15 * 60,
  anyone: 15 * 60,
  guest: 15 * 60,
  machine: 15 * 60,
} as const;

export type TicketProblem = "malformed" | "bad_mac" | "expired" | "not_yet_valid" | "wrong_app";

function toBase64Url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** Imports 32 random bytes as the host's ticket key. */
export async function importTicketKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  if (raw.length !== 32) throw new Error("A ticket key is 32 bytes.");
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

/** Issues a ticket. Throws if the claims break the contract or live longer than allowed. */
export async function issueTicket(claims: TicketClaims, key: CryptoKey): Promise<string> {
  const parsed = TicketClaimsSchema.parse(claims);
  if (parsed.exp <= parsed.iat || parsed.exp - parsed.iat > TICKET_MAX_SECONDS[parsed.actor.kind])
    throw new Error(
      `A ${parsed.actor.kind} ticket lives at most ${TICKET_MAX_SECONDS[parsed.actor.kind]} s.`,
    );
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(parsed)));
  const signed = `${PREFIX}.${body}`;
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signed)),
  );
  return `${signed}.${toBase64Url(mac)}`;
}

/**
 * Checks a ticket for a call from `app` at `now` (seconds). The MAC is checked before the claims
 * are read, so a forged ticket says nothing.
 */
export async function verifyTicket(
  ticket: string,
  key: CryptoKey,
  expected: {
    app: string;
    now: number;
    /** Until when the host let the request of an expired ticket go on. */
    extended?: (claims: TicketClaims) => number;
  },
): Promise<{ ok: true; claims: TicketClaims } | { ok: false; problem: TicketProblem }> {
  if (!TICKET_PATTERN.test(ticket)) return { ok: false, problem: "malformed" };
  const [, body = "", mac = ""] = ticket.split(".");
  const good = await crypto.subtle.verify(
    "HMAC",
    key,
    fromBase64Url(mac),
    new TextEncoder().encode(`${PREFIX}.${body}`),
  );
  if (!good) return { ok: false, problem: "bad_mac" };
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(fromBase64Url(body)));
  } catch {
    return { ok: false, problem: "malformed" };
  }
  const parsed = TicketClaimsSchema.safeParse(json);
  if (!parsed.success) return { ok: false, problem: "malformed" };
  const claims = parsed.data;
  if (claims.iat > expected.now + 30) return { ok: false, problem: "not_yet_valid" };
  if (claims.exp <= expected.now && (expected.extended?.(claims) ?? 0) <= expected.now)
    return { ok: false, problem: "expired" };
  if (claims.app !== expected.app) return { ok: false, problem: "wrong_app" };
  return { ok: true, claims };
}
