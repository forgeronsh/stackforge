import { event, z } from "@stackforge/sdk";

export const dealMoved = event({
  name: "deal.moved",
  description: "A deal changed stage.",
  payload: z.object({ dealId: z.string(), to: z.string() }),
  webhook: true,
});
