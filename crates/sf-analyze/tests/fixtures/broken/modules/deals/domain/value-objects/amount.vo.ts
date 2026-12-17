import { vo, z } from "@stackforge/sdk";

export const Amount = vo("Amount", z.object({ cents: z.int() }));
