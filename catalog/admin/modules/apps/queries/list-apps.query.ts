import { query, z } from "@stackforge/sdk";

import { App } from "../../../shared/views.ts";

export const listApps = query(
  {
    name: "apps.list",
    description: "The apps of the Organization, the roles each declares and which team gets which.",
    access: "read",
    output: z.array(App),
    input: z.object({}),
  },
  async (_input, { admin }) => (await admin.apps.list()).apps,
);
