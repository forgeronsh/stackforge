import { table, z } from "@stackforge/sdk";

export const things = table("things", { row: z.object({ id: z.string() }) });
