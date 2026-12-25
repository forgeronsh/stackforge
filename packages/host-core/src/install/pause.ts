/**
 * Whether an app is paused (C9): a stop order of Forgeron names its live version, or its own
 * Organization paused it. A paused app keeps its data and runs nothing. The answer is worked out
 * from what is held now, so a safe version going live ends a pause of Forgeron by itself.
 */
import type { StopOrder, TrustRoot } from "@stackforge/contracts/trust";

import type { SealedRelease } from "./seal.ts";

/** Nobody pauses these: an Organization always keeps its hub and Administration. */
const NEVER_PAUSED = ["forgeron.hub", "forgeron.admin"];
export const neverPaused = (app: string): boolean => NEVER_PAUSED.includes(app);

/** How long an owner may run a stopped version again: time to move off it. */
export const RESUME_HOURS = 72;

/** Why an app is paused, as its people and admins read it. */
export interface AppPause {
  by: "forgeron" | "organization";
  reason: StopOrder["reason"] | "organization";
  message: string | null;
  since: string;
  /** Forgeron's order, and the version it says is safe. */
  order?: string;
  safeVersion?: string;
}

/** What an owner decided about one app. */
export interface OwnPause {
  /** Set while they keep it paused. */
  paused?: { message: string | null; at: string };
  /** The orders of Forgeron they run the app in spite of, and until when. */
  resumed?: Record<string, string>;
}

/** The orders that name the live version of `app`. A version only its own Organization sealed is
 *  that Organization's business. */
export function stopsOf(
  app: string,
  live: Pick<SealedRelease, "digest" | "sealedBy"> | null,
  orders: readonly StopOrder[],
  root: TrustRoot,
): StopOrder[] {
  if (live === null || neverPaused(app)) return [];
  const own = new Set(root.authorities.filter((a) => a.role === "organization").map((a) => a.id));
  if (live.sealedBy.length > 0 && live.sealedBy.every((id) => own.has(id))) return [];
  return orders.filter((o) => o.app === app && o.versions.some((v) => v.digest === live.digest));
}

/**
 * The pause of an app now, or the one to come when an owner's {@link RESUME_HOURS} run out
 * (`since` is then in the future); `null` when nothing pauses it.
 */
export function pauseOf(
  stops: readonly StopOrder[],
  own: OwnPause,
  now: string,
): { active: boolean; pause: AppPause } | null {
  // Never for malware, whatever was written down.
  const until = (o: StopOrder) => (o.reason === "malware" ? undefined : own.resumed?.[o.id]);
  const byForgeron = (o: StopOrder, since: string): AppPause => ({
    by: "forgeron",
    reason: o.reason,
    message: o.message,
    since,
    order: o.id,
    ...(o.safeVersion === undefined ? {} : { safeVersion: o.safeVersion }),
  });
  const stop = stops.find((o) => Date.parse(until(o) ?? now) <= Date.parse(now));
  if (stop !== undefined)
    return { active: true, pause: byForgeron(stop, until(stop) ?? stop.issuedAt) };
  if (own.paused !== undefined) {
    const { message, at: since } = own.paused;
    return {
      active: true,
      pause: { by: "organization", reason: "organization", message, since },
    };
  }
  const [next] = stops
    .map((o) => byForgeron(o, until(o) ?? now))
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
  return next === undefined ? null : { active: false, pause: next };
}

const REASONS: Record<AppPause["reason"], string> = {
  malware: "this version does harm",
  "key-compromise": "this version was signed with a stolen key",
  vulnerability: "this version has a flaw that is being used against it",
  organization: "an admin of the Organization stopped it",
};

/** Why an app is paused, in a sentence or two for the people who meet it. */
export function pauseText({ by, reason, message }: AppPause, name: string): string {
  const who = by === "forgeron" ? `${name} is paused by Forgeron` : `${name} is paused`;
  return `${who}: ${REASONS[reason]}.${message === null ? "" : ` ${message}`}`;
}
