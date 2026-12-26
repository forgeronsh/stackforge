import { query, z } from "@stackforge/sdk";

import { SavedReply } from "../domain/entities/saved-reply.entity.ts";

export const listReplies = query(
  {
    name: "desk.replies",
    description:
      "The saved replies, the most used first. {{first_name}} is the customer's, {{agent_first_name}} the writer's, {{ticket}} the number.",
    access: "read",
    input: z.object({}),
    output: z.array(SavedReply),
  },
  (_input, { replies }) => replies.list({ orderBy: { uses: "desc", name: "a-z" } }),
);
