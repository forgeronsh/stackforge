import type { ReleasePredicate } from "../bundle/signature.ts";
import type { Clearance, Countersign, PartnerApproval, Revocations, TrustRoot } from "./schema.ts";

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

/** The kinds of keys a thief may hold: what they signed before the theft is still good. */
const STOLEN_KINDS: ReadonlySet<string> = new Set(["device", "identity-certificate", "authority"]);

/**
 * Since when each stolen key of the list may have been in other hands, by `<kind>:<subject>`.
 * Only what was revoked for a theft, and for nothing else, whose date Forgeron gave: anything
 * else is revoked whatever the date.
 */
export function stolenSince(list: Revocations): ReadonlyMap<string, string> {
  const since = new Map<string, string>();
  const always = new Set<string>();
  for (const e of list.entries) {
    const key = `${e.kind}:${e.subject}`;
    if (
      !STOLEN_KINDS.has(e.kind) ||
      e.reason !== "key-compromise" ||
      e.compromisedAt === undefined
    ) {
      always.add(key);
      continue;
    }
    const known = since.get(key);
    if (known === undefined || Date.parse(e.compromisedAt) < Date.parse(known))
      since.set(key, e.compromisedAt);
  }
  for (const key of always) since.delete(key);
  return since;
}

/** What proves that a version existed at a date. A date its signer wrote proves nothing. */
export interface AgeProofs {
  /** When Forgeron built or dated it, from its own seal. */
  builtAt?: string | undefined;
  /** When this server first took it. */
  receivedAt?: string | undefined;
}

/**
 * What takes down a version that stands on `relies`, if anything: the first thing revoked,
 * unless it is a stolen key and the version is proven older than the theft. Forgeron's date
 * says nothing about one of the root's own keys: it may be the stolen one.
 */
export function revokedUnder(
  relies: Iterable<string>,
  policy: { revoked: RevokedSet; stolenSince?: ReadonlyMap<string, string> | undefined },
  proofs: AgeProofs,
): string | undefined {
  for (const key of relies) {
    if (!policy.revoked.has(key)) continue;
    const since = Date.parse(policy.stolenSince?.get(key) ?? "");
    const dates = key.startsWith("authority:")
      ? [proofs.receivedAt]
      : [proofs.builtAt, proofs.receivedAt];
    if (!dates.some((at) => at !== undefined && Date.parse(at) < since)) return key;
  }
  return undefined;
}

export type ClearanceProblem =
  | "clearance_revoked"
  | "clearance_expired"
  | "clearance_too_long"
  | "clearance_names_nothing"
  | "clearance_other_app"
  | "clearance_other_organization"
  | "clearance_other_publisher"
  | "clearance_version_outside"
  | "clearance_permission_missing";

/** What a Clearance is checked against: the release, and who the seals prove published it. */
export interface ClearedRelease extends Pick<ReleasePredicate, "app" | "signedFor"> {
  owner?: ReleasePredicate["owner"];
  /** The account a certificate proves. */
  account?: string | undefined;
}

/** The longest a version 2 Clearance, or a Partner approval, lasts: 12 months. */
const YEAR_MS = 366 * 24 * 60 * 60 * 1000;

/**
 * Whether a Clearance lets a release use `permission` in the server of `organization` (its
 * `instance`), at `now` (RFC 3339). In version 1, an organization's Clearance also needs the
 * release to be signedFor that organization.
 */
export function clearanceProblems(
  clearance: Clearance,
  release: ClearedRelease,
  context: {
    permission: string;
    organization: string;
    instance?: string | undefined;
    now: string;
    revoked: RevokedSet;
  },
): ClearanceProblem[] {
  const problems: ClearanceProblem[] = [];
  if (context.revoked.has(`clearance:${clearance.id}`)) problems.push("clearance_revoked");
  if (
    clearance.expiresAt !== undefined &&
    Date.parse(clearance.expiresAt) <= Date.parse(context.now)
  )
    problems.push("clearance_expired");
  problems.push(
    ...(clearance.format === "stackforge.clearance/1"
      ? targetProblems1(clearance, release, context)
      : targetProblems2(clearance, release, context)),
  );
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

type ClearanceOf<F extends Clearance["format"]> = Extract<Clearance, { format: F }>;

function targetProblems1(
  clearance: ClearanceOf<"stackforge.clearance/1">,
  release: ClearedRelease,
  context: { organization: string },
): ClearanceProblem[] {
  const problems: ClearanceProblem[] = [];
  if (clearance.app !== release.app.id) problems.push("clearance_other_app");
  if (
    clearance.organization !== undefined &&
    (release.signedFor !== clearance.organization ||
      context.organization !== clearance.organization)
  )
    problems.push("clearance_other_organization");
  return problems;
}

function targetProblems2(
  { publishers, apps, places, issuedAt, expiresAt }: ClearanceOf<"stackforge.clearance/2">,
  release: ClearedRelease,
  context: { permission: string; organization: string; instance?: string | undefined },
): ClearanceProblem[] {
  const problems: ClearanceProblem[] = [];
  if (Date.parse(expiresAt) - Date.parse(issuedAt) > YEAR_MS) problems.push("clearance_too_long");
  const onlyPlaces = publishers === undefined && apps === undefined;
  if (onlyPlaces && (places === undefined || !context.permission.startsWith("feature.")))
    problems.push("clearance_names_nothing");
  if (apps !== undefined && !apps.includes(release.app.id)) problems.push("clearance_other_app");
  if (
    places !== undefined &&
    !places.some(
      (p) =>
        p.organization === context.organization &&
        (p.instance === undefined || p.instance === context.instance),
    )
  )
    problems.push("clearance_other_organization");
  const { owner, account } = release;
  if (
    publishers !== undefined &&
    !publishers.some((p) =>
      p.kind === "person"
        ? p.account === account
        : owner?.kind === "organization" && p.handle === owner.handle,
    )
  )
    problems.push("clearance_other_publisher");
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

/** What a release is shown as: Official (Forgeron's own seal), Partner, or Developer. */
export type TrustLevel = "official" | "partner" | "developer";

/** The owner prefix only Forgeron's own apps carry (C9, « Niveaux »). */
export const RESERVED_APP_PREFIX = "forgeron.";

/** Whether an app identifier is in the namespace reserved to Official apps. */
export function isReservedAppId(app: string): boolean {
  return app.startsWith(RESERVED_APP_PREFIX);
}

export type PartnerApprovalProblem =
  | "approval_revoked"
  | "approval_expired"
  | "approval_too_long"
  | "approval_other_app"
  | "approval_other_publisher"
  | "approval_above_ceiling";

/**
 * Whether a Partner approval lets the release (`app`, `publisher` = the account that sealed it,
 * the `permissions` it asks for) show the Partner badge at `now`. Above the ceiling is not a
 * refusal: the release installs as Developer (SF6018). Any other problem is SF6017.
 */
export function partnerApprovalProblems(
  approval: PartnerApproval,
  release: { app: string; publisher: string; permissions: readonly string[] },
  context: { now: string; revoked: RevokedSet },
): PartnerApprovalProblem[] {
  const problems: PartnerApprovalProblem[] = [];
  if (context.revoked.has(`partner-approval:${approval.id}`)) problems.push("approval_revoked");
  if (approval.expiresAt <= context.now) problems.push("approval_expired");
  if (Date.parse(approval.expiresAt) - Date.parse(approval.issuedAt) > YEAR_MS)
    problems.push("approval_too_long");
  if (approval.app !== release.app) problems.push("approval_other_app");
  if (approval.publisher.account !== release.publisher) problems.push("approval_other_publisher");
  if (release.permissions.some((p) => !approval.permissionCeiling.includes(p)))
    problems.push("approval_above_ceiling");
  return problems;
}
