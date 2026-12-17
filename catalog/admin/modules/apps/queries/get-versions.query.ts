import { query, z } from "@stackforge/sdk";

import { Versions } from "../../../shared/views.ts";

export const getVersions = query(
  {
    name: "apps.versions",
    description:
      "The versions of an installed app: the live one, the ones kept for a rollback, and the one waiting with what it asks for beyond the live one.",
    access: "read",
    output: Versions,
    input: z.object({ app: z.string().min(1) }),
  },
  async ({ app }, { admin }) => admin.apps.versions(app),
);
