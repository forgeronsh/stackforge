import { table, z } from "@stackforge/sdk";

export const deals = table("deals", { row: z.object({ id: z.string() }) });
export const deals2 = table("deals", { row: z.object({ id: z.string() }) });
