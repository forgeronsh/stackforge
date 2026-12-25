/**
 * Forgeron's revocation list on a server (C9): which list replaces the one held, and what it
 * takes down among the versions the server keeps. The same rules as sf-install's `revocations`,
 * case for case (`fixtures/install/revocations-parity.json`, read by both).
 *
 * - A list counts when an authority of the root with the `revocation` role signed it, and only
 *   its `sequence` says it is newer: an older one never comes back, so nothing is un-revoked by
 *   replaying it.
 * - A version that stands on something revoked no longer installs, waits or comes back, unless
 *   that is a stolen key and Forgeron's seal, or the day this server took the version, proves it
 *   older than the theft. The live
 *   one is flagged with the reason and keeps serving.
 * - A version named by a stop order ({@link verifyStop}) is revoked too, and paused where it is
 *   live (`pause.ts`). An order holds until its lift is seen, even when it leaves the list.
 */
import {
  RevocationsSchema,
  revokedSet,
  revokedUnder,
  TRUST_PAYLOAD_TYPES,
  TrustEnvelopeSchema,
  verifyStop,
  verifyTrustEnvelope,
  type Revocation,
  type Revocations,
  type StopOrder,
  type TrustLevel,
  type TrustRoot,
} from "@stackforge/contracts/trust";

import {
  revokedRefusal,
  type InstallRefusal,
  type SealedRelease,
  type SealPolicy,
} from "./seal.ts";

/** A list as a server keeps it: the versions the stop orders name are among its `entries`. */
export type HeldRevocations = Omit<Revocations, "stops"> & {
  /** The stop orders not lifted, their signatures checked. */
  orders?: StopOrder[];
};

/** The orders in force: those `held`, and those of `list`, without the ones lifted. */
async function ordersOf(
  list: Revocations,
  root: TrustRoot,
  held: readonly StopOrder[],
): Promise<StopOrder[]> {
  const revoked = revokedSet(list);
  const orders = new Map(held.map((o) => [o.id, o]));
  for (const { order } of list.stops ?? []) {
    const stop = await verifyStop("stop-order", order, root, revoked);
    if (stop !== null && !orders.has(stop.id)) orders.set(stop.id, stop);
  }
  for (const { lift } of list.stops ?? []) {
    const lifted = lift === undefined ? null : await verifyStop("stop-lift", lift, root, revoked);
    if (lifted !== null) orders.delete(lifted.order);
  }
  return [...orders.values()];
}

/**
 * Whether `envelope` holds a list to put in place of the one of `held` (0: none yet), whose
 * orders in force were `orders`; or why not. A stop order without its two signatures is left out:
 * it never makes the list itself refused.
 */
export async function acceptRevocations(
  envelope: unknown,
  root: TrustRoot,
  held: number,
  now: string,
  orders: readonly StopOrder[] = [],
): Promise<{ ok: true; list: HeldRevocations; by: string } | ({ ok: false } & InstallRefusal)> {
  const refuse = (code: string, message: string) => ({ ok: false as const, code, message });
  const parsed = TrustEnvelopeSchema.safeParse(envelope);
  if (!parsed.success || parsed.data.payloadType !== TRUST_PAYLOAD_TYPES.revocations)
    return refuse("SF6003", "This is not a signed revocation list.");
  let checked;
  try {
    checked = await verifyTrustEnvelope(parsed.data, root, { roles: ["revocation"], now });
  } catch {
    return refuse("SF6003", "This is not a signed revocation list.");
  }
  if (!checked.ok)
    return checked.problem === "authority_not_valid_now"
      ? refuse("SF6004", "The key that signed the revocation list is not valid at this date.")
      : refuse("SF6004", "No revocation key of this server's trust root signed the list.");
  const list = RevocationsSchema.safeParse(checked.payload);
  if (!list.success) return refuse("SF6003", "The revocation list is malformed.");
  if (list.data.sequence <= held)
    return refuse(
      "SF6010",
      `The revocation list ${list.data.sequence} is not newer than the one held, ${held}.`,
    );
  const { stops: _signed, ...kept } = list.data;
  const inForce = await ordersOf(list.data, root, orders);
  const bundles = new Set(kept.entries.flatMap((e) => (e.kind === "bundle" ? [e.subject] : [])));
  for (const { versions, reason, issuedAt } of inForce)
    for (const { digest } of versions) {
      if (bundles.has(digest)) continue;
      bundles.add(digest);
      kept.entries.push({ kind: "bundle", subject: digest, reason, revokedAt: issuedAt });
    }
  return {
    ok: true,
    list: { ...kept, ...(inForce.length === 0 ? {} : { orders: inForce }) },
    by: checked.by,
  };
}

/** What a release stands on. One kept from before this was recorded: its bundle and its keys. */
export const reliesOf = (
  release: Pick<SealedRelease, "digest" | "sealedBy" | "relies">,
): string[] =>
  release.relies ?? [
    `bundle:${release.digest}`,
    ...release.sealedBy.map((id) => `authority:${id}`),
  ];

/** The entry that takes `release` down, or `null`. The bundle's own comes first. */
export function revocationOf(
  release: Pick<SealedRelease, "digest" | "sealedBy" | "relies">,
  entries: readonly Revocation[],
): Revocation | null {
  const relies = new Set(reliesOf(release));
  const hits = entries.filter((e) => relies.has(`${e.kind}:${e.subject}`));
  return hits.find((e) => e.kind === "bundle") ?? hits[0] ?? null;
}

/** Why a version the server holds may not go live now (approved, or gone back to); or `null`. */
export function staleRefusal(
  release: SealedRelease & { receivedAt?: string },
  policy: Pick<SealPolicy, "revoked" | "stolenSince" | "developerMode">,
  now: string,
): InstallRefusal | null {
  const gone = revokedUnder(reliesOf(release), policy, release);
  if (gone !== undefined) return revokedRefusal(gone);
  const { distribution, expiresAt } = release;
  if ((distribution === "development" || distribution === "unverified") && !policy.developerMode)
    return {
      code: distribution === "development" ? "SF7009" : "SF6002",
      message: `${release.version} runs only in developer mode, which is off.`,
    };
  if (distribution === "development" && Date.parse(expiresAt ?? now) <= Date.parse(now))
    return { code: "SF6009", message: "The development version has expired." };
  return null;
}

/**
 * The level a release shows now: a Partner approval that ended, or was revoked with its key,
 * leaves a Developer app (SF6017), whose version stays.
 */
export function shownLevel(
  release: Pick<SealedRelease, "trustLevel" | "trustNote" | "partner">,
  revoked: ReadonlySet<string>,
  now: string,
): { level: TrustLevel; note: string | null } {
  const { trustLevel: level = "developer", trustNote: note = null, partner } = release;
  if (level !== "partner" || !partner) return { level, note };
  const ended =
    Date.parse(partner.expiresAt) <= Date.parse(now) ||
    revoked.has(`partner-approval:${partner.approval}`) ||
    revoked.has(`authority:${partner.by}`);
  return ended ? { level: "developer", note: "SF6017" } : { level, note };
}
