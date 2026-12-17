import { vo, z } from "@stackforge/sdk";

export const Amount = vo(
  "Amount",
  z.object({
    cents: z.int().nonnegative(),
    currency: z.enum(["EUR", "USD"]),
  }),
  {
    format: (a) =>
      new Intl.NumberFormat("fr-FR", { style: "currency", currency: a.currency }).format(
        a.cents / 100,
      ),
  },
);

export const DealStage = vo("DealStage", z.enum(["lead", "qualified", "proposal", "won", "lost"]), {
  isClosed: (s) => s === "won" || s === "lost",
});
