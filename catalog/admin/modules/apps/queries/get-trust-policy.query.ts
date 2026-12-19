import { query, z } from "@stackforge/sdk";

export const getTrustPolicy = query(
  {
    name: "apps.trust",
    description: "Whether only Official and Partner apps may be installed in this Organization.",
    access: "read",
    output: z.object({ only_trusted: z.boolean() }),
    input: z.object({}),
  },
  async (_input, { admin }) => admin.apps.trust(),
);
