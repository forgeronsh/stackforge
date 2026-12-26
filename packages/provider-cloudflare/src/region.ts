/**
 * Where an Organization's servers are. Chosen once, when it is created, and kept on it.
 *
 * What the platform lets us decide (Cloudflare Durable Objects):
 * - A jurisdiction (`eu`, `fedramp`) is a guarantee: the object is created, run and stored
 *   inside it, and it is part of the object's id. Only `eu` is a region of ours.
 * - A location hint (`wnam`, `enam`, `sam`, `weur`, `eeur`, `apac`, `oc`, `afr`, `me`) is only
 *   a preference for where the object is first created: it is not guaranteed, and it is not
 *   part of the id. There is no Asian jurisdiction, so "Asia" can only be a hint (`apac`).
 * So Europe is a promise we keep, while USA and Asia would be best-effort placements: they
 * stay closed until we choose how to word that promise.
 */

export const REGION_IDS = ["eu", "us", "asia"] as const;
export type Region = (typeof REGION_IDS)[number];

export interface RegionInfo {
  id: Region;
  label: string;
  /** What it is, in a few words, under the label. */
  about: string;
  /** Whether an Organization can be created there now. */
  available: boolean;
  /** The Durable Object jurisdiction that keeps its data inside it: a guarantee. */
  jurisdiction?: "eu";
  /** Where its objects are first created, where no jurisdiction exists: a preference only. */
  locationHint?: "enam" | "apac";
}

export const DEFAULT_REGION: Region = "eu";

export const REGIONS: Record<Region, RegionInfo> = {
  eu: {
    id: "eu",
    label: "Europe",
    about: "Servers and data stay in the European Union.",
    available: true,
    jurisdiction: "eu",
  },
  us: {
    id: "us",
    label: "USA",
    about: "Servers in the United States.",
    available: false,
    locationHint: "enam",
  },
  asia: {
    id: "asia",
    label: "Asia",
    about: "Servers in Asia and the Pacific.",
    available: false,
    locationHint: "apac",
  },
};

/** The region named by `value`, or `null` when it names none. */
export function parseRegion(value: unknown): Region | null {
  return typeof value === "string" && (REGION_IDS as readonly string[]).includes(value)
    ? (value as Region)
    : null;
}
