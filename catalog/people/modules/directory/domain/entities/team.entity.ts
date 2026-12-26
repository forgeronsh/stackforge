import { entity, z } from "@stackforge/sdk";

export const Team = entity(
  "Team",
  z.object({
    id: z.string(),
    name: z.string().trim().min(1).max(60),
    position: z.number().int(),
    /** The people who must be there each working day; null: no minimum. */
    minimum: z.number().int().min(1).max(999).nullable(),
  }),
  {},
);
export type TeamRow = Readonly<z.output<typeof Team>>;
