import { action, z } from "@stackforge/sdk";

import { LiveVersion } from "../../../shared/views.ts";

export const rollBack = action(
  {
    name: "apps.rollback",
    description:
      "Goes back to a kept version: the code only, or the data too as it was before the next version's migrations (what was written since is lost).",
    access: "admin",
    output: LiveVersion,
    input: z.object({
      app: z.string().min(1),
      to: z.string().min(1),
      restore: z.enum(["code-only", "before-migration"]).default("code-only"),
    }),
  },
  async ({ app, to, restore }, { admin }) => admin.apps.rollback(app, to, restore),
);
