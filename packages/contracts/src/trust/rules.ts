import type { ReleasePredicate } from "../bundle/signature.ts";
import type { Clearance, Countersign, Revocations, TrustRoot } from "./schema.ts";

// Rules of C9 that a JSON Schema cannot hold. Pure functions: the CLI, Forgeron Cloud and the
// tests use them; the Rust runtime implements the same list (C9, "Vérifier").

export type TrustRootProblem =
  | "duplicate_authority"
  | "duplicate_log"
  | "expires_before_issued"
  | "authority_window_inverted"
  | "missing_forgeron_role";

/** The Forgeron roles every Forgeron trust root lists (a self-host-only root may list none). */
const FORGERON_ROLES = ["release-ca", "identity-ca", "review", "revocation", "runtime"] as const;

export function trustRootProblems(root: TrustRoot): TrustRootProblem[] {
  const problems = new Set<TrustRootProblem>();
  const ids = new Set<string>();
  for (const authority of root.authorities) {
    if (ids.has(authority.id)) problems.add("duplicate_authority");
    ids.add(authority.id);
    if (authority.validUntil !== undefined && authority.validUntil <= authority.validFrom)
      problems.add("authority_window_inverted");
  }
  const logs = new Set<string>();
  for (const log of root.logs) {
    if (logs.has(log.id)) problems.add("duplicate_log");
    logs.add(log.id);
  }
  if (root.expiresAt <= root.issuedAt) problems.add("expires_before_issued");
  const roles = new Set(root.authorities.map((a) => a.role));
  const forgeron = root.authorities.some((a) => a.role !== "organization");
  if (forgeron && FORGERON_ROLES.some((role) => !roles.has(role)))
    problems.add("missing_forgeron_role");
  return [...problems];
}

/** Compares two semantic versions by precedence (build metadata ignored). */
export function compareSemver(a: string, b: string): number {
  const split = (v: string) => {
    const [core = "", pre] = v.split("+")[0]!.split(/-(.*)/s, 2);
    return { core: core.split(".").map(Number), pre: pre?.split(".") };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  if (!x.pre && !y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const np = /^[0-9]+$/.test(p);
    const nq = /^[0-9]+$/.test(q);
    if (np && nq) return Math.sign(Number(p) - Number(q));
    if (np) return -1;
    if (nq) return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

export type RevokedSet = ReadonlySet<string>;

/** `<kind>:<subject>` of every entry, for quick lookups. */
export function revokedSet(list: Revocations): RevokedSet {
  return new Set(list.entries.map((e) => `${e.kind}:${e.subject}`));
}

export type ClearanceProblem =
  | "clearance_revoked"
  | "clearance_expired"
  | "clearance_other_app"
  | "clearance_other_organization"
  | "clearance_version_outside"
  | "clearance_permission_missing";

/**
 * Whether a Clearance lets a release use `permission` in the server of `organization`, at `now`
 * (RFC 3339). An organization's Clearance needs the release to be signedFor that organization,
 * and the server to be that organization's.
 */
export function clearanceProblems(
  clearance: Clearance,
  release: Pick<ReleasePredicate, "app" | "signedFor">,
  context: { permission: string; organization: string; now: string; revoked: RevokedSet },
): ClearanceProblem[] {
  const problems: ClearanceProblem[] = [];
  if (context.revoked.has(`clearance:${clearance.id}`)) problems.push("clearance_revoked");
  if (clearance.expiresAt !== undefined && clearance.expiresAt <= context.now)
    problems.push("clearance_expired");
  if (clearance.app !== release.app.id) problems.push("clearance_other_app");
  if (
    clearance.organization !== undefined &&
    (release.signedFor !== clearance.organization ||
      context.organization !== clearance.organization)
  )
    problems.push("clearance_other_organization");
  if (clearance.versions !== undefined) {
    const { from, until } = clearance.versions;
    if (
      compareSemver(release.app.version, from) < 0 ||
      (until !== undefined && compareSemver(release.app.version, until) > 0)
    )
      problems.push("clearance_version_outside");
  }
  if (!clearance.permissions.includes(context.permission))
    problems.push("clearance_permission_missing");
  return problems;
}

export type CountersignProblem =
  | "countersign_revoked"
  | "countersign_expired"
  | "countersign_other_organization"
  | "countersign_other_member"
  | "countersign_scope_missing";

/** Whether a Countersign lets `account` act for `organization` with `scope` at `now`. */
export function countersignProblems(
  countersign: Countersign,
  context: {
    account: string;
    organization: string;
    scope: Countersign["scopes"][number];
    now: string;
    revoked: RevokedSet;
  },
): CountersignProblem[] {
  const problems: CountersignProblem[] = [];
  if (context.revoked.has(`countersign:${countersign.id}`)) problems.push("countersign_revoked");
  if (countersign.expiresAt !== undefined && countersign.expiresAt <= context.now)
    problems.push("countersign_expired");
  if (countersign.organization !== context.organization)
    problems.push("countersign_other_organization");
  if (countersign.member.account !== context.account) problems.push("countersign_other_member");
  if (!countersign.scopes.includes(context.scope)) problems.push("countersign_scope_missing");
  return problems;
}

/**
 * Whether a revocation list is fresh enough. Past `nextUpdate` plus the grace (30 days), the
 * runtime shows the Integrity banner (SF6010); it keeps serving and never blocks export.
 */
export function revocationsStale(list: Revocations, now: string, graceDays = 30): boolean {
  const limit = Date.parse(list.nextUpdate) + graceDays * 24 * 60 * 60 * 1000;
  return Date.parse(now) > limit;
}
