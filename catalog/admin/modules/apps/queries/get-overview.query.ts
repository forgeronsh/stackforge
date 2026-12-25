import { query, z } from "@stackforge/sdk";

import { AppState } from "../../../shared/views.ts";

export const getOverview = query(
  {
    name: "apps.overview",
    description:
      "For each installed app: who vouches for it, since when its version is live, and the version waiting with the permissions it adds.",
    access: "read",
    output: z.array(AppState),
    input: z.object({}),
  },
  async (_input, { admin }) => {
    const { apps } = await admin.apps.list();
    return Promise.all(
      apps
        .filter((app) => app.installed)
        .map(async ({ id }) => {
          const { live, waiting } = await admin.apps.versions(id);
          return {
            app: id,
            trust_level: live?.trust_level ?? null,
            live_since: live?.live_since ?? null,
            waiting: waiting ? { version: waiting.version.version, added: waiting.added } : null,
          };
        }),
    );
  },
);
