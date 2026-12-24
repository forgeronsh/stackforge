import { compareSemver } from "@stackforge/contracts/trust";
import type { HistoryEntry, InstallState } from "@stackforge/host-core/install";

/**
 * What `reconcile` does with a base app in one Organization: `install` sends the released bundle
 * (the installer then puts it live, or keeps it for an admin when it asks for more access),
 * `waiting` leaves the one already waiting for an admin, `skip` leaves the app as it is.
 */
export function baseUpdate(
  state: InstallState | null,
  history: HistoryEntry[],
  released: { digest: string; version: string },
): "install" | "waiting" | "skip" {
  // Never installs an app an admin did not choose.
  const current = state?.current;
  if (!state || !current) return "skip";
  if (current.digest === released.digest) return "install";
  if (compareSemver(released.version, current.version) <= 0) return "skip";
  // A version an admin rolled back from, or refused, does not come back by itself.
  if (state.kept.some((r) => r.version === released.version)) return "skip";
  if (history.some((e) => e.action === "declined" && e.version === released.version)) return "skip";
  return state.pending?.release.version === released.version ? "waiting" : "install";
}
