/**
 * The rules of a session (C10): an Organization session made at sign-in, and one session per app
 * made from it. Times are seconds since the epoch, read by the caller. The store keeps only the
 * sha256 of a session's token. The same rules as sf-core::access::session.
 */

export type Method = "passkey" | "email_code" | "company";

/** How and when a person last proved who they are: what the ticket carries (C9). */
export interface Assurance {
  method: Method;
  at: number;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The durations an Organization runs with; the defaults are C10's. */
export interface SessionPolicy {
  /** A session not used for this long ends. */
  idle: number;
  /** No session lasts longer than this from sign-in. */
  absolute: number;
  /** The end of a session moves forward at most this often. */
  touchEvery: number;
  /** An action with `confirm: "passkey"` needs a passkey this recent. */
  stepUp: number;
}

export const DEFAULT_SESSION_POLICY: SessionPolicy = {
  idle: 14 * DAY,
  absolute: 30 * DAY,
  touchEvery: HOUR,
  stepUp: 5 * MINUTE,
};

export type SessionRefusal = "expired" | "revoked" | "person_disabled";

/** An Organization session, as the store keeps it. */
export interface OrgSession {
  created: number;
  assurance: Assurance;
  /** When the store last moved `expires`. */
  touched: number;
  expires: number;
  revoked: boolean;
}

/** A session made at sign-in. */
export function startSession(policy: SessionPolicy, method: Method, now: number): OrgSession {
  return {
    created: now,
    assurance: { method, at: now },
    touched: now,
    expires: now + Math.min(policy.idle, policy.absolute),
    revoked: false,
  };
}

/** The latest a session can last, whatever its use. */
export const hardEnd = (s: OrgSession, policy: SessionPolicy): number =>
  s.created + policy.absolute;

/** Why the session does not let its person in at `now` (revocation first), or `null`. */
export function checkSession(
  s: OrgSession,
  policy: SessionPolicy,
  personActive: boolean,
  now: number,
): SessionRefusal | null {
  if (s.revoked) return "revoked";
  if (!personActive) return "person_disabled";
  if (now >= s.expires || now >= hardEnd(s, policy)) return "expired";
  return null;
}

/** The new end of a session used at `now`, when the store should write it; `null`: nothing. */
export function touchSession(s: OrgSession, policy: SessionPolicy, now: number): number | null {
  if (now - s.touched < policy.touchEvery) return null;
  const expires = Math.min(now + policy.idle, hardEnd(s, policy));
  return expires > s.expires ? expires : null;
}

/** Whether an action that asks for a recent passkey may run (SF4017 `step_up_required` if not). */
export function freshPasskey(s: OrgSession, policy: SessionPolicy, now: number): boolean {
  return (
    s.assurance.method === "passkey" &&
    now - s.assurance.at <= policy.stepUp &&
    now >= s.assurance.at
  );
}

/** An app session ends with its Organization session. */
export const appSessionExpiry = (parent: OrgSession, policy: SessionPolicy): number =>
  Math.min(parent.expires, hardEnd(parent, policy));
