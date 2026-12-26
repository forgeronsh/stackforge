import { table } from "@stackforge/sdk";

import { SavedReply } from "../../domain/entities/saved-reply.entity.ts";

export const replies = table("replies", {
  description: "The replies the team keeps ready.",
  row: SavedReply,
  trash: { days: 30 },
});
