import { vo, z } from "@stackforge/sdk";

/** The points each scale offers, as Linear's; zero joins them when the team allows it. */
export const ESTIMATE_POINTS: Readonly<Record<string, readonly number[]>> = {
  none: [],
  exponential: [1, 2, 4, 8, 16],
  fibonacci: [1, 2, 3, 5, 8],
  linear: [1, 2, 3, 4, 5],
  tshirt: [1, 2, 3, 5, 8],
};

/** T-shirt sizes stand for points: XS 1, S 2, M 3, L 5, XL 8. */
export const TSHIRT = ["XS", "S", "M", "L", "XL"] as const;

/** Points of work on an issue; which values fit depends on the team's scale. */
export const Estimate = vo("Estimate", z.int().min(0).max(64), {
  fits: (points, scale: string, allowZero: boolean) =>
    (points === 0 && allowZero && scale !== "none") ||
    (ESTIMATE_POINTS[scale] ?? []).includes(points),
});
