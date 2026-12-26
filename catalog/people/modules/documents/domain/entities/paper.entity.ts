import { entity, z } from "@stackforge/sdk";

import { DAY_PATTERN } from "../../../../shared/days.ts";

/** A document of one person: a contract, an interview, a certificate. */
export const Paper = entity(
  "Paper",
  z.object({
    id: z.string(),
    personId: z.string(),
    name: z.string().trim().min(1).max(160),
    on: z.string().regex(DAY_PATTERN),
    fileKey: z.string(),
  }),
  {},
);
export type PaperRow = Readonly<z.output<typeof Paper>>;
