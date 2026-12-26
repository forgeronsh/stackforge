import { query, z } from "@stackforge/sdk";

import { Assistants } from "../../../shared/views.ts";

export const listAssistants = query(
  {
    name: "security.assistants",
    description: "The assistants people connected to the Organization, the latest first.",
    access: "admin",
    input: z.object({}),
    output: Assistants,
  },
  (_, { admin }) => admin.assistants.list(),
);
