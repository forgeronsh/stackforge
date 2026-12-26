import { entity, z } from "@stackforge/sdk";

import { ROLES } from "../../../../shared/access.ts";

/** One page opened to one person, on top of what its space gives them. */
export const Share = entity(
  "Share",
  z.object({ id: z.string(), pageId: z.string(), personId: z.string(), role: z.enum(ROLES) }),
);
export type ShareRow = Readonly<z.output<typeof Share>>;
